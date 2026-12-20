-- +goose Up
-- Picture backgrounds saved before "Whole picture" became the default kept
-- "Fill & crop", which cut the photo's edges off on the projector. Every
-- saved picture background now shows the whole picture; "Fill & crop" can
-- still be picked again in the background editor.
UPDATE background
SET config_json = json_set(config_json, '$.fit', 'contain')
WHERE engine = 'image'
  AND json_valid(config_json)
  AND json_extract(config_json, '$.fit') = 'cover';

-- +goose Down
-- No-op: which pictures were cropped before isn't kept.
