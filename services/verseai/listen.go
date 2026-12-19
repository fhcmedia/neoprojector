package verseai

// Live listening: whisper.cpp's server runs in the background with the
// downloaded speech model; the app sends it short stretches of the
// sermon audio (16 kHz mono, cut at the preacher's pauses) and gets the
// words back. It only starts when someone presses Start listening, runs
// below normal priority so projection always wins, and stops with the app.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type listener struct {
	mu    sync.Mutex
	cmd   *exec.Cmd
	url   string
	model Model
	small bool // base-size models do worse with a prompt: they skip the start of the audio
	done  chan struct{}
	logs  *tailBuffer
	// cli mode: whisper-server crashed on this computer, so each phrase runs whisper-cli
	cli       string
	modelPath string
	threads   int
	slots     chan struct{} // parallel whisper-cli runs (2)
	fallback  string        // processor whisper-cli, used if the graphics-card one fails
	// second model for quick drafts (whisper-small next to turbo), run in parallel
	draftModel   string
	draftThreads int
	draftMu      sync.Mutex
	exeMu        sync.Mutex // guards cli and fallback
	// GigaAM through sherpa-onnx's websocket server (see sherpa.go)
	ws     *websocket.Conn
	wsAddr string
	wsMu   sync.Mutex
}

var errCrashed = errors.New("speech server crashed")

// probe: a server that accepts the connection but never answers mustn't hang listening
var probe = &http.Client{Timeout: 2 * time.Second}

// ListenInfo is what Start listening reports back.
type ListenInfo struct {
	Running bool   `json:"running"`
	Model   string `json:"model"`
	ModelID string `json:"modelId"`
	Threads int    `json:"threads"`
	// Mode is "server" (fast, stays loaded) or "cli" (one run per phrase; no live preview)
	Mode string `json:"mode"`
	GPU  bool   `json:"gpu"`
	// Draft: a second, small model gives the live preview while this one writes the lines
	Draft bool `json:"draft"`
}

// whisperEngine: the graphics-card build when it's downloaded, else the processor build.
// gpuFailed: the graphics-card build crashed this session; stay on the processor until restart.
var gpuFailed atomic.Bool

// Failures worth remembering across restarts, so listening doesn't retry a
// crash every time it starts (a marker file in the AI folder).
const (
	markGPU    = "speech-gpu-failed"    // the graphics-card build crashed on this computer
	markServer = "speech-server-failed" // whisper-server crashed: use whisper-cli right away
)

func mark(name string) {
	os.MkdirAll(aiDir(), 0o755)
	os.WriteFile(filepath.Join(aiDir(), name), nil, 0o644)
}
func marked(name string) bool {
	_, err := os.Stat(filepath.Join(aiDir(), name))
	return err == nil
}

func whisperEngine() (id string, gpu bool) {
	if m, ok := modelByID("engine-whisper-vulkan"); ok && installed(m) && !gpuFailed.Load() && !marked(markGPU) {
		return m.ID, true
	}
	return "engine-whisper-cpu", false
}

// speechModel: the one asked for if it's installed; otherwise small first (whisper.cpp
// on Windows runs on the processor, where small answers in well under a second and
// turbo takes a few), then turbo, then base.
func (s *Service) speechModel(id string) (Model, error) {
	order := []string{id, "gigaam-v4", "whisper-small", "whisper-turbo", "whisper-base"}
	for _, id := range order {
		if m, ok := modelByID(id); ok && installed(m) && (!isSherpa(m) || !marked(markSherpa)) {
			return m, nil
		}
	}
	return Model{}, errors.New("download a speech model first (Settings › AI Verse Finder)")
}

// engineExe finds an executable inside an unzipped engine (whisper.cpp keeps them in Release/).
func engineExe(engineID, name string) (string, error) {
	m, _ := modelByID(engineID)
	if !installed(m) {
		return "", fmt.Errorf("download %s first (Settings › AI Verse Finder)", m.Name)
	}
	dir, err := target(m)
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	found := ""
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.EqualFold(d.Name(), name) {
			found = p
			return fs.SkipAll
		}
		return nil
	})
	if found == "" {
		return "", fmt.Errorf("%s is missing from %s; remove it and download it again", name, m.Name)
	}
	return found, nil
}

