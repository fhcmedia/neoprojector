package verseai

import "testing"

func TestCliLang(t *testing.T) {
	log := "whisper_model_load: n_langs = 99\nwhisper_full_with_state: auto-detected language: ru (p = 0.993976)\n"
	if c, p := cliLang(log); c != "ru" || p < 0.99 {
		t.Fatalf("got %q %v", c, p)
	}
	if c, _ := cliLang("no language here"); c != "" {
		t.Fatalf("got %q", c)
	}
}

func TestBestLang(t *testing.T) {
	if c, p := bestLang(map[string]float64{"en": 0.003, "ru": 0.99}, "russian"); c != "ru" || p != 0.99 {
		t.Fatalf("got %q %v", c, p)
	}
	// older whisper-server: only the full name
	if c, p := bestLang(nil, "Spanish"); c != "es" || p != 0 {
		t.Fatalf("got %q %v", c, p)
	}
}
