// Package verseai is the AI Verse Finder: local models listen to the
// preacher and suggest Bible verses for the operator to approve. This
// first part detects the hardware, recommends models that fit next to
// projection, and downloads them — only when someone clicks.
package verseai

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/adrg/xdg"
	"github.com/wailsapp/wails/v3/pkg/application"
)

const downloadEvent = "verseai:download"

type Service struct {
	mu      sync.Mutex
	hw      *Hardware
	running map[string]*job

	lmu    sync.Mutex
	listen *listener
}

type job struct {
	cancel context.CancelFunc
	done   atomic.Int64
}

func New() *Service { return &Service{running: map[string]*job{}} }

func (*Service) ServiceName() string { return "verseai" }

// Hardware is detected once per launch (registry reads, no load on the GPU).
func (s *Service) Hardware() Hardware {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hw == nil {
		h := detect()
		s.hw = &h
	}
	return *s.hw
}

func (s *Service) Recommendation() Recommendation { return Recommend(s.Hardware()) }

// ModelStatus is a catalog entry plus what's on this computer.
type ModelStatus struct {
	Model
	Installed   bool  `json:"installed"`
	Downloading bool  `json:"downloading"`
	Done        int64 `json:"done"`
}

func (s *Service) Models() []ModelStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ModelStatus, 0, len(Catalog))
	for _, m := range Catalog {
		if m.Size == 0 { // not published yet (the GPU speech engine can still be installed over the developer connection)
			continue
		}
		st := ModelStatus{Model: m, Installed: installed(m)}
		if j := s.running[m.ID]; j != nil {
			st.Downloading, st.Done = true, j.done.Load()
		}
		out = append(out, st)
	}
	return out
}

// DownloadProgress is sent on "verseai:download" while a file downloads.
type DownloadProgress struct {
	ID    string `json:"id"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
	State string `json:"state"` // downloading | verifying | done | failed | cancelled
	Error string `json:"error,omitempty"`
}

// Download starts fetching one model in the background. It never runs
// by itself: only the Download button in Settings calls it.
func (s *Service) Download(id string) error {
	if !s.Hardware().Supported {
		return errors.New("the AI Verse Finder is available on Windows only")
	}
	m, ok := modelByID(id)
	if !ok || m.Size == 0 {
		return fmt.Errorf("unknown model %q", id)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running[id] != nil {
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	j := &job{cancel: cancel}
	s.running[id] = j
	go func() {
		err := s.fetch(ctx, m, j)
		s.mu.Lock()
		delete(s.running, id)
		s.mu.Unlock()
		switch {
		case errors.Is(err, context.Canceled):
			emit(DownloadProgress{ID: id, State: "cancelled", Total: m.Size})
		case err != nil:
			emit(DownloadProgress{ID: id, State: "failed", Error: err.Error(), Total: m.Size})
		default:
			emit(DownloadProgress{ID: id, State: "done", Done: m.Size, Total: m.Size})
		}
	}()
	return nil
}

func (s *Service) Cancel(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if j := s.running[id]; j != nil {
		j.cancel()
	}
}

func (s *Service) Remove(id string) error {
	m, ok := modelByID(id)
	if !ok {
		return fmt.Errorf("unknown model %q", id)
	}
	p, err := target(m)
	if err != nil {
		return err
	}
	return os.RemoveAll(p)
}

func (s *Service) fetch(ctx context.Context, m Model, j *job) error {
	dest, err := target(m)
	if err != nil {
		return err
	}
	part := dest + ".part"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.URL, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download failed: %s", resp.Status)
	}
	f, err := os.Create(part)
	if err != nil {
		return err
	}
	h := sha256.New()
	buf := make([]byte, 1<<20)
	last := time.Time{}
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				return werr
			}
			h.Write(buf[:n])
			j.done.Add(int64(n))
			if time.Since(last) > 250*time.Millisecond {
				last = time.Now()
				emit(DownloadProgress{ID: m.ID, Done: j.done.Load(), Total: m.Size, State: "downloading"})
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			os.Remove(part)
			return rerr
		}
	}
	f.Close()
	emit(DownloadProgress{ID: m.ID, Done: j.done.Load(), Total: m.Size, State: "verifying"})
	if got := hex.EncodeToString(h.Sum(nil)); got != m.SHA256 {
		os.Remove(part)
		return fmt.Errorf("the download is damaged (checksum mismatch); try again")
	}
	if m.Zip {
		defer os.Remove(part)
		return unzip(part, dest)
	}
	return os.Rename(part, dest)
}

// target is where a model lives: <data>/neoprojector/ai/<file>
// (engines unzip into a folder of that name).
func target(m Model) (string, error) {
	p, err := xdg.DataFile(filepath.Join("neoprojector", "ai", m.File))
	if err != nil {
		return "", err
	}
	return p, os.MkdirAll(filepath.Dir(p), 0o755)
}

func installed(m Model) bool {
	p, err := target(m)
	if err != nil {
		return false
	}
	st, err := os.Stat(p)
	if err != nil {
		return false
	}
	return m.Zip == st.IsDir() && (st.IsDir() || st.Size() == m.Size)
}

func unzip(src, dest string) error {
	r, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer r.Close()
	tmp := dest + ".unzip"
	os.RemoveAll(tmp)
	for _, f := range r.File {
		p := filepath.Join(tmp, f.Name)
		if !strings.HasPrefix(p, filepath.Clean(tmp)+string(os.PathSeparator)) {
			return fmt.Errorf("unsafe path in archive: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			os.MkdirAll(p, 0o755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(p)
		if err == nil {
			_, err = io.Copy(out, rc)
			out.Close()
		}
		rc.Close()
		if err != nil {
			return err
		}
	}
	os.RemoveAll(dest)
	return os.Rename(tmp, dest)
}

func emit(p DownloadProgress) {
	if app := application.Get(); app != nil {
		app.Event.Emit(downloadEvent, p)
	}
}
