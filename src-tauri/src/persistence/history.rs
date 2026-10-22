//! Query history (B16, D025): one row per statement that reached the executor, written
//! by the backend when it ends. Retention is bounded by count and age, and SQL text is
//! kept only while the user allows it. Turning retention off, deleting and clearing
//! wipe the text from the file (`secure_delete` plus a WAL checkpoint), not just from
//! the table.

use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{now_ms, settings};
use crate::errors::AppError;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
pub const MAX_ENTRIES_LIMIT: u32 = 100_000;
pub const MAX_AGE_DAYS_LIMIT: u32 = 3650;
/// Most entries returned per `list` page.
pub const PAGE_LIMIT: u32 = 500;
/// Longest search text.
pub const MAX_SEARCH_CHARS: usize = 200;

/// Retention settings, stored as `history.*` settings rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryPolicy {
    /// `false`: nothing new is recorded (existing entries stay until cleared).
    pub enabled: bool,
    /// `false`: entries are kept without SQL text, and existing text is wiped.
    pub retain_sql: bool,
    /// Newest entries kept.
    pub max_entries: u32,
    /// Entries older than this are removed; `None` = no age limit.
    pub max_age_days: Option<u32>,
}

impl Default for HistoryPolicy {
    fn default() -> Self {
        Self {
            enabled: true,
            retain_sql: true,
            max_entries: 1000,
            max_age_days: Some(90),
        }
    }
}

const KEY_ENABLED: &str = "history.enabled";
const KEY_RETAIN_SQL: &str = "history.retain_sql";
const KEY_MAX_ENTRIES: &str = "history.max_entries";
const KEY_MAX_AGE_DAYS: &str = "history.max_age_days";

impl HistoryPolicy {
    fn validate(&self) -> Result<(), AppError> {
        if !(1..=MAX_ENTRIES_LIMIT).contains(&self.max_entries) {
            return Err(AppError::validation(
                "maxEntries",
                "Keep between 1 and 100,000 history entries",
            ));
        }
        if self
            .max_age_days
            .is_some_and(|d| !(1..=MAX_AGE_DAYS_LIMIT).contains(&d))
        {
            return Err(AppError::validation(
                "maxAgeDays",
                "Keep history between 1 and 3,650 days, or without an age limit",
            ));
        }
        Ok(())
    }
}

/// The stored policy; missing or invalid values fall back to the defaults.
pub fn policy(conn: &Connection) -> Result<HistoryPolicy, AppError> {
    let d = HistoryPolicy::default();
    let all = settings::get_all(conn)?;
    let uint = |key: &str| {
        all.get(key)
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
    };
    let p = HistoryPolicy {
        enabled: all
            .get(KEY_ENABLED)
            .and_then(Value::as_bool)
            .unwrap_or(d.enabled),
        retain_sql: all
            .get(KEY_RETAIN_SQL)
            .and_then(Value::as_bool)
            .unwrap_or(d.retain_sql),
        max_entries: uint(KEY_MAX_ENTRIES).unwrap_or(d.max_entries),
        max_age_days: match all.get(KEY_MAX_AGE_DAYS) {
            Some(Value::Null) => None,
            Some(_) => uint(KEY_MAX_AGE_DAYS).or(d.max_age_days),
            None => d.max_age_days,
        },
    };
    Ok(if p.validate().is_ok() { p } else { d })
}

/// Stores `policy` and applies it at once: prunes to the bounds and, when SQL
/// retention is off, wipes the text of every existing entry.
pub fn set_policy(conn: &mut Connection, policy: HistoryPolicy) -> Result<HistoryPolicy, AppError> {
    policy.validate()?;
    let tx = conn.transaction()?;
    settings::set(&tx, KEY_ENABLED, &Value::Bool(policy.enabled))?;
    settings::set(&tx, KEY_RETAIN_SQL, &Value::Bool(policy.retain_sql))?;
    settings::set(&tx, KEY_MAX_ENTRIES, &policy.max_entries.into())?;
    settings::set(
        &tx,
        KEY_MAX_AGE_DAYS,
        &policy.max_age_days.map_or(Value::Null, Into::into),
    )?;
    let wiped = if policy.retain_sql {
        0
    } else {
        tx.execute(
            "UPDATE query_history SET sql_text = NULL WHERE sql_text IS NOT NULL",
            [],
        )?
    };
    let pruned = prune(&tx, &policy, now_ms())?;
    tx.commit()?;
    if wiped + pruned > 0 {
        checkpoint(conn)?;
    }
    Ok(policy)
}

