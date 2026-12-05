// Package devlink is the developer connection: someone at the church PC
// types a PIN from the developer into Settings › AI Verse Finder, and the
// app connects to the relay (neoprojector-relay on Railway). The developer
// can then run diagnostics from the fixed list below and read logs. There is
// no shell: only these commands exist. Once paired it stays connected, also
// after restarts, until someone presses Disconnect on this computer (or the
// developer unpairs it from the dashboard).
package devlink

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/adrg/xdg"
	"github.com/wailsapp/wails/v3/pkg/application"

	"neoprojector/services/verseai"
)

const relay = "https://neoprojector-relay-production.up.railway.app"

type Service struct {
	mu     sync.Mutex
	ai     *verseai.Service
	token  string
	cancel context.CancelFunc
	since  time.Time
	last   string // last command, for the screen
	events []json.RawMessage
	flush  bool
}

func New(ai *verseai.Service) *Service { return &Service{ai: ai} }

func (*Service) ServiceName() string { return "devlink" }

type Status struct {
	Connected bool   `json:"connected"`
	Since     int64  `json:"since"`
	Last      string `json:"last"`
}

func (s *Service) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Status{Connected: s.token != "", Last: s.last}
	if st.Connected {
		st.Since = s.since.UnixMilli()
	}
	return st
}

var client = &http.Client{Timeout: 40 * time.Second}

func post(path, token string, body any, out any) error {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, relay+path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("X-Device-Token", token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		var e struct{ Error string }
		json.Unmarshal(rb, &e)
		if e.Error == "" {
			e.Error = resp.Status
		}
		return errors.New(e.Error)
	}
	if out != nil {
		return json.Unmarshal(rb, out)
	}
	return nil
}

// Connect pairs with the developer using the PIN they gave.
func (s *Service) Connect(pin string) error {
	s.Disconnect()
	var r struct{ Token string }
	if err := post("/device/join", "", map[string]string{"pin": pin, "name": hostname()}, &r); err != nil {
		return err
	}
	saveToken(r.Token)
	s.start(r.Token)
	return nil
}

func (s *Service) Disconnect() {
	s.mu.Lock()
	tok, cancel := s.token, s.cancel
	s.token, s.cancel = "", nil
	s.mu.Unlock()
	saveToken("")
	if cancel != nil {
		cancel()
	}
	if tok != "" {
		post("/device/bye", tok, map[string]string{}, nil)
	}
}

// ServiceStartup reconnects a paired computer.
func (s *Service) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	if tok := savedToken(); tok != "" {
		s.start(tok)
	}
	return nil
}

// ServiceShutdown stops polling but keeps the pairing for the next launch.
func (s *Service) ServiceShutdown() error {
	s.mu.Lock()
	if s.cancel != nil {
		s.cancel()
	}
	s.mu.Unlock()
	return nil
}

func tokenPath() string { return filepath.Join(xdg.ConfigHome, "neoprojector", "devlink.json") }

func savedToken() string {
	b, err := os.ReadFile(tokenPath())
	if err != nil {
		return ""
	}
	var v struct{ Token string }
	json.Unmarshal(b, &v)
	return v.Token
}

func saveToken(tok string) {
	if tok == "" {
		os.Remove(tokenPath())
		return
	}
	os.MkdirAll(filepath.Dir(tokenPath()), 0o700)
	b, _ := json.Marshal(map[string]string{"token": tok})
	os.WriteFile(tokenPath(), b, 0o600)
}

func (s *Service) start(tok string) {
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.token, s.cancel, s.since, s.last = tok, cancel, time.Now(), ""
	s.mu.Unlock()
	go s.loop(ctx, tok)
}

// Log sends lines to the developer while connected (the Live sermon panel reports its errors here).
func (s *Service) Log(line string) {
	s.mu.Lock()
	tok := s.token
	s.mu.Unlock()
	if tok != "" {
		go post("/device/log", tok, map[string]any{"lines": []string{line}}, nil)
	}
}

// Event streams one Live sermon event to the developer's dashboard while
// connected: kind is status | level | partial | line | ref | clear, data is JSON.
func (s *Service) Event(kind string, data string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token == "" || len(s.events) > 500 {
		return
	}
	if !json.Valid([]byte(data)) {
		data = "null"
	}
	b, _ := json.Marshal(map[string]any{"type": kind, "data": json.RawMessage(data)})
	s.events = append(s.events, b)
	if !s.flush {
		s.flush = true
		tok := s.token
		// batch a quarter second of events into one request
		time.AfterFunc(250*time.Millisecond, func() {
			s.mu.Lock()
			evs := s.events
			s.events, s.flush = nil, false
			s.mu.Unlock()
			if len(evs) > 0 {
				post("/device/event", tok, map[string]any{"events": evs}, nil)
			}
		})
	}
}

