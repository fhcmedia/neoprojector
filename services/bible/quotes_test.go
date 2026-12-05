package bible

import (
	"context"
	"path/filepath"
	"testing"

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
	for _, said := range []string{"Давайте вместе скажем слава Господу, Бог дал нам прекрасное время", "Братья и сестры, откроем наши Библии"} {
		if got, _ := s.FindQuote(ctx, said, "RST"); len(got) > 0 {
			t.Errorf("%q matched %s %d:%d", said, got[0].Book, got[0].Chapter, got[0].Verse)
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