// StartListening starts the speech engine with a speech model ("" = the
// fastest good one installed) and waits until it has loaded. Only the Start
// listening button calls it.
func (s *Service) StartListening(modelID string) (ListenInfo, error) {
	if !s.Hardware().Supported {
		return ListenInfo{}, errors.New("the AI Verse Finder is available on Windows only")
	}
	model, err := s.speechModel(modelID)
	if err != nil {
		return ListenInfo{}, err
	}
	if isSherpa(model) {
		info, err := s.startSherpa(model)
		if err == nil {
			return info, nil
		}
		if errors.Is(err, errCrashed) {
			mark(markSherpa) // fails on this computer: Whisper from now on
		}
		// GigaAM didn't start: fall back to Whisper
		ok := false
		for _, id := range []string{"whisper-small", "whisper-turbo", "whisper-base"} {
			if m, found := modelByID(id); found && installed(m) {
				model, ok = m, true
				break
			}
		}
		if !ok {
			return ListenInfo{}, fmt.Errorf("GigaAM didn't start (%v) and no Whisper model is downloaded", err)
		}
	}
	engine, gpu := whisperEngine()
	exe, err := engineExe(engine, "whisper-server")
	if err != nil {
		return ListenInfo{}, err
	}
	modelPath, err := target(model)
	if err != nil {
		return ListenInfo{}, err
	}
	var info ListenInfo
	if marked(markServer) {
		err = errCrashed // crashed before on this computer: straight to whisper-cli
	} else if info, err = s.startServer(exe, modelPath, model); errors.Is(err, errCrashed) {
		mark(markServer)
	}
	if errors.Is(err, errCrashed) {
		// some whisper.cpp builds' server crashes on Windows; whisper-cli from the same folder still works
		cli, cerr := engineExe(engine, "whisper-cli")
		if cerr != nil {
			return ListenInfo{}, err
		}
		info, err = s.startCLI(cli, modelPath, model), nil
		if gpu { // if the graphics-card build fails on a phrase, the processor build takes over
			if c, e := engineExe("engine-whisper-cpu", "whisper-cli"); e == nil {
				s.lmu.Lock()
				s.listen.exeMu.Lock()
				s.listen.fallback = c
				s.listen.exeMu.Unlock()
				s.lmu.Unlock()
			}
		}
	}
	info.GPU = gpu
	return info, err
}

func (s *Service) startCLI(cli, modelPath string, model Model) ListenInfo {
	s.lmu.Lock()
	defer s.lmu.Unlock()
	if old := s.listen; old != nil && old.cmd != nil && old.cmd.Process != nil {
		old.cmd.Process.Kill() // e.g. the GigaAM server, when switching to Whisper
		<-old.done
	}
	cores := s.Hardware().Cores
	t := listenThreads(cores)
	l := &listener{model: model, small: model.ID == "whisper-base", done: make(chan struct{}), logs: &tailBuffer{max: 8 << 10}, cli: cli, modelPath: modelPath, threads: t, slots: make(chan struct{}, 2)}
	// two runs at once: a light model drafts the words every second (grey), the
	// chosen model writes the accurate line. The draft must stay cheap: on the church
	// PC a small-model draft on 3 threads slowed turbo from ~2 s to ~10 s a phrase.
	// Base (2 threads) when it's downloaded; small only when it's not the main model.
	if model.ID != "whisper-base" && cores >= 8 {
		for _, id := range []string{"whisper-base", "whisper-small"} {
			m, ok := modelByID(id)
			if !ok || !installed(m) || id == model.ID {
				continue
			}
			if p, err := target(m); err == nil {
				// leave cores for projection: 12 physical -> accurate 8, draft 2
				l.draftThreads = 2
				l.draftModel, l.threads = p, max(4, t-l.draftThreads-2)
				t = l.threads
				break
			}
		}
	}
	s.listen = l
	return ListenInfo{Running: true, Model: model.Name, ModelID: model.ID, Threads: t, Mode: "cli", Draft: l.draftModel != ""}
}

