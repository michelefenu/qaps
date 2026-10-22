-- Schema v4 (B21, D031). A saved tab also remembers its schema; NULL = the profile's
-- default.
ALTER TABLE drafts ADD COLUMN schema_name TEXT;
