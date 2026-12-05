package devlink

import (
	"os"
	"testing"
	"time"

	"neoprojector/services/verseai"
)

// DEVLINK_PIN=123456 go test ./services/devlink -run Live -v  (then send commands with dl.mjs)
func TestLiveConnect(t *testing.T) {
	pin := os.Getenv("DEVLINK_PIN")
	if pin == "" {
		t.Skip("set DEVLINK_PIN")
	}
	s := New(verseai.New())
	if err := s.Connect(pin); err != nil {
		t.Fatal(err)
	}
	s.Log("hello from the test")
	time.Sleep(12 * time.Second)
	if !s.Status().Connected {
		t.Fatal("dropped")
	}
	s.Disconnect()
}
