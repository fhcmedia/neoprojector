-- +goose Up
-- A verse in one Bible can match several verses in another (Russian
-- Synodal Acts 19:40 = KJV Acts 19:40-41). to_verse_end is the last
-- verse of the matching range; 0 means just to_verse. Rows are filled
-- by seed.SeedVersification from database/seed/versification_rst_kjv.tsv.
ALTER TABLE bible_translation_map ADD COLUMN to_verse_end INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE bible_translation_map DROP COLUMN to_verse_end;
