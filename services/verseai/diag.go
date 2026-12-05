package verseai

// Diagnostics for the developer connection (services/devlink): what's on
// this computer, and the speech engine run in the open with its full output.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/adrg/xdg"
)

func aiDir() string { return filepath.Join(xdg.DataHome, "neoprojector", "ai") }

// Diagnostics is a JSON report: hardware, recommendation, models, the files in the AI folder.
func (s *Service) Diagnostics() string {
	type file struct {
		Path string `json:"path"`
		Size int64  `json:"size"`
	}
	var files []file
	filepath.WalkDir(aiDir(), func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if st, e := d.Info(); e == nil {
				rel, _ := filepath.Rel(aiDir(), p)
				files = append(files, file{rel, st.Size()})
			}
		}
		return nil
	})
	s.lmu.Lock()
	listening := ""
	if s.listen != nil {
		listening = s.listen.model.ID
	}
	s.lmu.Unlock()
	b, _ := json.MarshalIndent(map[string]any{
		"os": runtime.GOOS + "/" + runtime.GOARCH, "hardware": s.Hardware(), "recommendation": s.Recommendation(),
		"models": s.Models(), "aiDir": aiDir(), "files": files, "listening": listening,
	}, "", " ")
	return string(b)
}

// DiagnoseListen runs whisper-server the way Start listening does, but
// waits up to 25 s and reports everything it printed, its exit code and
// whether it answered.
func (s *Service) DiagnoseListen(modelID string, extra []string) string {
	model, err := s.speechModel(modelID)
	if err != nil {
		return err.Error()
	}
	exe, err := engineExe("engine-whisper-cpu", "whisper-server")
	if err != nil {
		return err.Error()
	}
	mp, _ := target(model)
	port, _ := freePort()
	args := append([]string{"-m", mp, "-t", fmt.Sprint(listenThreads(s.Hardware().Cores)), "--host", "127.0.0.1", "--port", fmt.Sprint(port), "-nt"}, extra...)
	cmd := exec.Command(exe, args...)
	cmd.Dir = filepath.Dir(exe)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	background(cmd)
	t0 := time.Now()
	if err := cmd.Start(); err != nil {
		return "start failed: " + err.Error()
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	answered := false
	var exitErr error
	exited := false
loop:
	for time.Since(t0) < 25*time.Second {
		select {
		case exitErr = <-done:
			exited = true
			break loop
		default:
		}
		if r, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", port)); err == nil {
			r.Body.Close()
			answered = true
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if !exited {
		cmd.Process.Kill()
		<-done
	}
	return fmt.Sprintf("exe: %s\nargs: %q\nanswered: %v after %s\nexited by itself: %v (%v, code %d)\n--- output ---\n%s",
		exe, args, answered, time.Since(t0).Round(time.Millisecond), exited, exitErr, cmd.ProcessState.ExitCode(), out.String())
}

var engineName = regexp.MustCompile(`^(whisper|llama)-[a-z0-9-]+$`)

// RunEngine runs one of the downloaded engine programs (whisper-*, llama-*)
// with arguments, for up to two minutes, and returns its output and exit code.
func (s *Service) RunEngine(name string, args []string) string {
	if !engineName.MatchString(name) {
		return "only whisper-* and llama-* programs from the downloaded engines"
	}
	var exe string
	for _, id := range []string{"engine-whisper-cpu", "engine-llama-vulkan", "engine-llama-cpu"} {
		if p, err := engineExe(id, name); err == nil {
			exe = p
			break
		}
	}
	if exe == "" {
		return name + " not found in the downloaded engines"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Dir = filepath.Dir(exe)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	background(cmd)
	err := cmd.Run()
	code := -1
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	}
	o := out.String()
	if len(o) > 60000 {
		o = o[:20000] + "\n…\n" + o[len(o)-40000:]
	}
	return fmt.Sprintf("exe: %s\nerr: %v, code %d\n%s", exe, err, code, o)
}

// SaveSample stores audio sent through the developer connection (for testing
// recognition without a live microphone); returns its path.
func SaveSample(name string, data []byte) (string, error) {
	name = filepath.Base(name)
	if !strings.HasSuffix(strings.ToLower(name), ".wav") {
		return "", errors.New("wav only")
	}
	p := filepath.Join(aiDir(), "samples", name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return "", err
	}
	return p, os.WriteFile(p, data, 0o644)
}
