package bible

import (
	"context"
	"hash/fnv"
	"sort"
	"strings"
	"unicode"
)

// Quote finding for the Live sermon: when the preacher reads or quotes a verse
// without saying where it is, match the words heard against the Bible text.
// Every verse of a translation is indexed by its runs of three words; a line
// that shares two or more such runs with a verse is a quote of it. Runs found
// in many verses ("и сказал им") say nothing and are skipped.

// QuoteMatch is a verse the words heard come from.
type QuoteMatch struct {
	Book    string  `json:"book"`
	Chapter int64   `json:"chapter"`
	Verse   int64   `json:"verse"`
	Text    string  `json:"text"`
	Score   float64 `json:"score"` // share of the verse's word runs heard, 0-1
}

type quoteVerse struct {
	book           string
	chapter, verse int64
	text           string
	runs           int
}

type quoteIndex struct {
	verses []quoteVerse
	runs   map[uint64][]int32
}

const (
	commonRun = 25 // a run in more verses than this is skipped
	minHits   = 2  // runs a line must share with a verse
)

func quoteWords(s string) []string {
	s = strings.ReplaceAll(strings.ToLower(s), "ё", "е")
	return strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

func runHashes(words []string) []uint64 {
	var out []uint64
	for i := 0; i+3 <= len(words); i++ {
		h := fnv.New64a()
		h.Write([]byte(words[i] + " " + words[i+1] + " " + words[i+2]))
		out = append(out, h.Sum64())
	}
	return out
}

func (s *Service) quoteIndex(ctx context.Context, translation string) (*quoteIndex, error) {
	s.qmu.Lock()
	defer s.qmu.Unlock()
	if ix := s.quotes[translation]; ix != nil {
		return ix, nil
	}
	rows, err := s.db.QueryContext(ctx, "SELECT book, chapter, verse, text FROM bible_verse WHERE translation = ? ORDER BY rowid", translation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ix := &quoteIndex{runs: map[uint64][]int32{}}
	for rows.Next() {
		var v quoteVerse
		if err := rows.Scan(&v.book, &v.chapter, &v.verse, &v.text); err != nil {
			return nil, err
		}
		hs := runHashes(quoteWords(v.text))
		v.runs = len(hs)
		id := int32(len(ix.verses))
		ix.verses = append(ix.verses, v)
		seen := map[uint64]bool{}
		for _, h := range hs {
			if !seen[h] {
				seen[h] = true
				ix.runs[h] = append(ix.runs[h], id)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s.quotes[translation] = ix
	return ix, nil
}

// FindQuote returns the verses (at most 3, best first) that the words heard
// quote, in the given translation ("RST" for Russian, "KJV" for English).
func (s *Service) FindQuote(ctx context.Context, text string, translation string) ([]QuoteMatch, error) {
	ix, err := s.quoteIndex(ctx, translation)
	if err != nil {
		return nil, err
	}
	hits := map[int32]int{}
	seen := map[uint64]bool{}
	for _, h := range runHashes(quoteWords(text)) {
		ids := ix.runs[h]
		if seen[h] || len(ids) == 0 || len(ids) > commonRun {
			continue
		}
		seen[h] = true
		for _, id := range ids {
			hits[id]++
		}
	}
	var out []QuoteMatch
	for id, n := range hits {
		if n < minHits {
			continue
		}
		v := ix.verses[id]
		out = append(out, QuoteMatch{Book: v.book, Chapter: v.chapter, Verse: v.verse, Text: v.text, Score: float64(n) / float64(max(1, v.runs))})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	if len(out) > 3 {
		out = out[:3]
	}
	return out, nil
}
