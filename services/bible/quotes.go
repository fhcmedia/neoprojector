package bible

import (
	"context"
	"database/sql"
	"hash/fnv"
	"math"
	"sort"
	"strconv"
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
	wordDF map[string]int // verses each word (stem) is in
	// verses of each chapter, keyed book + "\x00" + chapter
	chapters map[string][]int32
}

func chapterKey(book string, chapter int64) string {
	return book + "\x00" + strconv.FormatInt(chapter, 10)
}

const (
	stemLen     = 5   // letters kept of each word
	commonPair  = 400 // a pair in more verses than this says nothing
	rarePair    = 40  // a match needs at least one pair rarer than this
	maxMatches  = 5
	verifyTop   = 25 // candidates given the word-by-word check
	heardWindow = 90 // words heard that the check looks at
	// weight of the chapter's words a phrase must share with a verse: about
	// two words that aren't common ones
	minInChapter = 5.0
	minPairs     = 3  // pairs of words a verse must share with what was heard
	minWeight    = 14 // and their weight: "о том как" alone is not a quote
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
	ix := &quoteIndex{pairs: map[uint64][]int32{}, wordDF: map[string]int{}, chapters: map[string][]int32{}}
	var verseHashes [][]uint64
	for rows.Next() {
		var v quoteVerse
		if err := rows.Scan(&v.book, &v.chapter, &v.verse, &v.text); err != nil {
			return nil, err
		}
		ws := quoteWords(v.text)
		seenW := map[string]bool{}
		for _, w := range ws {
			if !seenW[w] {
				seenW[w] = true
				ix.wordDF[w]++
			}
		}
		hs := pairHashes(ws)
		id := int32(len(ix.verses))
		ix.verses = append(ix.verses, v)
		ck := chapterKey(v.book, v.chapter)
		ix.chapters[ck] = append(ix.chapters[ck], id)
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
	type cand struct {
		id    int32
		score float64
	}
	var cands []cand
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
		cands = append(cands, cand{id, score})
	}
	// second check, on the best few only: the verse's words heard in its order,
	// rare words counting most, a word misheard by a letter still counting
	sort.Slice(cands, func(i, j int) bool { return cands[i].score > cands[j].score })
	if len(cands) > verifyTop {
		cands = cands[:verifyTop]
	}
	said := quoteWords(text)
	if len(said) > heardWindow {
		said = said[len(said)-heardWindow:]
	}
	var out []QuoteMatch
	for _, c := range cands {
		v := ix.verses[c.id]
		in := ix.inOrder(said, quoteWords(v.text))
		if in < 0.4 {
			continue // the shared words are common ones, or not in the verse's order
		}
		score := math.Min(1, 0.5*c.score+0.5*in)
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

// inOrder is how much of a verse was heard in its own order, 0-1: the
// rare-word weight of the longest run of the verse's words found in order in
// what was said (gaps allowed), over the verse's weight, raised when what
// was heard is long and distinctive on its own. A word one letter off
// ("возлюбил"/"возлюбели") still counts.
func (ix *quoteIndex) inOrder(said, verse []string) float64 {
	got, total := ix.heardOf(said, verse)
	if total == 0 {
		return 0
	}
	return math.Min(1, 0.7*got/total+0.3*math.Min(1, got/35))
}

// idf is how rare a word is: common words ("the", "и") weigh almost nothing
func (ix *quoteIndex) idf(w string) float64 {
	df := ix.wordDF[w]
	if df == 0 {
		df = 1
	}
	return math.Max(0.1, math.Log(float64(len(ix.verses))/float64(df)))
}

// heardOf is the rare-word weight of the longest run of the verse's words
// found in order in what was said (gaps allowed), and the verse's whole weight.
func (ix *quoteIndex) heardOf(said, verse []string) (got, total float64) {
	vw := make([]float64, len(verse))
	for i, w := range verse {
		vw[i] = ix.idf(w)
		total += vw[i]
	}
	if total == 0 || len(said) == 0 {
		return 0, total
	}
	prev := make([]float64, len(verse)+1)
	cur := make([]float64, len(verse)+1)
	for _, s := range said {
		for j, w := range verse {
			best := math.Max(prev[j+1], cur[j])
			if sameWord(s, w) {
				best = math.Max(best, prev[j]+vw[j])
			}
			cur[j+1] = best
		}
		prev, cur = cur, prev
	}
	return prev[len(verse)], total
}

// FindInChapter is the verse finder's second check, for when the preacher
// named a chapter ("Isaiah chapter 53") and then reads from it without the
// verse number: the words of one phrase are matched against that chapter's
// verses only, so a few words are enough ("Who has believed our message?" is
// Isaiah 53:1). chapterIn is the Bible whose numbering the chapter was said
// in (it differs from translation's in the Psalms). Best first, at most 3.
func (s *Service) FindInChapter(ctx context.Context, text, translation, book string, chapter int64, chapterIn string) ([]QuoteMatch, error) {
	ix, err := s.quoteIndex(ctx, translation)
	if err != nil {
		return nil, err
	}
	ids := ix.chapters[chapterKey(book, chapter)]
	if chapterIn != "" && chapterIn != translation {
		from, err := s.quoteIndex(ctx, chapterIn)
		if err != nil {
			return nil, err
		}
		seen := map[int32]bool{}
		ids = nil
		for _, fid := range from.chapters[chapterKey(book, chapter)] {
			o := from.verses[fid].other
			if o[0] == 0 {
				continue
			}
			for _, id := range ix.chapters[chapterKey(book, o[0])] {
				if ix.verses[id].verse == o[1] && !seen[id] {
					seen[id] = true
					ids = append(ids, id)
				}
			}
		}
	}
	said := quoteWords(text)
	if len(said) > 40 {
		said = said[len(said)-40:]
	}
	saidW := 0.0
	for _, w := range said {
		saidW += ix.idf(w)
	}
	if saidW == 0 {
		return nil, nil
	}
	var out []QuoteMatch
	for _, id := range ids {
		v := ix.verses[id]
		got, total := ix.heardOf(said, quoteWords(v.text))
		if got < minInChapter || total == 0 {
			continue
		}
		// how much of what was said is this verse, how much of the verse was said
		score := math.Min(1, 0.45*got/saidW+0.35*got/total+0.2*math.Min(1, got/20))
		m := QuoteMatch{Book: v.book, Chapter: v.chapter, Verse: v.verse, Text: v.text, Score: score}
		if translation == "RST" {
			m.RstChapter, m.RstVerse, m.KjvChapter, m.KjvVerse = v.chapter, v.verse, v.other[0], v.other[1]
		} else {
			m.KjvChapter, m.KjvVerse, m.RstChapter, m.RstVerse = v.chapter, v.verse, v.other[0], v.other[1]
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	if len(out) > 3 {
		out = out[:3]
	}
	return out, nil
}

// sameWord: equal stems, or stems of 4+ letters one letter apart
func sameWord(a, b string) bool {
	if a == b {
		return true
	}
	ra, rb := []rune(a), []rune(b)
	if len(ra) < 4 || len(rb) < 4 {
		return false
	}
	return oneEdit(ra, rb)
}

func oneEdit(a, b []rune) bool {
	if len(a) > len(b) {
		a, b = b, a
	}
	if len(b)-len(a) > 1 {
		return false
	}
	i := 0
	for i < len(a) && a[i] == b[i] {
		i++
	}
	if len(a) == len(b) {
		return string(a[i+1:]) == string(b[i+1:])
	}
	return string(a[i:]) == string(b[i+1:])
}

// VerseCounts gives, for every book of a translation, the number of verses in
// each of its chapters (index 0 is chapter 1). The verse finder checks a
// reference it heard against it: "John 3:61" was misheard, John 3 has 36.
func (s *Service) VerseCounts(ctx context.Context, translation string) (map[string][]int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT book, chapter, MAX(verse) FROM bible_verse
		WHERE translation = ? GROUP BY book, chapter ORDER BY book, chapter`, translation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]int{}
	for rows.Next() {
		var book string
		var ch, n int
		if err := rows.Scan(&book, &ch, &n); err != nil {
			return nil, err
		}
		for len(out[book]) < ch {
			out[book] = append(out[book], 0)
		}
		out[book][ch-1] = n
	}
	return out, rows.Err()
}
