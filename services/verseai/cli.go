package verseai

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

// transcribeCLI runs whisper-cli on one phrase (used when whisper-server
// crashes on this computer). One at a time; greedy decoding for speed.
func (l *listener) transcribeCLI(pcm []byte, opts TranscribeOptions) (Heard, error) {
	var model string
	var threads int
	if opts.Draft && l.draftModel != "" {
		// quick draft with the light model, alongside the accurate runs
		l.draftMu.Lock()
		defer l.draftMu.Unlock()
		model, threads = l.draftModel, l.draftThreads
	} else {
		// up to two accurate runs at once (consecutive stretches when they queue up):
		// alone, a run gets all its threads; next to another, half
		l.slots <- struct{}{}
		defer func() { <-l.slots }()
		model, threads = l.modelPath, l.threads
		if len(l.slots) > 1 {
			threads = max(2, l.threads/2)
		}
	}
	exe, fallback := l.exes()
	h, err := l.runCLI(exe, model, threads, pcm, opts)
	if err != nil && fallback != "" {
		l.logs.Write([]byte("graphics-card speech failed, switching to the processor: " + err.Error() + "\n"))
		l.useFallback(exe)
		return l.runCLI(fallback, model, threads, pcm, opts)
	}
	return h, err
}

func (l *listener) exes() (string, string) {
	l.exeMu.Lock()
	defer l.exeMu.Unlock()
	return l.cli, l.fallback
}

// useFallback: the graphics-card whisper-cli failed; the processor one takes over for good.
func (l *listener) useFallback(failed string) {
	l.exeMu.Lock()
	defer l.exeMu.Unlock()
	if l.cli == failed && l.fallback != "" {
		l.cli, l.fallback = l.fallback, ""
		gpuFailed.Store(true)
		mark(markGPU)
	}
}

// audioCtx: encode only as much audio as the phrase holds (50 frames a second,
// plus headroom) instead of whisper's fixed 30 s window: several times faster
// on short phrases with the same words. Below ~450 frames large-v3-turbo loops
// badly; at 500 an occasional repeat is collapsed afterwards (church PC: 2.4 s
// at 700 -> 1.7 s at 450 for a 4 s phrase, same words).
func audioCtx(pcmBytes int) int {
	n := pcmBytes/32000*50 + 300
	if n < 500 {
		n = 500
	}
	if n > 1500 {
		n = 1500
	}
	return n
}

func (l *listener) runCLI(cli, model string, threads int, pcm []byte, opts TranscribeOptions) (Heard, error) {
	f, err := os.CreateTemp("", "neoprojector-phrase-*.wav")
	if err != nil {
		return Heard{}, err
	}
	defer os.Remove(f.Name())
	f.Write(wavHeader(len(pcm)))
	f.Write(pcm)
	f.Close()
	lang := opts.Language
	if lang == "" {
		lang = "auto"
	}
	// greedy, no temperature fallback: on music and noise the fallback re-decoded a
	// phrase up to 5 more times (seconds each); loops are collapsed afterwards instead
	args := []string{"-m", model, "-f", f.Name(), "-l", lang, "-t", fmt.Sprint(threads), "-nt", "-nf", "-sns", "-bs", "1", "-bo", "1", "-ac", fmt.Sprint(audioCtx(len(pcm)))}
	// -np hides the "auto-detected language" line on stderr: keep it when asked to detect
	if lang != "auto" {
		args = append(args, "-np")
	}
	if p := strings.TrimSpace(opts.Prompt); p != "" {
		args = append(args, "--prompt", p)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, cli, args...)
	cmd.Dir = filepath.Dir(cli)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	background(cmd)
	if err := cmd.Start(); err != nil {
		return Heard{}, err
	}
	// normal priority: it's live, and 12 of the PC's 24 threads still leave projection plenty
	if err := cmd.Wait(); err != nil {
		tail := strings.TrimSpace(errb.String())
		if i := strings.LastIndex(tail, "\n"); i >= 0 {
			tail = tail[i+1:]
		}
		return Heard{}, fmt.Errorf("speech recognition failed (%v): %s", err, tail)
	}
	h := Heard{Text: cleanText(out.String())}
	if lang == "auto" {
		h.Language, h.Prob = cliLang(errb.String())
	}
	return h, nil
}

// cleanText: whisper's output on one line, with its loops removed.
func cleanText(s string) string {
	return collapseRepeats(dedupe(strings.Join(strings.Fields(s), " ")))
}

// collapseRepeats removes a run of words repeated right after itself, of any
// length up to 12 words: "Край далекий Край далекий Край далекий" -> "Край
// далекий" (whisper loops like this on singing and music). Runs of 1-3 words
// collapse only from the third time.
func collapseRepeats(s string) string {
	words := strings.Fields(s)
	norm := func(w string) string {
		return strings.ToLower(strings.TrimFunc(w, func(r rune) bool { return unicode.IsPunct(r) }))
	}
	same := func(i, j, n int) bool {
		for k := 0; k < n; k++ {
			if norm(words[i+k]) != norm(words[j+k]) {
				return false
			}
		}
		return true
	}
	for changed := true; changed; {
		changed = false
		for n := 1; n <= 40 && !changed; n++ { // shortest loop first: "A B A B A B A B" is A B four times
			for i := 0; i+2*n <= len(words); i++ {
				c := 1 // copies in a row
				for i+(c+1)*n <= len(words) && same(i, i+c*n, n) {
					c++
				}
				// short runs ("слава Богу, слава Богу") are real speech twice; a third time is a loop
				if c >= 3 || (c == 2 && n >= 4) {
					words = append(words[:i+n], words[i+c*n:]...)
					changed = true
					break
				}
			}
		}
	}
	return strings.Join(words, " ")
}

// dedupe drops a sentence repeated right after itself ("Ибо так возлюбил Бог мир.
// Ибо так возлюбил Бог мир."), whisper's usual looping mistake.
func dedupe(text string) string {
	var out []string
	last := ""
	start := 0
	for i, r := range text {
		if r == '.' || r == '!' || r == '?' || r == '…' {
			end := i + len(string(r))
			sent := strings.TrimSpace(text[start:end])
			start = end
			if k := strings.ToLower(sent); k != "" && k != last {
				out = append(out, sent)
				last = k
			}
		}
	}
	if rest := strings.TrimSpace(text[start:]); rest != "" && strings.ToLower(rest) != last {
		out = append(out, rest)
	}
	return strings.Join(out, " ")
}
