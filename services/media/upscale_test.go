package media

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestShrinkUpscaled(t *testing.T) {
	write := func(name string, w, h int, c color.NRGBA) string {
		img := image.NewNRGBA(image.Rect(0, 0, w, h))
		for i := 0; i < len(img.Pix); i += 4 {
			img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = c.R, c.G, c.B, c.A
		}
		p := filepath.Join(t.TempDir(), name)
		f, err := os.Create(p)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, img); err != nil {
			t.Fatal(err)
		}
		return p
	}
	for _, c := range []struct {
		w, h, wantW, wantH int
		alpha              uint8
		ext                string
	}{
		{4000, 2000, 2560, 1280, 255, ".jpg"},
		{400, 300, 400, 300, 100, ".png"},
	} {
		out, err := shrinkUpscaled(write("a.png", c.w, c.h, color.NRGBA{200, 10, 10, c.alpha}))
		if err != nil {
			t.Fatal(err)
		}
		f, err := os.Open(out)
		if err != nil {
			t.Fatal(err)
		}
		cfg, _, err := image.DecodeConfig(f)
		f.Close()
		if err != nil || cfg.Width != c.wantW || cfg.Height != c.wantH || filepath.Ext(out) != c.ext {
			t.Errorf("%dx%d: got %dx%d %s (%v)", c.w, c.h, cfg.Width, cfg.Height, out, err)
		}
	}
}
