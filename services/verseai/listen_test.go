package verseai

import (
	"encoding/base64"
	"encoding/binary"
	"math"
	"os"
	"strings"
	"testing"
)

func TestListenThreads(t *testing.T) {
	for cores, want := range map[int]int{32: 12, 24: 12, 12: 6, 4: 2, 2: 2} {
		if got := listenThreads(cores); got != want {
			t.Errorf("listenThreads(%d) = %d, want %d", cores, got, want)
		}
	}
}

func TestWavHeader(t *testing.T) {
	h := wavHeader(32000)
	if len(h) != 44 || string(h[:4]) != "RIFF" || string(h[36:40]) != "data" || binary.LittleEndian.Uint32(h[24:]) != 16000 || binary.LittleEndian.Uint32(h[40:]) != 32000 {
		t.Fatalf("bad header % x", h)
	}
}

// WHISPER_SERVER=path/to/whisper-server WHISPER_MODEL=path/to/ggml-small.bin WHISPER_WAV=16k-mono.wav go test -run Live
func TestLiveTranscribe(t *testing.T) {
	exe, model, wav := os.Getenv("WHISPER_SERVER"), os.Getenv("WHISPER_MODEL"), os.Getenv("WHISPER_WAV")
	if exe == "" {
		t.Skip("set WHISPER_SERVER, WHISPER_MODEL and WHISPER_WAV to run")
	}
	s := New()
	s.hw = &Hardware{Cores: 8}
	info, err := s.startServer(exe, model, Model{ID: "whisper-small", Name: "Whisper small"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.StopListening()
	if !info.Running || info.Threads != 4 {
		t.Fatalf("info %+v", info)
	}
	b, _ := os.ReadFile(wav)
	text, err := transcribe(s.listen.url, b[44:], TranscribeOptions{Language: "ru", Prompt: "Евангелие от Иоанна 3:16"})
	if err != nil {
		t.Fatal(err)
	}
	t.Log(text)
	if !strings.Contains(text, "Иоанна") {
		t.Fatalf("got %q", text)
	}
}

// WHISPER_CLI=path/to/whisper-cli WHISPER_MODEL=… WHISPER_WAV=… go test -run CLI
func TestCLITranscribe(t *testing.T) {
	cli, model, wav := os.Getenv("WHISPER_CLI"), os.Getenv("WHISPER_MODEL"), os.Getenv("WHISPER_WAV")
	if cli == "" {
		t.Skip("set WHISPER_CLI, WHISPER_MODEL and WHISPER_WAV to run")
	}
	s := New()
	s.hw = &Hardware{Cores: 8}
	info := s.startCLI(cli, model, Model{ID: "whisper-small", Name: "Whisper small"})
	if info.Mode != "cli" {
		t.Fatal(info)
	}
	b, _ := os.ReadFile(wav)
	text, err := s.Transcribe(base64.StdEncoding.EncodeToString(b[44:]), TranscribeOptions{Language: "ru", Prompt: "Евангелие от Иоанна 3:16"})
	if err != nil {
		t.Fatal(err)
	}
	t.Log(text)
	if !strings.Contains(text, "Иоанна") {
		t.Fatalf("got %q", text)
	}
	s.StopListening()
}

func TestDedupe(t *testing.T) {
	for in, want := range map[string]string{
		"Откроем Евангелие от Иоанна. Ибо так возлюбил Бог мир. Ибо так возлюбил Бог мир. Ибо так возлюбил Бог мир.": "Откроем Евангелие от Иоанна. Ибо так возлюбил Бог мир.",
		"Аминь. Аминь! Слава Богу":         "Аминь. Аминь! Слава Богу",
		"John 3:16 says, for God so loved": "John 3:16 says, for God so loved",
		"":                                 "",
	} {
		if got := dedupe(in); got != want {
			t.Errorf("dedupe(%q) = %q", in, got)
		}
	}
}

func TestAudioCtx(t *testing.T) {
	for sec, want := range map[int]int{1: 500, 4: 500, 6: 600, 10: 800, 30: 1500} {
		if got := audioCtx(sec * 32000); got != want {
			t.Errorf("audioCtx(%ds) = %d, want %d", sec, got, want)
		}
	}
}

func TestCleanText(t *testing.T) {
	for in, want := range map[string]string{
		"Край далекий Край далекий Край далекий Край далекий Край дал":                                                                                   "Край далекий Край дал",
		"Давайте вместе скажем слава Господу. Бог дал нам прекрасное время, друзья. Бог дал нам прекрасное время, друзья. Бог дал нам прекрасное время.": "Давайте вместе скажем слава Господу. Бог дал нам прекрасное время, друзья. Бог дал нам прекрасное время.",
		"Слава Богу, слава Богу!":                        "Слава Богу, слава Богу!",
		"Аминь, аминь.":                                  "Аминь, аминь.",
		"Господи, Господи, Господи, Господи":             "Господи,",
		"Откроем Евангелие от Иоанна, 3 глава, 16 стих.": "Откроем Евангелие от Иоанна, 3 глава, 16 стих.",
	} {
		if got := cleanText(in); got != want {
			t.Errorf("cleanText(%q)\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestSherpaMessage(t *testing.T) {
	pcm := []byte{0x00, 0x40, 0x00, 0xc0} // 16384, -16384
	m := sherpaMessage(pcm)
	if len(m) != 16 || binary.LittleEndian.Uint32(m) != 16000 || binary.LittleEndian.Uint32(m[4:]) != 8 {
		t.Fatalf("header %v", m[:8])
	}
	if a, b := math.Float32frombits(binary.LittleEndian.Uint32(m[8:])), math.Float32frombits(binary.LittleEndian.Uint32(m[12:])); a != 0.5 || b != -0.5 {
		t.Fatalf("samples %v %v", a, b)
	}
}

func TestCollapseLongLoop(t *testing.T) {
	loop := "the reality is for many people who live in this world, are the most important thing to do with the fact that "
	in := "but in reality, for many people who live in this world, are the most important thing to do with the fact that " + strings.Repeat(loop, 8) + "the reality is for many people"
	got := collapseRepeats(in)
	if strings.Count(got, "the most important thing") > 2 {
		t.Fatalf("loop left in: %q", got)
	}
}
