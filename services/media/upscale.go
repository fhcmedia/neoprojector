package media

import (
	"archive/zip"
	"bufio"
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"

	"neoprojector/database"
	"neoprojector/services/transcode"

	"github.com/adrg/xdg"
	"github.com/charmbracelet/log"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/image/draw"
)

// Upscaling small pictures (a 612×612 photo off the web looks soft on a
// 1920×1080 projector) with Real-ESRGAN (BSD-3, xinntao), the ncnn build:
// one program plus its models, run on the graphics chip through Vulkan
// (Intel, AMD and NVIDIA drivers all have it). Fetched once, only when the
// operator asks to upscale. The x4plus model makes the picture 4× as wide
// and tall and redraws detail instead of just stretching it.

type upscaler struct{ url, sha256, exe string }

var upscalers = map[string]upscaler{
	"windows": {"https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip",
		"abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d", "realesrgan-ncnn-vulkan.exe"},
	"darwin": {"https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-macos.zip",
		"e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a", "realesrgan-ncnn-vulkan"},
}

const upscaleDir = "realesrgan-20220424"

// one upscale at a time: it keeps the graphics chip busy
var upscaleMu sync.Mutex

// UpscaleProgress is sent as "media:upscale-progress" (pct -1: no figure).
type UpscaleProgress struct {
	ID    int64  `json:"id"`
	Stage string `json:"stage"` // downloading, upscaling, saving
	Pct   int    `json:"pct"`
}

func emitUpscale(id int64, stage string, pct int) {
	if app := application.Get(); app != nil {
		app.Event.Emit("media:upscale-progress", UpscaleProgress{ID: id, Stage: stage, Pct: pct})
	}
}

// UpscaleImage makes a 4× sharper copy of a picture and adds it to the
// media library as "<title> (upscaled)", returning the new row (the
// original stays). The first time it downloads the upscaler (~45 MB).
func (s *Service) UpscaleImage(ctx context.Context, id int64) (database.Medium, error) {
	m, err := s.q.MediaByID(ctx, id)
	if err != nil {
		return database.Medium{}, err
	}
	if strings.EqualFold(filepath.Ext(m.Path), ".gif") {
		return database.Medium{}, errors.New("a GIF would lose its animation: only still pictures can be upscaled")
	}
	if m.Type != "image" {
		return database.Medium{}, errors.New("only pictures can be upscaled")
	}
	if !upscaleMu.TryLock() {
		return database.Medium{}, errors.New("another picture is being upscaled: try again when it's done")
	}
	defer upscaleMu.Unlock()

	exe, err := ensureUpscaler(ctx, func(pct int) { emitUpscale(id, "downloading", pct) })
	if err != nil {
		return database.Medium{}, err
	}
	work, err := os.MkdirTemp(filepath.Dir(filepath.Dir(exe)), "upscale-*")
	if err != nil {
		return database.Medium{}, err
	}
	defer os.RemoveAll(work)
	out := filepath.Join(work, safeName(m.Title)+".png")
	emitUpscale(id, "upscaling", 0)
	if err := runUpscaler(ctx, exe, m.Path, out, func(pct int) { emitUpscale(id, "upscaling", pct) }); err != nil {
		return database.Medium{}, err
	}
	emitUpscale(id, "saving", -1)
	if out, err = shrinkUpscaled(out); err != nil {
		return database.Medium{}, err
	}
	mediaDir := filepath.Dir(m.Path)
	row, err := s.importOne(ctx, mediaDir, out)
	if err != nil {
		return database.Medium{}, err
	}
	if row, err = s.q.UpdateMedia(ctx, database.UpdateMediaParams{ID: row.ID, Title: m.Title + " (upscaled)"}); err != nil {
		return database.Medium{}, err
	}
	s.opt.poke()
	log.Info("media: upscaled a picture", "id", id, "new", row.ID)
	row.Path = ""
	return row, nil
}

