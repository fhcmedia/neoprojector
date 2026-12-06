package bible

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"neoprojector/database"
	"neoprojector/database/seed"
)

func seeded(t *testing.T) *Service {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if err := seed.Seed(db, func(string, int) {}); err != nil {
		t.Fatal(err)
	}
	if err := seed.SeedVersification(db); err != nil {
		t.Fatal(err)
	}
	return New(db)
}

func TestFindQuote(t *testing.T) {
	if testing.Short() {
		t.Skip("seeds the whole Bible")
	}
	s := seeded(t)
	ctx := context.Background()
	for _, c := range []struct{ said, tr, want string }{
		// whisper's words, not exact Bible text
		{"ибо так возлюбил бог мир что отдал сына своего единородного", "RST", "John 3:16"},
		{"притом знаем что любящим бога призванным по его изволению все содействует ко благу", "RST", "Romans 8:28"},
		{"Господь пастырь мой я ни в чем не буду нуждаться", "RST", "Psalms 22:1"},
		{"for God so loved the world that he gave his only begotten son", "KJV", "John 3:16"},
		// misheard endings, only the start of the verse read
		{"ибо так возлюбили бог мира что отдала сына", "RST", "John 3:16"},
		{"я сораспят христу и уже не я живу но живет во мне христос", "RST", "Galatians 2:20"},
		{"the lord is my shepherd i shall not want", "KJV", "Psalms 23:1"},
		{"in the beginning was the word and the word was with god", "KJV", "John 1:1"},
	} {
		got, err := s.FindQuote(ctx, c.said, c.tr)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) == 0 {
			t.Errorf("%q: no match", c.said)
			continue
		}
		ref := got[0].Book + " " + itoa(got[0].Chapter) + ":" + itoa(got[0].Verse)
		if ref != c.want {
			t.Errorf("%q: got %s (%.2f), want %s", c.said, ref, got[0].Score, c.want)
		}
	}
	// ordinary sermon talk quotes nothing
	// timing: a whole Bible built once, then each search is quick
	if _, err := s.FindQuote(ctx, "", "RST"); err != nil {
		t.Fatal(err)
	}
	t0 := time.Now()
	for i := 0; i < 20; i++ {
		s.FindQuote(ctx, "ибо так возлюбил бог мир что отдал сына своего единородного дабы всякий верующий", "RST")
	}
	if per := time.Since(t0) / 20; per > 30*time.Millisecond {
		t.Errorf("search took %v", per)
	}
	for _, said := range []string{
		"Давайте вместе скажем слава Господу, Бог дал нам прекрасное время",
		"Братья и сестры, откроем наши Библии",
		"and so today I want to talk to you about what it means to follow him every day",
		"мы сегодня хотим поговорить о том как жить с Богом каждый день",
		// Bible-sounding words, but not read from a verse
		"we went to the store and the lord blessed us and we saw that it was good",
		"and the lord said to me go and tell your family about what god has done",
	} {
		for _, tr := range []string{"RST", "KJV"} {
			if got, _ := s.FindQuote(ctx, said, tr); len(got) > 0 {
				t.Errorf("%q (%s) matched %s %d:%d (%.2f)", said, tr, got[0].Book, got[0].Chapter, got[0].Verse, got[0].Score)
			}
		}
	}
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

func TestFindQuoteBothNumberings(t *testing.T) {
	if testing.Short() {
		t.Skip("seeds the whole Bible")
	}
	s := seeded(t)
	ctx := context.Background()
	// Synodal Psalm 22:1 is King James Psalm 23:1
	ru, err := s.FindQuote(ctx, "господь пастырь мой я ни в чем не буду нуждаться", "RST")
	if err != nil || len(ru) == 0 {
		t.Fatalf("RST: %v %v", ru, err)
	}
	en, err := s.FindQuote(ctx, "the lord is my shepherd i shall not want", "KJV")
	if err != nil || len(en) == 0 {
		t.Fatalf("KJV: %v %v", en, err)
	}
	r, e := ru[0], en[0]
	if r.KjvChapter != 23 || r.KjvVerse != 1 || r.RstChapter != r.Chapter {
		t.Errorf("RST match numbered %+v", r)
	}
	if e.RstChapter != r.Chapter || e.RstVerse != r.Verse || e.KjvChapter != 23 {
		t.Errorf("KJV match numbered %+v, RST was %d:%d", e, r.Chapter, r.Verse)
	}
	// John is numbered the same in both
	j, _ := s.FindQuote(ctx, "for god so loved the world that he gave his only begotten son", "KJV")
	if len(j) == 0 || j[0].RstChapter != 3 || j[0].RstVerse != 16 {
		t.Errorf("John 3:16 %+v", j)
	}
}

func TestVerseCounts(t *testing.T) {
	if testing.Short() {
		t.Skip("seeds the whole Bible")
	}
	s := seeded(t)
	for _, tr := range []string{"RST", "KJV"} {
		c, err := s.VerseCounts(context.Background(), tr)
		if err != nil {
			t.Fatal(err)
		}
		if len(c["John"]) != 21 || c["John"][2] != 36 || len(c["Psalms"]) < 150 {
			t.Errorf("%s: John %v, Psalms %d chapters", tr, c["John"], len(c["Psalms"]))
		}
	}
}
