-- One row per gallery photo. The image files live in KV under photos/<id>/full and photos/<id>/thumb.
-- pos: display order, smallest first (new uploads get MIN(pos) - 1, so they appear on top).
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  pos INTEGER NOT NULL,
  w INTEGER NOT NULL,
  h INTEGER NOT NULL,
  tw INTEGER NOT NULL,
  th INTEGER NOT NULL,
  t INTEGER NOT NULL
);

CREATE INDEX photos_pos ON photos (pos);
