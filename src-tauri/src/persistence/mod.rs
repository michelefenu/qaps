//! Local app state in SQLite: profiles, settings, drafts, history (TECHNICAL_ARCHITECTURE §2,
//! D018). Never secrets; see `secrets/` for passwords.
//!
//! All access is blocking. Tauri commands must call it through `spawn_blocking`
//! (`Db::run`), never on the UI/main thread.

pub mod drafts;
pub mod history;
pub mod profiles;
pub mod settings;

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags};

use crate::errors::{AppError, ErrorCategory, Phase};

/// File name inside the Tauri app-data directory.
pub const DB_FILE: &str = "threshold.sqlite3";

/// Ordered migrations; index + 1 is the schema version stored in `PRAGMA user_version`.
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_initial.sql"),
    include_str!("migrations/0002_drafts.sql"),
    include_str!("migrations/0003_history.sql"),
    include_str!("migrations/0004_draft_schema.sql"),
];

pub const SCHEMA_VERSION: u32 = MIGRATIONS.len() as u32;

/// Shared handle to the app-state database.
#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    /// Opens (or creates) the database file and migrates it to the current schema.
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| storage_error("create_dir", e))?;
        }
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::prepare(conn)
    }

    /// In-memory database (tests).
    pub fn open_in_memory() -> Result<Self, AppError> {
        Self::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut conn: Connection) -> Result<Self, AppError> {
        conn.pragma_update(None, "foreign_keys", true)?;
        // Deleted rows (history, drafts) are overwritten, not left in free pages (D025).
        conn.pragma_update(None, "secure_delete", true)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        migrate(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Runs `f` with the connection on the blocking thread pool.
    pub async fn run<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, AppError> + Send + 'static,
    {
        let db = self.clone();
        tauri::async_runtime::spawn_blocking(move || f(&mut db.lock()))
            .await
            .map_err(|e| AppError::internal(format!("storage task failed: {e}")))?
    }

    /// Direct access for blocking contexts (tests, startup).
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic mid-transaction rolls back in SQLite; the connection stays usable.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Applies pending migrations in one transaction each. Refuses databases written by a
/// newer version of the app rather than guessing.
pub fn migrate(conn: &mut Connection) -> Result<u32, AppError> {
    let current: u32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if current > SCHEMA_VERSION {
        let mut e =
            AppError::new(ErrorCategory::Storage, Phase::Persist).with_reason("newer_schema");
        e.summary = "The local data was written by a newer version of Threshold SQL".into();
        e.driver_message = Some(format!(
            "schema v{current}, this build knows v{SCHEMA_VERSION}"
        ));
        return Err(e);
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let version = index as u32 + 1;
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(SCHEMA_VERSION)
}

/// Tauri state: the opened database, or why it could not be opened. The app still
/// starts without it, and every storage command reports the stored error.
pub struct AppDb(Result<Db, AppError>);

impl AppDb {
    pub fn open_in(app_data_dir: &Path) -> Self {
        Self(Db::open(&app_data_dir.join(DB_FILE)))
    }

    pub fn get(&self) -> Result<Db, AppError> {
        self.0.clone()
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn storage_error(reason: &'static str, err: std::io::Error) -> AppError {
    let mut e = AppError::new(ErrorCategory::Storage, Phase::Persist).with_reason(reason);
    e.driver_message = Some(err.to_string());
    e
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        stmt.query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn fresh_database_is_migrated_to_the_current_version() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let v: u32 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let fk: bool = conn
            .pragma_query_value(None, "foreign_keys", |r| r.get(0))
            .unwrap();
        assert!(fk);
        for table in ["profiles", "settings", "query_history", "drafts"] {
            assert!(!columns(&conn, table).is_empty(), "{table} exists");
        }
    }

    #[test]
    fn migrating_twice_is_a_no_op() {
        let mut conn = Connection::open_in_memory().unwrap();
        assert_eq!(migrate(&mut conn).unwrap(), SCHEMA_VERSION);
        assert_eq!(migrate(&mut conn).unwrap(), SCHEMA_VERSION);
    }

    #[test]
    fn newer_schema_is_refused_not_downgraded() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        let err = migrate(&mut conn).unwrap_err();
        assert_eq!(
            (err.category, err.reason),
            (ErrorCategory::Storage, Some("newer_schema"))
        );
    }

    #[test]
    fn schema_has_no_secret_columns() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            )
            .unwrap();
        let tables: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        for table in tables {
            for column in columns(&conn, &table) {
                let c = column.to_lowercase();
                assert!(
                    !["password", "secret", "token", "credential"]
                        .iter()
                        .any(|w| c.contains(w))
                        || c == "password_storage",
                    "{table}.{column} looks like a secret"
                );
            }
        }
    }

    #[test]
    fn file_database_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join(DB_FILE);
        Db::open(&path).unwrap();
        let reopened = Db::open(&path).unwrap();
        let v: u32 = reopened
            .lock()
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }
}
