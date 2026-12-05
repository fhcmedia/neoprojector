// Package devlink is the developer connection: someone at the church PC
// types a PIN from the developer into Settings › AI Verse Finder, and the
// app connects to the relay (neoprojector-relay on Railway). The developer
// can then run diagnostics from the fixed list below and read logs. There is
// no shell: only these commands exist. It never connects by itself, and
// Disconnect (or closing the app) ends it.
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
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/adrg/xdg"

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
	host, _ := os.Hostname()
	var r struct{ Token string }
	if err := post("/device/join", "", map[string]string{"pin": pin, "name": host}, &r); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.token, s.cancel, s.since, s.last = r.Token, cancel, time.Now(), ""
	s.mu.Unlock()
	go s.loop(ctx, r.Token)
	return nil
}

func (s *Service) Disconnect() {
	s.mu.Lock()
	tok, cancel := s.token, s.cancel
	s.token, s.cancel = "", nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		post("/device/bye", tok, map[string]string{}, nil)
	}
}

func (s *Service) ServiceShutdown() error {
	s.Disconnect()
	return nil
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
		resp, err := client.Do(req)
		if err == nil && resp.StatusCode == http.StatusUnauthorized {
			resp.Body.Close()
			s.mu.Lock()
			if s.token == tok {
				s.token, s.cancel = "", nil
			}
			s.mu.Unlock()
			return // the developer ended the session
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
