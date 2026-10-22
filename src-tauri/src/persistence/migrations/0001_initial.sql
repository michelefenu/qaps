-- Schema v1 (B09, D018). No secrets: passwords live in the OS credential store
-- (secrets/), keyed by profile id; this file must never gain a secret column.

CREATE TABLE profiles (
  id                TEXT PRIMARY KEY NOT NULL,          -- UUID v4
  name              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  environment       TEXT NOT NULL DEFAULT 'local'
                    CHECK (environment IN ('local', 'development', 'staging', 'production')),
  host              TEXT NOT NULL,
  port              INTEGER NOT NULL DEFAULT 3306 CHECK (port BETWEEN 1 AND 65535),
  username          TEXT NOT NULL,
  default_schema    TEXT,
  tls_mode          TEXT NOT NULL DEFAULT 'verify_identity'
                    CHECK (tls_mode IN ('verify_identity', 'verify_ca', 'required', 'disabled')),
  -- Run confirmation before every statement (UX: protected profiles).
  protected         INTEGER NOT NULL DEFAULT 0 CHECK (protected IN (0, 1)),
  -- Where the password is expected; the value itself is never stored here.
  password_storage  TEXT NOT NULL DEFAULT 'keyring'
                    CHECK (password_storage IN ('keyring', 'session', 'none')),
  connect_timeout_ms INTEGER NOT NULL DEFAULT 10000 CHECK (connect_timeout_ms > 0),
  -- NULL = no execution deadline ("Never").
  query_timeout_ms  INTEGER DEFAULT 60000 CHECK (query_timeout_ms IS NULL OR query_timeout_ms > 0),
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at_ms     INTEGER NOT NULL,
  updated_at_ms     INTEGER NOT NULL
);

CREATE TABLE settings (
  key           TEXT PRIMARY KEY NOT NULL,
  value_json    TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at_ms INTEGER NOT NULL
);

-- Placeholder for B16 (query history); columns may grow in later migrations.
CREATE TABLE query_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id    TEXT REFERENCES profiles (id) ON DELETE SET NULL,
  started_at_ms INTEGER NOT NULL,
  duration_ms   INTEGER,
  outcome       TEXT NOT NULL,
  rows          INTEGER,
  sql_text      TEXT -- NULL when SQL retention is disabled
);

CREATE INDEX query_history_started ON query_history (started_at_ms DESC);
