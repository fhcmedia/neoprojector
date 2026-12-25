package media

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/adrg/xdg"
	"github.com/charmbracelet/log"
	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Files dropped from somewhere that isn't a folder on disk (a picture
// dragged out of a web browser, Photos, WhatsApp, a zip, or a OneDrive
// file that's online-only) never reach Wails' file drop: WebView2 refuses
// to hand them over ("additional File object is not a file on the disk")
// and the drop did nothing. The page reads such files itself and saves
// them here, then DropFiles reports them like any other drop.

// maxDropped bounds one dropped file (it crosses as base64).
const maxDropped = 300 << 20

// droppedKeep: saved drops are only needed until they're imported (copied
// into the media folder), so older ones are removed.
const droppedKeep = 24 * time.Hour

func droppedDir() (string, error) {
	p, err := xdg.DataFile("neoprojector/dropped/.touch")
	if err != nil {
		return "", err
	}
	return filepath.Dir(p), nil
}

// safeName keeps a dropped file's name usable on any file system.
func safeName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.Trim(name, " .")
	if name == "" {
		name = "picture"
	}
	return name
}

// SaveDropped writes a dropped file's bytes (base64) to disk and returns
// its path.
func (s *Service) SaveDropped(ctx context.Context, name, data string) (string, error) {
	if len(data) > maxDropped/3*4+4 {
		return "", fmt.Errorf("%s is too big to drop (over %d MB): add it with the button instead", name, maxDropped>>20)
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return "", fmt.Errorf("dropped file: %w", err)
	}
	if len(raw) == 0 {
		return "", errors.New("the dropped file is empty")
	}
	root, err := droppedDir()
	if err != nil {
		return "", err
	}
	cleanDropped(root)
	dir := filepath.Join(root, uuid.NewString())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(dir, safeName(name))
	if err := os.WriteFile(p, raw, 0o644); err != nil {
		return "", err
	}
	log.Info("media: saved a dropped file that wasn't on disk", "name", filepath.Base(p), "bytes", len(raw))
	return p, nil
}

func cleanDropped(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		if info, err := e.Info(); err == nil && e.IsDir() && time.Since(info.ModTime()) > droppedKeep {
			_ = os.RemoveAll(filepath.Join(root, e.Name()))
		}
	}
}

// DropFiles reports saved drops to the page as "media:files-dropped", the
// event a normal drop sends (targetID: the data-file-drop-target the files
// landed on).
func (s *Service) DropFiles(ctx context.Context, targetID string, paths []string) {
	payload := map[string]any{"paths": paths}
	if targetID != "" {
		payload["target_id"] = targetID
	}
	if app := application.Get(); app != nil {
		app.Event.Emit("media:files-dropped", payload)
	}
}