/// What the executor reports about one finished statement.
#[derive(Debug, Clone)]
pub struct NewEntry {
    pub profile_id: String,
    pub query_id: String,
    pub started_at_ms: i64,
    pub duration_ms: u64,
    /// `streaming::Outcome` as its snake_case name.
    pub outcome: String,
    pub rows: u64,
    pub rows_discarded: u64,
    pub error_category: Option<String>,
    pub sql: String,
}

/// Records `entry` under the stored policy. Returns the new id, or `None` when history
/// is off or the profile is gone.
pub fn record(conn: &Connection, entry: NewEntry) -> Result<Option<i64>, AppError> {
    let policy = policy(conn)?;
    if !policy.enabled {
        return Ok(None);
    }
    let sql = policy.retain_sql.then_some(entry.sql);
    let inserted = conn.execute(
        "INSERT INTO query_history (profile_id, profile_name, environment, query_id, \
         started_at_ms, duration_ms, outcome, rows, rows_discarded, error_category, sql_text) \
         SELECT id, name, environment, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM profiles WHERE id = ?1",
        params![
            entry.profile_id,
            entry.query_id,
            entry.started_at_ms,
            i64::try_from(entry.duration_ms).unwrap_or(i64::MAX),
            entry.outcome,
            i64::try_from(entry.rows).unwrap_or(i64::MAX),
            i64::try_from(entry.rows_discarded).unwrap_or(i64::MAX),
            entry.error_category,
            sql,
        ],
    )?;
    if inserted == 0 {
        return Ok(None);
    }
    let id = conn.last_insert_rowid();
    prune(conn, &policy, now_ms())?;
    Ok(Some(id))
}

/// Removes entries beyond the count bound and older than the age bound.
fn prune(conn: &Connection, policy: &HistoryPolicy, now: i64) -> Result<usize, AppError> {
    let mut removed = conn.execute(
        "DELETE FROM query_history WHERE id NOT IN \
         (SELECT id FROM query_history ORDER BY started_at_ms DESC, id DESC LIMIT ?1)",
        [policy.max_entries],
    )?;
    if let Some(days) = policy.max_age_days {
        removed += conn.execute(
            "DELETE FROM query_history WHERE started_at_ms < ?1",
            [now - i64::from(days) * DAY_MS],
        )?;
    }
    Ok(removed)
}

