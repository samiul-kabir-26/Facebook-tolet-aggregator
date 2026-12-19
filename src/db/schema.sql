CREATE TABLE IF NOT EXISTS runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  posts_seen    INTEGER NOT NULL DEFAULT 0,
  posts_new     INTEGER NOT NULL DEFAULT 0,
  posts_matched INTEGER NOT NULL DEFAULT 0,
  lookback_days INTEGER,
  groups_json   TEXT,
  errors        TEXT,
  status        TEXT
);

CREATE TABLE IF NOT EXISTS posts (
  id            TEXT PRIMARY KEY,
  group_url     TEXT NOT NULL,
  group_name    TEXT NOT NULL,
  author        TEXT,
  permalink     TEXT,
  text          TEXT NOT NULL,
  text_norm     TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  posted_at     INTEGER,
  raw_timestamp TEXT,
  date_unknown  INTEGER NOT NULL DEFAULT 0,
  image_count   INTEGER NOT NULL DEFAULT 0,
  price         INTEGER,
  bedrooms      INTEGER,
  areas         TEXT,
  tenant_type   TEXT,
  genders       TEXT,
  listing_types TEXT,
  attached_bath INTEGER,
  balcony       INTEGER,
  is_seeker     INTEGER NOT NULL DEFAULT 0,
  matched       INTEGER NOT NULL DEFAULT 0,
  score         INTEGER NOT NULL DEFAULT 0,
  drop_reason   TEXT,
  first_seen_run INTEGER NOT NULL REFERENCES runs(id),
  last_seen_run  INTEGER NOT NULL REFERENCES runs(id),
  user_state     TEXT,
  state_at       INTEGER,
  notified_at    INTEGER,
  discord_message_id TEXT,
  id_source      TEXT
);

CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts(posted_at);
CREATE INDEX IF NOT EXISTS idx_posts_matched_score ON posts(matched, score DESC);
CREATE INDEX IF NOT EXISTS idx_posts_first_seen_run ON posts(first_seen_run);
CREATE INDEX IF NOT EXISTS idx_posts_content_hash ON posts(content_hash);