func listenThreads(cores int) int {
	// half the threads (one per physical core on most machines), at most 12; projection keeps the rest
	t := cores / 2
	if t > 12 {
		t = 12
	}
	if t < 2 {
		t = 2
	}
	return t
}

func (s *Service) startServer(exe, modelPath string, model Model) (ListenInfo, error) {
	s.lmu.Lock()
	defer s.lmu.Unlock()
	threads := listenThreads(s.Hardware().Cores)
	if l := s.listen; l != nil {
		select {
		case <-l.done: // it died: start again below
		default:
			if l.model.ID == model.ID && l.cli == "" {
				return ListenInfo{Running: true, Model: l.model.Name, ModelID: l.model.ID, Threads: threads, Mode: "server"}, nil
			}
			// another model was picked: swap
			if l.cmd != nil {
				l.cmd.Process.Kill()
				<-l.done
			}
			s.listen = nil
		}
	}
	port, err := freePort()
	if err != nil {
		return ListenInfo{}, err
	}
	cmd := exec.Command(exe, "-m", modelPath, "-t", fmt.Sprint(threads), "--host", "127.0.0.1", "--port", fmt.Sprint(port), "-nt")
	cmd.Dir = filepath.Dir(exe)
	logs := &tailBuffer{max: 8 << 10}
	cmd.Stdout, cmd.Stderr = logs, logs
	background(cmd)
	if err := cmd.Start(); err != nil {
		return ListenInfo{}, fmt.Errorf("couldn't start speech recognition: %w", err)
	}
	// normal priority: it's live, and 12 of the PC's 24 threads still leave projection plenty
	l := &listener{cmd: cmd, url: fmt.Sprintf("http://127.0.0.1:%d", port), model: model, small: model.ID == "whisper-base", done: make(chan struct{}), logs: logs}
	go func() { cmd.Wait(); close(l.done) }()
	// loading a model takes a few seconds (turbo: ~2 s from an SSD)
	deadline := time.Now().Add(30 * time.Second)
	for {
		select {
		case <-l.done:
			return ListenInfo{}, fmt.Errorf("%w while loading (exit code %d): %s", errCrashed, cmd.ProcessState.ExitCode(), l.logs.lastN(4))
		default:
		}
		if r, err := probe.Get(l.url + "/"); err == nil {
			r.Body.Close()
			break
		}
		if time.Now().After(deadline) {
			cmd.Process.Kill()
			<-l.done
			return ListenInfo{}, fmt.Errorf("%w: took too long to start", errCrashed)
		}
		time.Sleep(200 * time.Millisecond)
	}
	s.listen = l
	return ListenInfo{Running: true, Model: model.Name, ModelID: model.ID, Threads: threads, Mode: "server"}, nil
}

// StopListening stops the speech engine and frees its memory.
func (s *Service) StopListening() {
	s.lmu.Lock()
	l := s.listen
	s.listen = nil
	s.lmu.Unlock()
	if l != nil && l.cmd != nil && l.cmd.Process != nil {
		l.cmd.Process.Kill()
		<-l.done
	}
}

// ServiceShutdown: never leave the speech engine running after the app closes.
func (s *Service) ServiceShutdown() error {
	s.StopListening()
	return nil
}

// TranscribeOptions tune one request.
type TranscribeOptions struct {
	Language string `json:"language"` // "ru", "en" or "auto"
	Prompt   string `json:"prompt"`   // the words just before, so names and references stay consistent
	// Draft: a quick rough version from the small model (the grey live text) while
	// the accurate model works; same as a normal run when there's no draft model
	Draft bool `json:"draft"`
}

// Transcribe turns audio into text. pcm is base64 of 16-bit little-endian
// mono samples at 16 kHz (at most 30 seconds).
func (s *Service) Transcribe(pcm string, opts TranscribeOptions) (string, error) {
	h, err := s.TranscribeDetect(pcm, opts)
	return h.Text, err
}

