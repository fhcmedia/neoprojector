package verseai

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/coder/websocket"
)

// markSherpa: GigaAM failed to start on this computer, so Whisper is used.
// Named for the MT build: a failure of the old MD build (missing VC++
// runtime, fixed since) doesn't keep GigaAM off.
const markSherpa = "speech-sherpa-mt-failed"

// sherpaThreads: GigaAM needs few; the rest stay with projection
const sherpaThreads = 4

func isSherpa(m Model) bool { return strings.HasPrefix(m.ID, "gigaam") }

// startSherpa runs sherpa-onnx's websocket server with a GigaAM model. It loads
// the model once (~1.5 s); each phrase is then one message on a kept connection.
func (s *Service) startSherpa(model Model) (ListenInfo, error) {
	exe, err := engineExe("engine-sherpa", "sherpa-onnx-offline-websocket-server")
	if err != nil {
		return ListenInfo{}, err
	}
	dir, err := target(model)
	if err != nil {
		return ListenInfo{}, err
	}
	s.lmu.Lock()
	defer s.lmu.Unlock()
	if l := s.listen; l != nil {
		select {
		case <-l.done:
		default:
			if l.model.ID == model.ID && l.ws != nil {
				return sherpaInfo(model), nil
			}
			if l.cmd != nil {
				l.cmd.Process.Kill()
				<-l.done
			}
		}
		s.listen = nil
	}
	port, err := freePort()
	if err != nil {
		return ListenInfo{}, err
	}
	f := func(n string) string { return filepath.Join(dir, n) }
	cmd := exec.Command(exe, fmt.Sprintf("--port=%d", port), "--num-io-threads=1", "--num-work-threads=1", "--max-batch-size=1",
		"--max-utterance-length=30", "--encoder="+f("encoder.int8.onnx"), "--decoder="+f("decoder.onnx"), "--joiner="+f("joiner.onnx"),
		"--tokens="+f("tokens.txt"), "--model-type=nemo_transducer", fmt.Sprintf("--num-threads=%d", sherpaThreads))
	cmd.Dir = filepath.Dir(exe)
	logs := &tailBuffer{max: 8 << 10}
	cmd.Stdout, cmd.Stderr = logs, logs
	background(cmd)
	if err := cmd.Start(); err != nil {
		return ListenInfo{}, fmt.Errorf("couldn't start speech recognition: %w", err)
	}
	l := &listener{cmd: cmd, model: model, done: make(chan struct{}), logs: logs}
	go func() { cmd.Wait(); close(l.done) }()
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	// the server opens its port once the model is loaded
	deadline := time.Now().Add(30 * time.Second)
	for {
		select {
		case <-l.done:
			return ListenInfo{}, fmt.Errorf("%w while loading (exit code %d): %s", errCrashed, cmd.ProcessState.ExitCode(), l.logs.lastN(4))
		default:
		}
		if c, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
			c.Close()
			break
		}
		if time.Now().After(deadline) {
			cmd.Process.Kill()
			<-l.done
			return ListenInfo{}, fmt.Errorf("%w: took too long to start", errCrashed)
		}
		time.Sleep(150 * time.Millisecond)
	}
	if err := l.dialSherpa(addr); err != nil {
		cmd.Process.Kill()
		<-l.done
		return ListenInfo{}, fmt.Errorf("%w: %v", errCrashed, err)
	}
	s.listen = l
	return sherpaInfo(model), nil
}

func sherpaInfo(m Model) ListenInfo {
	return ListenInfo{Running: true, Model: m.Name, ModelID: m.ID, Threads: sherpaThreads, Mode: "server"}
}

func (l *listener) dialSherpa(addr string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws://"+addr, nil)
	if err != nil {
		return err
	}
	c.SetReadLimit(1 << 20)
	l.ws, l.wsAddr = c, addr
	return nil
}

// transcribeSherpa sends one phrase and waits for its text. One at a time: the
// server answers in the order it decodes, and a phrase takes ~0.1 s anyway.
func (l *listener) transcribeSherpa(pcm []byte) (string, error) {
	l.wsMu.Lock()
	defer l.wsMu.Unlock()
	if len(pcm) < 3200 { // under 0.1 s
		return "", nil
	}
	msg := sherpaMessage(pcm)
	text, err := l.sherpaOnce(msg)
	if err != nil { // a dropped connection: reconnect once
		if l.ws != nil {
			l.ws.CloseNow()
		}
		l.ws = nil
		if derr := l.dialSherpa(l.wsAddr); derr != nil {
			return "", fmt.Errorf("speech recognition stopped: %v", err)
		}
		text, err = l.sherpaOnce(msg)
	}
	return cleanText(text), err
}

func (l *listener) sherpaOnce(msg []byte) (string, error) {
	if l.ws == nil {
		return "", errors.New("not connected")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := l.ws.Write(ctx, websocket.MessageBinary, msg); err != nil {
		return "", err
	}
	_, data, err := l.ws.Read(ctx)
	if err != nil {
		return "", err
	}
	var r struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return "", fmt.Errorf("unexpected answer: %.80s", data)
	}
	return r.Text, nil
}

// sherpaMessage: int32 sample rate, int32 byte count, then float32 samples, all little-endian.
func sherpaMessage(pcm []byte) []byte {
	n := len(pcm) / 2
	out := make([]byte, 8+n*4)
	binary.LittleEndian.PutUint32(out, 16000)
	binary.LittleEndian.PutUint32(out[4:], uint32(n*4))
	for i := 0; i < n; i++ {
		v := float32(int16(binary.LittleEndian.Uint16(pcm[2*i:]))) / 32768
		binary.LittleEndian.PutUint32(out[8+4*i:], math.Float32bits(v))
	}
	return out
}
