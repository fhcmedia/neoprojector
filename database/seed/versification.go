package seed

import (
	"database/sql"
	_ "embed"
	"fmt"
	"strconv"
	"strings"

	"github.com/charmbracelet/log"
)

// Russian Synodal and King James number some chapters and verses
// differently — most visibly the Psalms, where Synodal follows the
// Greek chapter numbering (Synodal Psalm 22 = KJV Psalm 23) and counts
// most Psalm titles as verse 1. versification_rst_kjv.tsv lists every
// passage that differs; SeedVersification expands it into
// bible_translation_map rows in both directions (RST→KJV and KJV→RST)
// so the Bible service can pull the right verse of the second
// translation. Chapters that aren't listed number the same in both.

//go:embed versification_rst_kjv.tsv
var versificationRSTKJV string

const (
	versificationFrom = "RST"
	versificationTo   = "KJV"
)

// VerseRef is a chapter and an inclusive verse range in one Bible.
type VerseRef struct {
	Chapter    int
	VerseStart int
	VerseEnd   int
}

func (r VerseRef) len() int { return r.VerseEnd - r.VerseStart + 1 }

// VersificationSegment pairs the same passage in two Bibles. A nil side
// means the passage has no counterpart there (e.g. a Psalm title).
type VersificationSegment struct {
	Book string
	A    *VerseRef // RST
	B    *VerseRef // KJV
}

// VerseMapRow is one bible_translation_map row. ToVerseEnd equals
// ToVerse for a single verse.
type VerseMapRow struct {
	From, To    string
	Book        string
	FromChapter int
	FromVerse   int
	ToChapter   int
	ToVerse     int
	ToVerseEnd  int
}

// ParseVersification reads the TSV format described at the top of
// versification_rst_kjv.tsv.
func ParseVersification(data string) ([]VersificationSegment, error) {
	var out []VersificationSegment
	for n, line := range strings.Split(data, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cols := strings.Split(line, "\t")
		if len(cols) != 3 {
			return nil, fmt.Errorf("versification line %d: want 3 tab-separated columns, got %d", n+1, len(cols))
		}
		a, err := parseVerseRef(cols[1])
		if err != nil {
			return nil, fmt.Errorf("versification line %d: %w", n+1, err)
		}
		b, err := parseVerseRef(cols[2])
		if err != nil {
			return nil, fmt.Errorf("versification line %d: %w", n+1, err)
		}
		if a == nil && b == nil {
			return nil, fmt.Errorf("versification line %d: both sides are empty", n+1)
		}
		if a != nil && b != nil && a.len() > 1 && b.len() > 1 && a.len() != b.len() {
			return nil, fmt.Errorf("versification line %d: %d verses can't pair with %d", n+1, a.len(), b.len())
		}
		out = append(out, VersificationSegment{Book: strings.TrimSpace(cols[0]), A: a, B: b})
	}
	return out, nil
}

// parseVerseRef parses "22:1", "22:2-9" or "-" (nil).
func parseVerseRef(s string) (*VerseRef, error) {
	s = strings.TrimSpace(s)
	if s == "-" {
		return nil, nil
	}
	ch, vs, ok := strings.Cut(s, ":")
	if !ok {
		return nil, fmt.Errorf("bad reference %q", s)
	}
	c, err := strconv.Atoi(ch)
	if err != nil {
		return nil, fmt.Errorf("bad chapter in %q", s)
	}
	first, last, isRange := strings.Cut(vs, "-")
	v1, err := strconv.Atoi(first)
	if err != nil {
		return nil, fmt.Errorf("bad verse in %q", s)
	}
	v2 := v1
	if isRange {
		if v2, err = strconv.Atoi(last); err != nil || v2 < v1 {
			return nil, fmt.Errorf("bad verse range in %q", s)
		}
	}
	return &VerseRef{Chapter: c, VerseStart: v1, VerseEnd: v2}, nil
}

// ExpandVersification turns segments into map rows for both
// directions. Passages with no counterpart produce no rows; the
// service treats a missing verse in a mapped chapter as "nothing to
// show" rather than falling back to the same number.
func ExpandVersification(segs []VersificationSegment, aName, bName string) []VerseMapRow {
	var rows []VerseMapRow
	add := func(from, to string, book string, src, dst *VerseRef) {
		if src == nil || dst == nil {
			return
		}
		for i := 0; i < src.len(); i++ {
			r := VerseMapRow{From: from, To: to, Book: book, FromChapter: src.Chapter, FromVerse: src.VerseStart + i, ToChapter: dst.Chapter}
			if src.len() == dst.len() {
				// verse by verse
				r.ToVerse = dst.VerseStart + i
				r.ToVerseEnd = r.ToVerse
			} else {
				// one verse ↔ a range: each source verse gets the whole
				// target range (one of the two sides is a single verse).
				r.ToVerse = dst.VerseStart
				r.ToVerseEnd = dst.VerseEnd
			}
			rows = append(rows, r)
		}
	}
	for _, s := range segs {
		add(aName, bName, s.Book, s.A, s.B)
		add(bName, aName, s.Book, s.B, s.A)
	}
	return rows
}

// SeedVersification fills bible_translation_map for RST↔KJV. It runs
// on every start and is cheap: when the stored row count already
// matches the embedded file it does nothing; otherwise (first run, or
// the file changed in an update) it replaces the RST/KJV rows. Bibles
// that aren't installed are skipped.
func SeedVersification(db *sql.DB) error {
	var have int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM bible WHERE translation IN (?, ?)",
		versificationFrom, versificationTo,
	).Scan(&have); err != nil {
		return fmt.Errorf("check bibles: %w", err)
	}
	if have < 2 {
		log.Info("versification: RST or KJV not installed, skipping")
		return nil
	}

	segs, err := ParseVersification(versificationRSTKJV)
	if err != nil {
		return err
	}
	rows := ExpandVersification(segs, versificationFrom, versificationTo)

	var stored int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM bible_translation_map
		 WHERE (from_translation = ? AND to_translation = ?)
		    OR (from_translation = ? AND to_translation = ?)`,
		versificationFrom, versificationTo, versificationTo, versificationFrom,
	).Scan(&stored); err != nil {
		return fmt.Errorf("count verse map: %w", err)
	}
	if stored == len(rows) {
		return nil
	}

	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.Exec(
		`DELETE FROM bible_translation_map
		 WHERE (from_translation = ? AND to_translation = ?)
		    OR (from_translation = ? AND to_translation = ?)`,
		versificationFrom, versificationTo, versificationTo, versificationFrom,
	); err != nil {
		return fmt.Errorf("clear verse map: %w", err)
	}
	stmt, err := tx.Prepare(
		`INSERT INTO bible_translation_map
		 (from_translation, to_translation, book, from_chapter, from_verse, to_chapter, to_verse, to_verse_end)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	)
	if err != nil {
		return fmt.Errorf("prepare verse map insert: %w", err)
	}
	defer stmt.Close()
	for _, r := range rows {
		if _, err := stmt.Exec(r.From, r.To, r.Book, r.FromChapter, r.FromVerse, r.ToChapter, r.ToVerse, r.ToVerseEnd); err != nil {
			return fmt.Errorf("insert verse map %s %d:%d: %w", r.Book, r.FromChapter, r.FromVerse, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit verse map: %w", err)
	}
	log.Info("seeded verse map", "rows", len(rows))
	return nil
}