// TranscribeDetect is Transcribe that also says which language whisper heard
// when opts.Language is "auto" (Live sermon's Auto language setting).
func (s *Service) TranscribeDetect(pcm string, opts TranscribeOptions) (Heard, error) {
	s.lmu.Lock()
	l := s.listen
	s.lmu.Unlock()
	if l == nil {
		return Heard{}, errors.New("listening is off")
	}
	select {
	case <-l.done:
		return Heard{}, fmt.Errorf("speech recognition stopped: %s", l.logs.last())
	default:
	}
	raw, err := base64.StdEncoding.DecodeString(pcm)
	if err != nil {
		return Heard{}, err
	}
	if len(raw) > 30*16000*2 {
		raw = raw[len(raw)-30*16000*2:]
	}
	if l.small {
		opts.Prompt = ""
	}
	if !opts.Draft {
		keepPhrase(raw)
	}
	if l.ws != nil {
		// GigaAM knows Russian only
		text, err := l.transcribeSherpa(raw)
		return Heard{Text: text}, err
	}
	if l.cli != "" {
		return l.transcribeCLI(raw, opts)
	}
	return transcribeHeard(l.url, raw, opts)
}

func transcribe(base string, pcm []byte, opts TranscribeOptions) (string, error) {
	h, err := transcribeHeard(base, pcm, opts)
	return h.Text, err
}

func transcribeHeard(base string, pcm []byte, opts TranscribeOptions) (Heard, error) {
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	fw, _ := w.CreateFormFile("file", "audio.wav")
	fw.Write(wavHeader(len(pcm)))
	fw.Write(pcm)
	lang := opts.Language
	if lang == "" {
		lang = "auto"
	}
	// verbose_json carries the language whisper detected; only needed for "auto"
	format := "json"
	if lang == "auto" {
		format = "verbose_json"
	}
	for k, v := range map[string]string{
		"response_format": format,
		"temperature":     "0",
		"temperature_inc": "0", // no slow retries at higher temperatures: the next stretch is already waiting
		"language":        lang,
		"no_timestamps":   "true",
		"suppress_nst":    "true", // no "[music]" / "(applause)"
	} {
		w.WriteField(k, v)
	}
	if p := strings.TrimSpace(opts.Prompt); p != "" {
		w.WriteField("prompt", p)
	}
	w.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, base+"/inference", &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return Heard{}, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return Heard{}, fmt.Errorf("speech recognition said %s: %s", resp.Status, strings.TrimSpace(string(b)))
	}
	var out struct {
		Text     string             `json:"text"`
		Error    string             `json:"error"`
		Language string             `json:"language"`
		Detected string             `json:"detected_language"`
		Probs    map[string]float64 `json:"language_probabilities"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return Heard{}, err
	}
	if out.Error != "" {
		return Heard{}, errors.New(out.Error)
	}
	h := Heard{Text: cleanText(out.Text)}
	if lang == "auto" {
		named := out.Detected
		if named == "" {
			named = out.Language
		}
		h.Language, h.Prob = bestLang(out.Probs, named)
	}
	return h, nil
}

func wavHeader(n int) []byte {
	h := new(bytes.Buffer)
	h.WriteString("RIFF")
	binary.Write(h, binary.LittleEndian, uint32(36+n))
	h.WriteString("WAVEfmt ")
	for _, v := range []any{uint32(16), uint16(1), uint16(1), uint32(16000), uint32(32000), uint16(2), uint16(16)} {
		binary.Write(h, binary.LittleEndian, v)
	}
	h.WriteString("data")
	binary.Write(h, binary.LittleEndian, uint32(n))
	return h.Bytes()
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

// tailBuffer keeps the end of the engine's output, for error messages.
type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
	max int
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

func (t *tailBuffer) lastN(n int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(string(t.buf)), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " | ")
}

func (t *tailBuffer) last() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(string(t.buf)), "\n")
	if len(lines) == 0 || lines[0] == "" {
		return "no details"
	}
	return strings.TrimSpace(lines[len(lines)-1])
}