type command struct {
	ID   string          `json:"id"`
	Cmd  string          `json:"cmd"`
	Args json.RawMessage `json:"args"`
}

func (s *Service) loop(ctx context.Context, tok string) {
	fails := 0
	for ctx.Err() == nil {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, relay+"/device/next", nil)
		req.Header.Set("X-Device-Token", tok)
		req.Header.Set("X-Device-Name", hostname())
		resp, err := client.Do(req)
		if err == nil && resp.StatusCode == http.StatusUnauthorized {
			resp.Body.Close()
			s.mu.Lock()
			if s.token == tok {
				s.token, s.cancel = "", nil
				saveToken("")
			}
			s.mu.Unlock()
			return // unpaired by the developer
		}
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
			}
			fails++
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Duration(min(fails, 10)) * 2 * time.Second):
			}
			continue
		}
		fails = 0
		var r struct{ Cmds []command }
		json.NewDecoder(resp.Body).Decode(&r)
		resp.Body.Close()
		for _, c := range r.Cmds {
			go func(c command) {
				s.mu.Lock()
				s.last = c.Cmd
				s.mu.Unlock()
				out, err := s.run(c)
				res := map[string]any{"id": c.ID, "ok": err == nil, "output": out}
				if err != nil {
					res["error"] = err.Error()
				}
				post("/device/result", tok, res, nil)
			}(c)
		}
	}
}

// run executes one command from the fixed list.
func (s *Service) run(c command) (string, error) {
	var a struct {
		Model string   `json:"model"`
		Args  []string `json:"args"`
		Exe   string   `json:"exe"`
		Lines int      `json:"lines"`
		Name  string   `json:"name"`
		Data  string   `json:"data"` // base64
	}
	if len(c.Args) > 0 {
		json.Unmarshal(c.Args, &a)
	}
	switch c.Cmd {
	case "ping":
		return "pong", nil
	case "crashes":
		return crashReports()
	case "phrase-audio": // a recent stretch's audio, base64 WAV (back: 1 = latest)
		var p struct{ Back int }
		json.Unmarshal(c.Args, &p)
		return verseai.RecentPhrase(max(1, p.Back))
	case "unpair":
		go func() { time.Sleep(time.Second); s.Disconnect() }()
		return "unpaired", nil
	case "diag":
		return s.ai.Diagnostics(), nil
	case "logs":
		return tailLog(a.Lines), nil
	case "listen-test":
		return s.ai.DiagnoseListen(a.Model, a.Args), nil
	case "engine":
		return s.ai.RunEngine(a.Exe, a.Args), nil
	case "listen-start":
		info, err := s.ai.StartListening(a.Model)
		b, _ := json.Marshal(info)
		return string(b), err
	case "listen-stop":
		s.ai.StopListening()
		return "stopped", nil
	case "download":
		return "started", s.ai.Download(a.Model)
	case "fetch-engine":
		var f struct{ URL, SHA256, Dir string }
		json.Unmarshal(c.Args, &f)
		return verseai.FetchEngine(f.URL, f.SHA256, f.Dir)
	case "sample":
		data, err := base64.StdEncoding.DecodeString(a.Data)
		if err != nil {
			return "", err
		}
		return verseai.SaveSample(a.Name, data)
	}
	return "", fmt.Errorf("unknown command %q (ping, diag, logs, listen-test, engine, listen-start, listen-stop, download, fetch-engine, sample)", c.Cmd)
}

func hostname() string { h, _ := os.Hostname(); return h }

// tailLog: the end of the app's log file.
func tailLog(n int) string {
	if n <= 0 || n > 2000 {
		n = 200
	}
	p := filepath.Join(xdg.StateHome, "neoprojector", "logs", "app.log")
	f, err := os.Open(p)
	if err != nil {
		return err.Error()
	}
	defer f.Close()
	st, _ := f.Stat()
	size := st.Size()
	start := size - 256*1024
	if start < 0 {
		start = 0
	}
	f.Seek(start, io.SeekStart)
	b, _ := io.ReadAll(f)
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}

// crashReports: the last Windows "Application Error" events (which program
// crashed, and in which DLL), read-only.
func crashReports() (string, error) {
	if runtime.GOOS != "windows" {
		return "windows only", nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "wevtutil", "qe", "Application", "/q:*[System[Provider[@Name='Application Error']]]", "/c:8", "/rd:true", "/f:text")
	verseai.Background(cmd) // no console window over the projector
	out, err := cmd.CombinedOutput()
	return string(out), err
}
