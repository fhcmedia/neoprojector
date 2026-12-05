package verseai

// Diagnostics for the developer connection (services/devlink): what's on
// this computer, and the speech engine run in the open with its full output.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	engine, _ := whisperEngine()
	exe, err := engineExe(engine, "whisper-server")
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

var engineName = regexp.MustCompile(`^(whisper|llama|sherpa)-[a-z0-9-]+$`)

// RunEngine runs one of the downloaded engine programs (whisper-*, llama-*)
// with arguments, for up to two minutes, and returns its output and exit code.
func (s *Service) RunEngine(name string, args []string) string {
	if !engineName.MatchString(name) {
		return "only whisper-* and llama-* programs from the downloaded engines"
	}
	var exe string
	dir := ""
	if len(args) > 0 && strings.HasPrefix(args[0], "@") { // "@whisper-vulkan" picks the engine folder
		dir, args = args[0][1:], args[1:]
	}
	var env []string
	for len(args) > 0 && strings.HasPrefix(args[0], "%") { // "%GGML_VK_VISIBLE_DEVICES=0": Vulkan settings only
		kv := args[0][1:]
		if !vkEnv.MatchString(kv) {
			return fmt.Sprintf("only VK_* and GGML_VK_* settings: %q", kv)
		}
		env, args = append(env, kv), args[1:]
	}
	for _, id := range []string{"engine-whisper-vulkan", "engine-whisper-cpu", "engine-llama-vulkan", "engine-llama-cpu"} {
		m, _ := modelByID(id)
		if dir != "" && m.File != dir {
			continue
		}
		if p, err := engineExe(id, name); err == nil {
			exe = p
			break
		}
	}
	if exe == "" && dir != "" && engineDir.MatchString(dir) {
		// an engine installed by fetch-engine that isn't in the catalog yet (e.g. sherpa-onnx)
		root := filepath.Join(aiDir(), dir)
		filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() && strings.EqualFold(d.Name(), name+".exe") && exe == "" {
				exe = p
			}
			return nil
		})
	}
	if exe == "" {
		return name + " not found in the downloaded engines"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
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

var vkEnv = regexp.MustCompile(`^(VK|GGML_VK)_[A-Z0-9_]+=[A-Za-z0-9_,~.:-]*$`)

var engineDir = regexp.MustCompile(`^(whisper|sherpa)-[a-z0-9.-]+$`)

// FetchEngine installs an engine build from this project's own GitHub
// releases (checksum required) into the AI folder, for testing new engine
// builds through the developer connection without an app release.
func FetchEngine(url, sha, dir string) (string, error) {
	if !strings.HasPrefix(url, "https://github.com/fhcmedia/neoprojector/releases/download/") || !strings.HasSuffix(url, ".zip") {
		return "", errors.New("only zips from fhcmedia/neoprojector releases")
	}
	if !engineDir.MatchString(dir) || len(sha) != 64 {
		return "", errors.New("dir must be whisper-* or sherpa-*, sha256 required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download failed: %s", resp.Status)
	}
	tmp := filepath.Join(aiDir(), dir+".zip.part")
	os.MkdirAll(aiDir(), 0o755)
	f, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), resp.Body)
	f.Close()
	defer os.Remove(tmp)
	if err != nil {
		return "", err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != strings.ToLower(sha) {
		return "", fmt.Errorf("checksum mismatch: %s", got)
	}
	dest := filepath.Join(aiDir(), dir)
	if err := unzip(tmp, dest); err != nil {
		return "", err
	}
	return fmt.Sprintf("installed %d bytes into %s", n, dest), nil
}

// Background hides the console window of a helper process (for other packages).
func Background(cmd *exec.Cmd) { background(cmd) }
