package bible

import (
	"context"
	"database/sql"
	"hash/fnv"
	"math"
	"sort"
	"strings"
	"unicode"
)

// Quote finding for the Live sermon: when the preacher reads or quotes a verse
// without saying where it is, match the words heard against the Bible text.
// Words are cut to their first five letters, so endings speech recognition
// gets wrong ("возлюбил"/"возлюбили") still match. Every verse of a
// translation is indexed by its pairs of neighbouring words; rare pairs weigh
// more than common ones ("и сказал" says nothing, "единородного сына" a lot).
// A verse's score is the weight of its pairs heard, so a verse read halfway
// already shows up, and the few best are returned to choose from.

// QuoteMatch is a verse the words heard come from.
type QuoteMatch struct {
	Book    string  `json:"book"`
	Chapter int64   `json:"chapter"`
	Verse   int64   `json:"verse"`
	Text    string  `json:"text"`
	Score   float64 `json:"score"` // share of the verse's word runs heard, 0-1
	// The same verse in Synodal and in King James numbering (they differ in
	// the Psalms and a few other chapters), so a verse read in Russian and
	// its English translation read after it are known to be one verse.
	// 0 when that Bible has no counterpart (a Psalm title).
	RstChapter int64 `json:"rstChapter"`
	RstVerse   int64 `json:"rstVerse"`
	KjvChapter int64 `json:"kjvChapter"`
	KjvVerse   int64 `json:"kjvVerse"`
}

type quoteVerse struct {
	book           string
	chapter, verse int64
	text           string
	other          [2]int64 // chapter, verse in the other Bible's numbering
	weight         float64  // sum of the weights of its distinct pairs
}

type quoteIndex struct {
	verses []quoteVerse
	pairs  map[uint64][]int32
}

const (
	stemLen    = 5   // letters kept of each word
	commonPair = 400 // a pair in more verses than this says nothing
	rarePair   = 40  // a match needs at least one pair rarer than this
	maxMatches = 5
	minPairs   = 3  // pairs of words a verse must share with what was heard
	minWeight  = 14 // and their weight: "о том как" alone is not a quote
)

func quoteWords(s string) []string {
	s = strings.ReplaceAll(strings.ToLower(s), "ё", "е")
	words := strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	for i, w := range words {
		if r := []rune(w); len(r) > stemLen {
			words[i] = string(r[:stemLen])
		}
	}
	return words
}

func pairHashes(words []string) []uint64 {
	seen := map[uint64]bool{}
	var out []uint64
	for i := 0; i+2 <= len(words); i++ {
		h := fnv.New64a()
		h.Write([]byte(words[i] + " " + words[i+1]))
		k := h.Sum64()
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out
}

// weight of a pair found in df verses out of n: rare pairs count more
func pairWeight(df, n int) float64 {
	if df == 0 || df > commonPair {
		return 0
	}
	return math.Log(float64(n) / float64(df))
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
	ix := &quoteIndex{pairs: map[uint64][]int32{}}
	var verseHashes [][]uint64
	for rows.Next() {
		var v quoteVerse
		if err := rows.Scan(&v.book, &v.chapter, &v.verse, &v.text); err != nil {
			return nil, err
		}
		hs := pairHashes(quoteWords(v.text))
		id := int32(len(ix.verses))
		ix.verses = append(ix.verses, v)
		verseHashes = append(verseHashes, hs)
		for _, h := range hs {
			ix.pairs[h] = append(ix.pairs[h], id)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s.mapOther(ctx, translation, ix)
	n := len(ix.verses)
	for id, hs := range verseHashes {
		for _, h := range hs {
			ix.verses[id].weight += pairWeight(len(ix.pairs[h]), n)
		}
	}
	s.quotes[translation] = ix
	return ix, nil
}

// FindQuote returns the verses (at most 5, best first) that the words heard
// quote, in the given translation ("RST" for Russian, "KJV" for English).
// Score is 0-1: how much of the verse was heard, raised when what was heard
// is long and distinctive. Empty text just builds the index (warm-up).
func (s *Service) FindQuote(ctx context.Context, text string, translation string) ([]QuoteMatch, error) {
	ix, err := s.quoteIndex(ctx, translation)
	if err != nil {
		return nil, err
	}
	n := len(ix.verses)
	got := map[int32]float64{}
	rare := map[int32]bool{}
	pairs := map[int32]int{}
	for _, h := range pairHashes(quoteWords(text)) {
		ids := ix.pairs[h]
		w := pairWeight(len(ids), n)
		if w == 0 {
			continue
		}
		for _, id := range ids {
			got[id] += w
			pairs[id]++
			if len(ids) <= rarePair {
				rare[id] = true
			}
		}
	}
	var out []QuoteMatch
	for id, m := range got {
		if pairs[id] < minPairs || m < minWeight || !rare[id] {
			continue
		}
		v := ix.verses[id]
		cover := m / math.Max(v.weight, 1)
		// a long distinctive stretch heard is telling even if the verse goes on
		heard := math.Min(1, m/40)
		score := math.Min(1, 0.65*cover+0.35*heard)
		if score < 0.12 {
			continue
		}
		m := QuoteMatch{Book: v.book, Chapter: v.chapter, Verse: v.verse, Text: v.text, Score: score}
		if translation == "RST" {
			m.RstChapter, m.RstVerse, m.KjvChapter, m.KjvVerse = v.chapter, v.verse, v.other[0], v.other[1]
		} else {
			m.KjvChapter, m.KjvVerse, m.RstChapter, m.RstVerse = v.chapter, v.verse, v.other[0], v.other[1]
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	if len(out) > maxMatches {
		out = out[:maxMatches]
	}
	return out, nil
}

// mapOther fills each verse's number in the other Bible (RST <-> KJV) from
// bible_translation_map. Chapters not in the map are numbered the same.
func (s *Service) mapOther(ctx context.Context, translation string, ix *quoteIndex) {
	other := map[string]string{"RST": "KJV", "KJV": "RST"}[translation]
	type key struct {
		book      string
		ch, verse int64
	}
	mapped := map[key][2]int64{}
	inMap := map[key]bool{} // chapters the map covers (verse 0)
	if other != "" {
		rows, err := s.db.QueryContext(ctx, `SELECT book, from_chapter, from_verse, to_chapter, to_verse
			FROM bible_translation_map WHERE from_translation = ? AND to_translation = ?`, translation, other)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var k key
				var to [2]int64
				var toCh, toV sql.NullInt64
				if rows.Scan(&k.book, &k.ch, &k.verse, &toCh, &toV) != nil {
					continue
				}
				if toCh.Valid && toV.Valid {
					to = [2]int64{toCh.Int64, toV.Int64}
				}
				mapped[k] = to
				inMap[key{k.book, k.ch, 0}] = true
			}
		}
	}
	for i := range ix.verses {
		v := &ix.verses[i]
		k := key{v.book, v.chapter, v.verse}
		if to, ok := mapped[k]; ok {
			v.other = to
		} else if !inMap[key{v.book, v.chapter, 0}] {
			v.other = [2]int64{v.chapter, v.verse}
		}
	}
}
