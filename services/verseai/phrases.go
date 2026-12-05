package verseai

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// The last few stretches sent for recognition, kept as WAV files in
// ai/samples/live-NN.wav (a ring of 30), so the developer can hear exactly what
// the speech model got when it returns nothing useful.
const keepPhrases = 30

var (
	phraseMu sync.Mutex
	phraseN  int
)

func keepPhrase(pcm []byte) {
	phraseMu.Lock()
	n := phraseN % keepPhrases
	phraseN++
	phraseMu.Unlock()
	dir := filepath.Join(aiDir(), "samples")
	os.MkdirAll(dir, 0o755)
	f, err := os.Create(filepath.Join(dir, fmt.Sprintf("live-%02d.wav", n)))
	if err != nil {
		return
	}
	f.Write(wavHeader(len(pcm)))
	f.Write(pcm)
	f.Close()
}

// RecentPhrase returns the WAV of a recent stretch, base64: back = 1 is the
// latest, up to 30.
func RecentPhrase(back int) (string, error) {
	phraseMu.Lock()
	total := phraseN
	phraseMu.Unlock()
	if back < 1 || back > keepPhrases || back > total {
		return "", errors.New("no such recent stretch")
	}
	n := (total - back) % keepPhrases
	b, err := os.ReadFile(filepath.Join(aiDir(), "samples", fmt.Sprintf("live-%02d.wav", n)))
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(b), nil
}
