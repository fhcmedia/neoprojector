package bible

import (
	"testing"

	"neoprojector/database"
)

func TestMapChapterVerses(t *testing.T) {
	// RST Psalm 114 (= KJV 116:1-9): verse 8 holds KJV 8-9.
	from := []ChapterVerse{{Verse: 1, Text: "Я радуюсь"}, {Verse: 8, Text: "Ты избавил"}, {Verse: 9, Text: "title-ish"}}
	rows := []database.MapChapterRow{
		{FromVerse: 1, ToChapter: 116, ToVerse: 1, ToVerseEnd: 1},
		{FromVerse: 8, ToChapter: 116, ToVerse: 8, ToVerseEnd: 9},
		// verse 9: no row → no counterpart
	}
	loads := 0
	got, err := mapChapterVerses(from, rows, func(ch int64) ([]ChapterVerse, error) {
		loads++
		if ch != 116 {
			t.Fatalf("loaded chapter %d", ch)
		}
		return []ChapterVerse{{Verse: 1, Text: "I love the Lord"}, {Verse: 8, Text: "For thou hast delivered"}, {Verse: 9, Text: "I will walk"}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []ChapterVerse{{Verse: 1, Text: "I love the Lord"}, {Verse: 8, Text: "For thou hast delivered I will walk"}, {Verse: 9, Text: ""}}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("verse %d: got %q, want %q", want[i].Verse, got[i].Text, want[i].Text)
		}
	}
	if loads != 1 {
		t.Errorf("target chapter loaded %d times, want 1", loads)
	}
}

func TestMapChapterVersesAcrossChapters(t *testing.T) {
	// RST Psalm 9 spans KJV 9 and 10.
	from := []ChapterVerse{{Verse: 2, Text: "a"}, {Verse: 22, Text: "b"}}
	rows := []database.MapChapterRow{
		{FromVerse: 2, ToChapter: 9, ToVerse: 1},
		{FromVerse: 22, ToChapter: 10, ToVerse: 1, ToVerseEnd: 1},
	}
	got, err := mapChapterVerses(from, rows, func(ch int64) ([]ChapterVerse, error) {
		return []ChapterVerse{{Verse: 1, Text: map[int64]string{9: "I will praise thee", 10: "Why standest thou afar off"}[ch]}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Text != "I will praise thee" || got[1].Text != "Why standest thou afar off" {
		t.Errorf("got %v", got)
	}
}
