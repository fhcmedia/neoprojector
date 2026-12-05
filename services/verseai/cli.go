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
)

// transcribeCLI runs whisper-cli on one phrase (used when whisper-server
// crashes on this computer). One at a time; greedy decoding for speed.
func (l *listener) transcribeCLI(pcm []byte, opts TranscribeOptions) (string, error) {
	model, threads, mu := l.modelPath, l.threads, &l.cliMu
	if opts.Draft && l.draftModel != "" {
		// quick draft with the small model, alongside the accurate run
		model, threads, mu = l.draftModel, l.draftThreads, &l.draftMu
	}
	mu.Lock()
	defer mu.Unlock()
	exe, fallback := l.exes()
	text, err := l.runCLI(exe, model, threads, pcm, opts)
	if err != nil && fallback != "" {
		l.logs.Write([]byte("graphics-card speech failed, switching to the processor: " + err.Error() + "\n"))
		l.useFallback(exe)
		return l.runCLI(fallback, model, threads, pcm, opts)
	}
	return text, err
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
	}
}

// audioCtx: encode only as much audio as the phrase holds (50 frames a second,
// plus headroom) instead of whisper's fixed 30 s window: several times faster
// on short phrases with the same words. Below ~700 frames large-v3-turbo starts
// repeating the last sentence, so that's the floor.
func audioCtx(pcmBytes int) int {
	n := pcmBytes/32000*50 + 300
	if n < 700 {
		n = 700
	}
	if n > 1500 {
		n = 1500
	}
	return n
}

func (l *listener) runCLI(cli, model string, threads int, pcm []byte, opts TranscribeOptions) (string, error) {
	f, err := os.CreateTemp("", "neoprojector-phrase-*.wav")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	f.Write(wavHeader(len(pcm)))
	f.Write(pcm)
	f.Close()
	lang := opts.Language
	if lang == "" {
		lang = "auto"
	}
	// greedy decoding; temperature fallback stays on (it re-decodes when the text loops)
	args := []string{"-m", model, "-f", f.Name(), "-l", lang, "-t", fmt.Sprint(threads), "-nt", "-np", "-bs", "1", "-bo", "1", "-ac", fmt.Sprint(audioCtx(len(pcm)))}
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
		return "", err
	}
	// normal priority: it's live, and 12 of the PC's 24 threads still leave projection plenty
	if err := cmd.Wait(); err != nil {
		tail := strings.TrimSpace(errb.String())
		if i := strings.LastIndex(tail, "\n"); i >= 0 {
			tail = tail[i+1:]
		}
		return "", fmt.Errorf("speech recognition failed (%v): %s", err, tail)
	}
	return dedupe(strings.Join(strings.Fields(out.String()), " ")), nil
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
