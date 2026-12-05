package devlink

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"neoprojector/services/verseai"
)

// DEVLINK_PIN=123456 go test ./services/devlink -run Live -v
// Pairs, "closes the app", reopens it and checks it reconnects by itself, then disconnects.
func TestLiveConnect(t *testing.T) {
	pin := os.Getenv("DEVLINK_PIN")
	if pin == "" {
		t.Skip("set DEVLINK_PIN")
	}
	s := New(verseai.New())
	if err := s.Connect(pin); err != nil {
		t.Fatal(err)
	}
	if savedToken() == "" {
		t.Fatal("pairing not saved")
	}
	s.ServiceShutdown() // app closed
	time.Sleep(time.Second)

	s2 := New(verseai.New()) // app opened again
	s2.ServiceStartup(context.Background(), application.ServiceOptions{})
	if !s2.Status().Connected {
		t.Fatal("did not reconnect on startup")
	}
	if wait := os.Getenv("DEVLINK_WAIT"); wait != "" { // time to run commands from dl.mjs
		d, _ := time.ParseDuration(wait)
		time.Sleep(d)
	}
	s2.Disconnect()
	if savedToken() != "" {
		t.Fatal("Disconnect kept the pairing")
	}
}
