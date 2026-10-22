-- Schema v3 (B16, D025). Query history, written by the backend when a statement ends.
-- Replaces the v1 placeholder, which nothing ever wrote. SQL text is NULL when SQL
-- retention is off; no credentials or result values are ever stored here.

DROP INDEX IF EXISTS query_history_started;
DROP TABLE IF EXISTS query_history;

CREATE TABLE query_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  -- NULL once the profile is deleted; `profile_name` keeps the entry readable.
  profile_id      TEXT REFERENCES profiles (id) ON DELETE SET NULL,
  profile_name    TEXT NOT NULL,
  environment     TEXT NOT NULL,
  query_id        TEXT NOT NULL,
  started_at_ms   INTEGER NOT NULL,
  duration_ms     INTEGER NOT NULL,
  outcome         TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'cancelled',
                    'timed_out', 'disconnected', 'outcome_unknown')),
  rows            INTEGER NOT NULL DEFAULT 0,
  rows_discarded  INTEGER NOT NULL DEFAULT 0,
  error_category  TEXT,
  sql_text        TEXT -- NULL when SQL retention is disabled
);

CREATE INDEX query_history_started ON query_history (started_at_ms DESC);