func ensureUpscaler(ctx context.Context, progress func(int)) (string, error) {
	u, ok := upscalers[runtime.GOOS]
	if !ok {
		return "", errors.New("upscaling isn't available on this computer")
	}
	p, err := xdg.DataFile("neoprojector/tools/.touch")
	if err != nil {
		return "", err
	}
	tools := filepath.Dir(p)
	dir := filepath.Join(tools, upscaleDir)
	exe := filepath.Join(dir, u.exe)
	if st, err := os.Stat(exe); err == nil && !st.IsDir() {
		return exe, nil
	}
	if err := os.MkdirAll(tools, 0o755); err != nil {
		return "", err
	}
	progress(0)
	zipPath, err := transcode.DownloadVerified(ctx, u.url, u.sha256, tools, progress)
	if zipPath != "" {
		defer os.Remove(zipPath)
	}
	if err != nil {
		return "", fmt.Errorf("downloading the upscaler: %w", err)
	}
	tmp := dir + ".unzip"
	os.RemoveAll(tmp)
	if err := unzipFlat(zipPath, tmp); err != nil {
		os.RemoveAll(tmp)
		return "", fmt.Errorf("unpacking the upscaler: %w", err)
	}
	os.RemoveAll(dir)
	if err := os.Rename(tmp, dir); err != nil {
		return "", err
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(exe, 0o755)
	}
	return exe, nil
}

// unzipFlat unpacks the program, its DLLs and models/ (not the demo files).
func unzipFlat(src, dest string) error {
	r, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer r.Close()
	for _, f := range r.File {
		name := filepath.ToSlash(f.Name)
		if f.FileInfo().IsDir() || strings.HasSuffix(name, ".jpg") || strings.HasSuffix(name, ".mp4") || strings.HasSuffix(name, ".md") {
			continue
		}
		p := filepath.Join(dest, filepath.FromSlash(name))
		if !strings.HasPrefix(p, filepath.Clean(dest)+string(os.PathSeparator)) {
			return fmt.Errorf("unsafe path in archive: %s", f.Name)
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.Create(p)
		if err == nil {
			_, err = io.Copy(w, rc)
			w.Close()
		}
		rc.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// maxUpscaled: 4× can be far more than any projector shows; larger results
// are brought down to this on the long side, so slides stay quick to load.
const maxUpscaled = 2560

// shrinkUpscaled caps the upscaled PNG's size and, when nothing in it is
// see-through, saves it as a JPEG (a tenth of the size). Returns the file to use.
func shrinkUpscaled(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	src, err := png.Decode(f)
	f.Close()
	if err != nil {
		return "", fmt.Errorf("reading the upscaled picture: %w", err)
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	if long := max(w, h); long > maxUpscaled {
		w, h = max(1, w*maxUpscaled/long), max(1, h*maxUpscaled/long)
	}
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	opaque := dst.Opaque()
	out := strings.TrimSuffix(p, filepath.Ext(p)) + "-final.png"
	if opaque {
		out = strings.TrimSuffix(out, ".png") + ".jpg"
	}
	o, err := os.Create(out)
	if err != nil {
		return "", err
	}
	if opaque {
		err = jpeg.Encode(o, dst, &jpeg.Options{Quality: 93})
	} else {
		err = png.Encode(o, dst)
	}
	if cerr := o.Close(); err == nil {
		err = cerr
	}
	return out, err
}

var pctLine = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+)?)%`)

func runUpscaler(ctx context.Context, exe, in, out string, progress func(int)) error {
	cmd := exec.CommandContext(ctx, exe, "-i", in, "-o", out, "-n", "realesrgan-x4plus", "-m", filepath.Join(filepath.Dir(exe), "models"))
	cmd.Dir = filepath.Dir(exe)
	transcode.HideWindow(cmd)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("starting the upscaler: %w", err)
	}
	var tail []string
	sc := bufio.NewScanner(stderr)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if m := pctLine.FindStringSubmatch(line); m != nil {
			f, _ := strconv.ParseFloat(m[1], 64)
			progress(int(f))
			continue
		}
		if tail = append(tail, line); len(tail) > 5 {
			tail = tail[1:]
		}
	}
	err = cmd.Wait()
	if st, statErr := os.Stat(out); err == nil && statErr == nil && st.Size() > 0 {
		return nil
	}
	msg := strings.Join(tail, " · ")
	log.Warn("media: upscaler failed", "err", err, "output", msg)
	if strings.Contains(strings.ToLower(msg), "vulkan") || strings.Contains(msg, "gpu") || msg == "" {
		return errors.New("this computer's graphics chip can't run the upscaler (it needs Vulkan; updating the graphics driver can help)")
	}
	return fmt.Errorf("the upscaler failed: %s", msg)
}