/// Applies the stored bounds (at startup, so age limits hold while the app is idle).
pub fn enforce(conn: &mut Connection) -> Result<usize, AppError> {
    let policy = policy(conn)?;
    let removed = prune(conn, &policy, now_ms())?;
    if removed > 0 {
        checkpoint(conn)?;
    }
    Ok(removed)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    /// `None` once the profile was deleted.
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub environment: String,
    pub query_id: String,
    pub started_at_ms: i64,
    pub duration_ms: i64,
    pub outcome: String,
    pub rows: i64,
    pub rows_discarded: i64,
    pub error_category: Option<String>,
    /// `None` when SQL retention was off.
    pub sql: Option<String>,
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    Ok(HistoryEntry {
        id: r.get(0)?,
        profile_id: r.get(1)?,
        profile_name: r.get(2)?,
        environment: r.get(3)?,
        query_id: r.get(4)?,
        started_at_ms: r.get(5)?,
        duration_ms: r.get(6)?,
        outcome: r.get(7)?,
        rows: r.get(8)?,
        rows_discarded: r.get(9)?,
        error_category: r.get(10)?,
        sql: r.get(11)?,
    })
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct HistoryQuery {
    /// Case-insensitive substring of the SQL text or the profile name.
    pub search: Option<String>,
    /// Only entries with an id below this (the next page).
    pub before_id: Option<i64>,
    pub limit: Option<u32>,
}

/// Newest first.
pub fn list(conn: &Connection, query: &HistoryQuery) -> Result<Vec<HistoryEntry>, AppError> {
    let search = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if search.is_some_and(|s| s.chars().count() > MAX_SEARCH_CHARS) {
        return Err(AppError::validation(
            "search",
            "The search text is too long",
        ));
    }
    let pattern = search.map(|s| format!("%{}%", escape_like(s)));
    let limit = query.limit.unwrap_or(200).clamp(1, PAGE_LIMIT);
    let mut stmt = conn.prepare(
        "SELECT id, profile_id, profile_name, environment, query_id, started_at_ms, \
         duration_ms, outcome, rows, rows_discarded, error_category, sql_text \
         FROM query_history \
         WHERE (?1 IS NULL OR sql_text LIKE ?1 ESCAPE '\\' OR profile_name LIKE ?1 ESCAPE '\\') \
         AND (?2 IS NULL OR id < ?2) \
         ORDER BY id DESC LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![pattern, query.before_id, limit], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

pub fn delete(conn: &mut Connection, id: i64) -> Result<bool, AppError> {
    let deleted = conn.execute("DELETE FROM query_history WHERE id = ?1", [id])? > 0;
    if deleted {
        checkpoint(conn)?;
    }
    Ok(deleted)
}

/// Removes every entry. Returns how many there were.
pub fn clear(conn: &mut Connection) -> Result<usize, AppError> {
    let removed = conn.execute("DELETE FROM query_history", [])?;
    checkpoint(conn)?;
    Ok(removed)
}

/// Copies the WAL back into the database and truncates it, so pages that held removed
/// text (zeroed by `secure_delete`) don't survive in the log either.
fn checkpoint(conn: &Connection) -> Result<(), AppError> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Db;
    use crate::persistence::profiles::{self, Environment, PasswordStorage, ProfileInput, TlsMode};

    fn profile(conn: &Connection, name: &str) -> String {
        profiles::create(
            conn,
            ProfileInput {
                name: name.into(),
                environment: Environment::Staging,
                host: "db.example.org".into(),
                port: 3306,
                username: "u".into(),
                default_schema: None,
                tls_mode: TlsMode::VerifyIdentity,
                protected: false,
                password_storage: PasswordStorage::None,
                connect_timeout_ms: 10_000,
                query_timeout_ms: None,
            },
        )
        .unwrap()
        .id
    }

    fn entry(profile_id: &str, started_at_ms: i64, sql: &str) -> NewEntry {
        NewEntry {
            profile_id: profile_id.into(),
            query_id: uuid::Uuid::new_v4().to_string(),
            started_at_ms,
            duration_ms: 12,
            outcome: "succeeded".into(),
            rows: 3,
            rows_discarded: 0,
            error_category: None,
            sql: sql.into(),
        }
    }

    fn count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM query_history", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn records_with_a_profile_snapshot_and_lists_newest_first() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let p = profile(&conn, "db-staging");
        let now = now_ms();
        record(&conn, entry(&p, now - 10, "SELECT 1"))
            .unwrap()
            .unwrap();
        record(&conn, entry(&p, now, "SELECT 2")).unwrap().unwrap();
        let all = list(&conn, &HistoryQuery::default()).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].sql.as_deref(), Some("SELECT 2"));
        assert_eq!(
            (all[0].profile_name.as_str(), all[0].environment.as_str()),
            ("db-staging", "staging")
        );
        assert_eq!(
            record(
                &conn,
                entry("00000000-0000-4000-8000-000000000000", now, "x")
            )
            .unwrap(),
            None,
            "unknown profile"
        );
    }

    #[test]
    fn the_count_bound_keeps_only_the_newest_entries() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let p = profile(&conn, "a");
        set_policy(
            &mut conn,
            HistoryPolicy {
                max_entries: 3,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        let now = now_ms();
        for i in 0..10 {
            record(&conn, entry(&p, now + i, &format!("SELECT {i}"))).unwrap();
        }
        assert_eq!(count(&conn), 3);
        let sql: Vec<_> = list(&conn, &HistoryQuery::default())
            .unwrap()
            .into_iter()
            .map(|e| e.sql.unwrap())
            .collect();
        assert_eq!(sql, ["SELECT 9", "SELECT 8", "SELECT 7"]);

        // Lowering the bound prunes at once.
        set_policy(
            &mut conn,
            HistoryPolicy {
                max_entries: 1,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        assert_eq!(count(&conn), 1);
    }

    #[test]
    fn the_age_bound_removes_old_entries_on_record_and_at_startup() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let p = profile(&conn, "a");
        let now = now_ms();
        // Inserted directly so the 91-day-old row exists before any pruning runs.
        conn.execute(
            "INSERT INTO query_history (profile_id, profile_name, environment, query_id, \
             started_at_ms, duration_ms, outcome) VALUES (?1, 'a', 'local', 'q', ?2, 1, 'failed')",
            params![p, now - 91 * DAY_MS],
        )
        .unwrap();
        assert_eq!(enforce(&mut conn).unwrap(), 1, "90-day default");
        record(&conn, entry(&p, now - 89 * DAY_MS, "kept")).unwrap();
        record(&conn, entry(&p, now, "new")).unwrap();
        assert_eq!(count(&conn), 2);
        set_policy(
            &mut conn,
            HistoryPolicy {
                max_age_days: Some(30),
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        assert_eq!(count(&conn), 1);
        set_policy(
            &mut conn,
            HistoryPolicy {
                max_age_days: None,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        assert_eq!(policy(&conn).unwrap().max_age_days, None);
    }

    #[test]
    fn disabling_sql_retention_wipes_existing_text_and_stores_none() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let p = profile(&conn, "a");
        record(&conn, entry(&p, now_ms(), "SELECT 'secret-literal'")).unwrap();
        set_policy(
            &mut conn,
            HistoryPolicy {
                retain_sql: false,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        record(&conn, entry(&p, now_ms(), "SELECT 'other-literal'")).unwrap();
        let all = list(&conn, &HistoryQuery::default()).unwrap();
        assert_eq!(all.len(), 2, "entries stay, without SQL");
        assert!(all.iter().all(|e| e.sql.is_none()));
        let with_sql: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM query_history WHERE sql_text IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(with_sql, 0);
    }

    #[test]
    fn disabled_history_records_nothing() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let p = profile(&conn, "a");
        set_policy(
            &mut conn,
            HistoryPolicy {
                enabled: false,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        assert_eq!(
            record(&conn, entry(&p, now_ms(), "SELECT 1")).unwrap(),
            None
        );
        assert_eq!(count(&conn), 0);
    }

    #[test]
    fn search_matches_sql_and_profile_literally_and_pages() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let a = profile(&conn, "orders-db");
        let b = profile(&conn, "other");
        let now = now_ms();
        record(&conn, entry(&a, now, "SELECT * FROM users")).unwrap();
        record(&conn, entry(&b, now, "UPDATE t SET pct = '100%'")).unwrap();
        record(&conn, entry(&b, now, "SELECT 1000")).unwrap();
        let find = |s: &str| {
            list(
                &conn,
                &HistoryQuery {
                    search: Some(s.into()),
                    ..HistoryQuery::default()
                },
            )
            .unwrap()
            .len()
        };
        assert_eq!(find("users"), 1);
        assert_eq!(find("ORDERS"), 1, "profile name, case-insensitive");
        assert_eq!(find("0%"), 1, "% is literal");
        assert_eq!(find("_"), 0, "_ is literal");
        assert_eq!(find("  "), 3, "blank = everything");
        let first = list(
            &conn,
            &HistoryQuery {
                limit: Some(2),
                ..HistoryQuery::default()
            },
        )
        .unwrap();
        let next = list(
            &conn,
            &HistoryQuery {
                before_id: Some(first[1].id),
                ..HistoryQuery::default()
            },
        )
        .unwrap();
        assert_eq!((first.len(), next.len()), (2, 1));

        assert!(delete(&mut conn, first[0].id).unwrap());
        assert!(!delete(&mut conn, first[0].id).unwrap());
        assert_eq!(clear(&mut conn).unwrap(), 2);
        assert_eq!(count(&conn), 0);
    }

    #[test]
    fn deleting_a_profile_keeps_its_entries_unbound() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let p = profile(&conn, "gone");
        record(&conn, entry(&p, now_ms(), "SELECT 1")).unwrap();
        profiles::delete(&conn, &p).unwrap();
        let e = &list(&conn, &HistoryQuery::default()).unwrap()[0];
        assert_eq!(
            (e.profile_id.as_deref(), e.profile_name.as_str()),
            (None, "gone")
        );
    }

    #[test]
    fn invalid_policies_are_refused() {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.lock();
        let bad = HistoryPolicy {
            max_entries: 0,
            ..HistoryPolicy::default()
        };
        assert_eq!(
            set_policy(&mut conn, bad).unwrap_err().reason,
            Some("maxEntries")
        );
        let bad = HistoryPolicy {
            max_age_days: Some(0),
            ..HistoryPolicy::default()
        };
        assert_eq!(
            set_policy(&mut conn, bad).unwrap_err().reason,
            Some("maxAgeDays")
        );
        assert_eq!(policy(&conn).unwrap(), HistoryPolicy::default());
    }

    /// The database file and its WAL, as raw bytes.
    fn file_bytes(path: &std::path::Path) -> Vec<u8> {
        let mut bytes = std::fs::read(path).unwrap();
        let wal = path.with_extension("sqlite3-wal");
        if let Ok(more) = std::fs::read(wal) {
            bytes.extend(more);
        }
        bytes
    }

    fn contains(haystack: &[u8], needle: &str) -> bool {
        haystack
            .windows(needle.len())
            .any(|w| w == needle.as_bytes())
    }

    #[test]
    fn no_sql_survives_in_the_file_after_retention_off_delete_or_clear() {
        let dir = std::env::temp_dir().join(format!("threshold-history-{}", uuid::Uuid::new_v4()));
        let path = dir.join("threshold.sqlite3");
        let db = Db::open(&path).unwrap();
        let mut conn = db.lock();
        let p = profile(&conn, "a");
        for marker in [
            "MARKER-retain-7f3a",
            "MARKER-delete-7f3a",
            "MARKER-clear-7f3a",
        ] {
            record(&conn, entry(&p, now_ms(), &format!("SELECT '{marker}'"))).unwrap();
        }
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
        assert!(
            contains(&file_bytes(&path), "MARKER-retain-7f3a"),
            "the probe works"
        );

        set_policy(
            &mut conn,
            HistoryPolicy {
                retain_sql: false,
                ..HistoryPolicy::default()
            },
        )
        .unwrap();
        let bytes = file_bytes(&path);
        for marker in [
            "MARKER-retain-7f3a",
            "MARKER-delete-7f3a",
            "MARKER-clear-7f3a",
        ] {
            assert!(!contains(&bytes, marker), "{marker} left in the file");
        }

        // Deleting and clearing entries recorded with retention back on.
        set_policy(&mut conn, HistoryPolicy::default()).unwrap();
        record(&conn, entry(&p, now_ms(), "SELECT 'MARKER-one-9c1d'")).unwrap();
        record(&conn, entry(&p, now_ms(), "SELECT 'MARKER-two-9c1d'")).unwrap();
        let newest = list(&conn, &HistoryQuery::default()).unwrap()[0].id;
        delete(&mut conn, newest).unwrap();
        assert!(!contains(&file_bytes(&path), "MARKER-two-9c1d"));
        clear(&mut conn).unwrap();
        assert!(!contains(&file_bytes(&path), "MARKER-one-9c1d"));
        drop(conn);
        drop(db);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
