package media

import "testing"

func TestSafeName(t *testing.T) {
	for in, want := range map[string]string{
		"sunrise.jpg":        "sunrise.jpg",
		`C:\Users\a\pic.png`: "pic.png",
		"../../etc/passwd":   "passwd",
		`what?.jpg`:          "what_.jpg",
		"":                   "picture",
		"  .. ":              "picture",
	} {
		if got := safeName(in); got != want {
			t.Errorf("safeName(%q) = %q, want %q", in, got, want)
		}
	}
}
