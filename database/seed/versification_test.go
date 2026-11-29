package seed

import (
	"encoding/json"
	"fmt"
	"testing"
)

func loadSeedBible(t *testing.T, file string) map[string]map[int]map[int]bool {
	t.Helper()
	data, err := dataFS.ReadFile(file)
	if err != nil {
		t.Fatalf("read %s: %v", file, err)
	}
	var b jsonBible
	if err := json.Unmarshal(data, &b); err != nil {
		t.Fatalf("unmarshal %s: %v", file, err)
	}
	out := map[string]map[int]map[int]bool{}
	for _, bk := range b.Books {
		out[bk.Name] = map[int]map[int]bool{}
		for _, ch := range bk.Chapters {
			out[bk.Name][ch.Chapter] = map[int]bool{}
			for _, v := range ch.Verses {
				out[bk.Name][ch.Chapter][v.Verse] = true
			}
		}
	}
	return out
}

// Every chapter the map names must be covered exactly once, verse by
// verse, on both sides — otherwise a verse would silently show nothing
// (or the wrong text) in the second translation.
func TestVersificationCoversNamedChapters(t *testing.T) {
	segs, err := ParseVersification(versificationRSTKJV)
	if err != nil {
		t.Fatal(err)
	}
	bibles := map[string]map[string]map[int]map[int]bool{
		"RST": loadSeedBible(t, "rst.json"),
		"KJV": loadSeedBible(t, "kjv.json"),
	}
	seen := map[string]map[string]bool{"RST": {}, "KJV": {}}
	chapters := map[string]map[string]bool{"RST": {}, "KJV": {}}
	mark := func(side, book string, ref *VerseRef) {
		if ref == nil {
			return
		}
		chapters[side][fmt.Sprintf("%s|%d", book, ref.Chapter)] = true
		for v := ref.VerseStart; v <= ref.VerseEnd; v++ {
			key := fmt.Sprintf("%s|%d|%d", book, ref.Chapter, v)
			if !bibles[side][book][ref.Chapter][v] {
				t.Errorf("%s %s has no verse %d:%d", side, book, ref.Chapter, v)
			}
			if seen[side][key] {
				t.Errorf("%s %s %d:%d is listed twice", side, book, ref.Chapter, v)
			}
			seen[side][key] = true
		}
	}
	for _, s := range segs {
		if _, ok := bibles["RST"][s.Book]; !ok {
			t.Errorf("unknown book %q", s.Book)
			continue
		}
		mark("RST", s.Book, s.A)
		mark("KJV", s.Book, s.B)
	}
	for side, chs := range chapters {
		for key := range chs {
			var book string
			var ch int
			for i := len(key) - 1; i >= 0; i-- {
				if key[i] == '|' {
					book = key[:i]
					fmt.Sscan(key[i+1:], &ch)
					break
				}
			}
			for v := range bibles[side][book][ch] {
				if !seen[side][fmt.Sprintf("%s|%d|%d", book, ch, v)] {
					t.Errorf("%s %s %d:%d is not covered", side, book, ch, v)
				}
			}
		}
	}
}

func TestExpandVersificationPsalms(t *testing.T) {
	segs, err := ParseVersification(versificationRSTKJV)
	if err != nil {
		t.Fatal(err)
	}
	rows := ExpandVersification(segs, "RST", "KJV")
	find := func(from, book string, ch, v int) *VerseMapRow {
		for i := range rows {
			r := &rows[i]
			if r.From == from && r.Book == book && r.FromChapter == ch && r.FromVerse == v {
				return r
			}
		}
		return nil
	}
	cases := []struct {
		from, book       string
		ch, v            int
		toCh, toV, toEnd int // toCh 0 = no row
	}{
		{"RST", "Psalms", 22, 1, 23, 1, 1},    // The Lord is my shepherd
		{"KJV", "Psalms", 23, 1, 22, 1, 1},    // and back
		{"RST", "Psalms", 50, 3, 51, 1, 1},    // two-verse title
		{"RST", "Psalms", 50, 1, 0, 0, 0},     // title: no KJV verse
		{"RST", "Psalms", 9, 22, 10, 1, 1},    // Synodal 9 = KJV 9 + 10
		{"RST", "Psalms", 114, 8, 116, 8, 9},  // one verse = two
		{"KJV", "Psalms", 116, 9, 114, 8, 8},  // and back
		{"RST", "Acts", 19, 40, 19, 40, 41},   // one verse = two
		{"KJV", "Romans", 16, 25, 14, 24, 24}, // doxology placement
		{"KJV", "Song of Solomon", 1, 1, 0, 0, 0},
	}
	for _, c := range cases {
		r := find(c.from, c.book, c.ch, c.v)
		if c.toCh == 0 {
			if r != nil {
				t.Errorf("%s %s %d:%d: want no row, got %+v", c.from, c.book, c.ch, c.v, *r)
			}
			continue
		}
		if r == nil {
			t.Errorf("%s %s %d:%d: no row", c.from, c.book, c.ch, c.v)
			continue
		}
		if r.ToChapter != c.toCh || r.ToVerse != c.toV || r.ToVerseEnd != c.toEnd {
			t.Errorf("%s %s %d:%d → %d:%d-%d, want %d:%d-%d", c.from, c.book, c.ch, c.v,
				r.ToChapter, r.ToVerse, r.ToVerseEnd, c.toCh, c.toV, c.toEnd)
		}
	}
}

func TestParseVersificationRejectsBadLines(t *testing.T) {
	for _, in := range []string{
		"Psalms\t1:1",          // two columns
		"Psalms\t-\t-",         // both empty
		"Psalms\t1:1-3\t1:1-2", // 3 verses can't pair with 2
		"Psalms\tx:1\t1:1",     // bad chapter
		"Psalms\t1:3-1\t1:1",   // backwards range
	} {
		if _, err := ParseVersification(in); err == nil {
			t.Errorf("want error for %q", in)
		}
	}
}
