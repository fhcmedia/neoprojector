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
	l.cliMu.Lock()
	defer l.cliMu.Unlock()
	text, err := l.runCLI(l.cli, pcm, opts)
	if err != nil && l.fallback != "" {
		l.logs.Write([]byte("graphics-card speech failed, switching to the processor: " + err.Error() + "\n"))
		l.cli, l.fallback = l.fallback, ""
		return l.runCLI(l.cli, pcm, opts)
	}
	return text, err
}

// audioCtx: encode only as much audio as the phrase holds (50 frames a second,
// plus headroom) instead of whisper's fixed 30 s window: several times faster
// on short phrases with the same words.
func audioCtx(pcmBytes int) int {
	n := pcmBytes/32000*50 + 50 + 64
	if n > 1500 {
		n = 1500
	}
	return n
}

func (l *listener) runCLI(cli string, pcm []byte, opts TranscribeOptions) (string, error) {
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
	args := []string{"-m", l.modelPath, "-f", f.Name(), "-l", lang, "-t", fmt.Sprint(l.threads), "-nt", "-np", "-nf", "-bs", "1", "-bo", "1", "-ac", fmt.Sprint(audioCtx(len(pcm)))}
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
	return strings.Join(strings.Fields(out.String()), " "), nil
}
