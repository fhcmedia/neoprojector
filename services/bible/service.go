package bible

import (
	"context"
	"database/sql"
	"strings"
	"sync"

	"neoprojector/database"
)

// defaultTranslation is the translation used for preview/lookup in the picker.
// A user-configurable default will replace this when locale settings land.
const defaultTranslation = "KJV"

type Service struct {
	q  *database.Queries
	db *sql.DB

	qmu    sync.Mutex
	quotes map[string]*quoteIndex // by translation, built on first use
}

func New(db *sql.DB) *Service {
	return &Service{q: database.New(db), db: db, quotes: map[string]*quoteIndex{}}
}

func (*Service) ServiceName() string { return "bible" }

func (s *Service) ListBibles(ctx context.Context) ([]database.Bible, error) {
	return s.q.ListBibles(ctx)
}

func (s *Service) ListBooks(ctx context.Context) ([]database.BibleBook, error) {
	return s.q.ListBibleBooks(ctx)
}

// ListChapters returns chapter numbers for a book in the default translation.
func (s *Service) ListChapters(ctx context.Context, book string) ([]int64, error) {
	return s.q.BibleChaptersForBook(ctx, database.BibleChaptersForBookParams{
		Translation: defaultTranslation,
		Book:        book,
	})
}

// ChapterVerse is a verse number paired with its default-translation text.
type ChapterVerse struct {
	Verse int64  `json:"verse"`
	Text  string `json:"text"`
}

// ListVerses returns all verses in a chapter (default translation) for the picker preview.
func (s *Service) ListVerses(ctx context.Context, book string, chapter int64) ([]ChapterVerse, error) {
	return s.ListVersesIn(ctx, book, chapter, defaultTranslation)
}

// ListVersesIn returns all verses in a chapter for the given
// translation. Used by the live slot resolver to fill secondary /
// tertiary slots in multi-translation bible templates.
func (s *Service) ListVersesIn(ctx context.Context, book string, chapter int64, translation string) ([]ChapterVerse, error) {
	if translation == "" {
		translation = defaultTranslation
	}
	rows, err := s.q.BibleChapterVerses(ctx, database.BibleChapterVersesParams{
		Translation: translation,
		Book:        book,
		Chapter:     chapter,
	})
	if err != nil {
		return nil, err
	}
	out := make([]ChapterVerse, len(rows))
	for i, r := range rows {
		out[i] = ChapterVerse{Verse: r.Verse, Text: r.Text}
	}
	return out, nil
}

// ListVersesMapped returns, for every verse of `chapter` in
// fromTranslation, the matching text in toTranslation — keyed by the
// fromTranslation verse number. This is what the second and third
// translations on screen use: the operator picks a reference in the
// primary Bible, and the other Bibles must show the SAME passage even
// where they number it differently (Russian Synodal Psalm 22:1 is KJV
// Psalm 23:1). bible_translation_map holds the chapters that differ
// (see database/seed/versification_rst_kjv.tsv); any other chapter is
// returned verse for verse.
//
// A verse with no counterpart (a Psalm title Synodal numbers as verse
// 1) comes back with empty text. A verse that matches a range (RST Acts
// 19:40 = KJV 19:40-41) comes back with the range's texts joined.
func (s *Service) ListVersesMapped(ctx context.Context, book string, chapter int64, fromTranslation, toTranslation string) ([]ChapterVerse, error) {
	if toTranslation == "" {
		toTranslation = defaultTranslation
	}
	if fromTranslation == "" || fromTranslation == toTranslation {
		return s.ListVersesIn(ctx, book, chapter, toTranslation)
	}
	rows, err := s.q.MapChapter(ctx, database.MapChapterParams{
		FromTranslation: fromTranslation,
		ToTranslation:   toTranslation,
		Book:            book,
		FromChapter:     chapter,
	})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return s.ListVersesIn(ctx, book, chapter, toTranslation)
	}
	from, err := s.ListVersesIn(ctx, book, chapter, fromTranslation)
	if err != nil {
		return nil, err
	}
	return mapChapterVerses(from, rows, func(ch int64) ([]ChapterVerse, error) {
		return s.ListVersesIn(ctx, book, ch, toTranslation)
	})
}

// mapChapterVerses builds ListVersesMapped's result from the primary
// chapter's verses, its map rows, and a loader for target chapters
// (each target chapter is loaded once).
func mapChapterVerses(
	from []ChapterVerse,
	rows []database.MapChapterRow,
	load func(chapter int64) ([]ChapterVerse, error),
) ([]ChapterVerse, error) {
	byVerse := make(map[int64]database.MapChapterRow, len(rows))
	for _, r := range rows {
		byVerse[r.FromVerse] = r
	}
	chapters := map[int64]map[int64]string{}
	text := func(ch, v int64) (string, error) {
		vs, ok := chapters[ch]
		if !ok {
			list, err := load(ch)
			if err != nil {
				return "", err
			}
			vs = make(map[int64]string, len(list))
			for _, cv := range list {
				vs[cv.Verse] = cv.Text
			}
			chapters[ch] = vs
		}
		return vs[v], nil
	}

	out := make([]ChapterVerse, 0, len(from))
	for _, fv := range from {
		cv := ChapterVerse{Verse: fv.Verse}
		if r, ok := byVerse[fv.Verse]; ok {
			end := r.ToVerseEnd
			if end < r.ToVerse {
				end = r.ToVerse
			}
			var parts []string
			for v := r.ToVerse; v <= end; v++ {
				t, err := text(r.ToChapter, v)
				if err != nil {
					return nil, err
				}
				if t = strings.TrimSpace(t); t != "" {
					parts = append(parts, t)
				}
			}
			cv.Text = strings.Join(parts, " ")
		}
		out = append(out, cv)
	}
	return out, nil
}
