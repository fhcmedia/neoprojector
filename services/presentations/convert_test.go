package presentations

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestIsDeckFile(t *testing.T) {
	for p, want := range map[string]bool{
		"a.PPTX": true, "b.ppt": true, "c.pdf": true, "d.odp": true, "e.key": true,
		"f.png": false, "g.mp4": false, "h": false,
	} {
		if IsDeckFile(p) != want {
			t.Errorf("IsDeckFile(%q) = %v", p, !want)
		}
	}
}

// Without PowerPoint the COM path must fail fast (the caller then falls
// back to LibreOffice), never hang.
func TestPowerPointMissingFailsFast(t *testing.T) {
	if runtime.GOOS != "windows" || os.Getenv("NEOPROJECTOR_HAS_POWERPOINT") != "" {
		t.Skip("windows without PowerPoint only")
	}
	start := time.Now()
	err := powerPointToPDF(context.Background(), filepath.Join(t.TempDir(), "x.pptx"), filepath.Join(t.TempDir(), "x.pdf"))
	if err == nil {
		t.Fatal("expected an error without PowerPoint")
	}
	if d := time.Since(start); d > 20*time.Second {
		t.Fatalf("took %v", d)
	}
	t.Logf("err=%v in %v", err, time.Since(start))
}

func TestImageExt(t *testing.T) {
	cases := map[string]string{
		"RIFF\x00\x00\x00\x00WEBPVP8 ": ".webp",
		"\x89PNG\r\n\x1a\nxxxx":        ".png",
		"\xFF\xD8\xFF\xE0":             ".jpg",
	}
	for b, want := range cases {
		if got, err := imageExt([]byte(b)); err != nil || got != want {
			t.Errorf("imageExt(%q) = %q, %v; want %q", b, got, err, want)
		}
	}
	if _, err := imageExt([]byte("<svg onload=x>")); err == nil {
		t.Error("non-image bytes must be refused")
	}
}

func TestLibreOfficeProfileURL(t *testing.T) {
	got := loProfileURL("/Users/John Smith/tools")
	if got != "file:///Users/John%20Smith/tools/libreoffice-profile" {
		t.Fatalf("got %q", got)
	}
}

// Every pinned download names the same version in its folder and file,
// in the form that folder uses (the archive's four-part versions).
func TestLibreOfficeDownloadsWellFormed(t *testing.T) {
	if len(loDownloads) < 2 {
		t.Fatal("want a stable and an archive download")
	}
	for _, d := range loDownloads {
		if len(d.sha256) != 64 {
			t.Errorf("%s: sha256 %q", d.url, d.sha256)
		}
		dir := filepath.Base(filepath.Dir(filepath.Dir(filepath.Dir(d.url))))
		if want := "LibreOffice_" + dir + "_Win_x86-64.msi"; filepath.Base(d.url) != want {
			t.Errorf("%s: file %s, folder %s", d.url, filepath.Base(d.url), dir)
		}
	}
}
