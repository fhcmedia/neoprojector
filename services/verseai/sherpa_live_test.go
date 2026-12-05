package verseai

import (
	"os"
	"testing"
	"time"
)

// SHERPA_ADDR=127.0.0.1:6123 SHERPA_WAV=phrase.wav: a running sherpa-onnx offline websocket server
func TestSherpaLive(t *testing.T) {
	addr, wav := os.Getenv("SHERPA_ADDR"), os.Getenv("SHERPA_WAV")
	if addr == "" || wav == "" {
		t.Skip("SHERPA_ADDR and SHERPA_WAV not set")
	}
	data, err := os.ReadFile(wav)
	if err != nil {
		t.Fatal(err)
	}
	l := &listener{}
	if err := l.dialSherpa(addr); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ { // the same connection serves phrase after phrase
		start := time.Now()
		text, err := l.transcribeSherpa(data[44:])
		t.Logf("%v %q", time.Since(start), text)
		if err != nil || text == "" {
			t.Fatal(err)
		}
	}
	l.ws.CloseNow() // dropped connection: reconnects
	if text, err := l.transcribeSherpa(data[44:]); err != nil || text == "" {
		t.Fatalf("after reconnect: %q %v", text, err)
	}
}
