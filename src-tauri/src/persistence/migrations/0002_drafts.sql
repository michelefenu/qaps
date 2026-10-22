-- Schema v2 (B12, D021). Query tab drafts, written only on an explicit save
-- (Ctrl/Cmd+S). SQL text is user data kept locally; it never goes to logs.

CREATE TABLE drafts (
  tab_id        TEXT PRIMARY KEY NOT NULL,          -- app-generated tab id
  title         TEXT NOT NULL,
  -- The profile the tab is bound to; unbound when the profile is deleted.
  profile_id    TEXT REFERENCES profiles (id) ON DELETE SET NULL,
  sql_text      TEXT NOT NULL,
  position      INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);
