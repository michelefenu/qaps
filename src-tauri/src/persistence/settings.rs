//! Key/value app preferences (theme, layout, ...) stored as JSON (B09, D018).

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use super::now_ms;
use crate::errors::AppError;

pub const MAX_VALUE_BYTES: usize = 16 * 1024;

fn validate_key(key: &str) -> Result<(), AppError> {
    let mut chars = key.chars();
    let ok = key.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'));
    if ok {
        Ok(())
    } else {
        Err(AppError::validation("key", "Invalid setting key"))
    }
}

pub fn get_all(conn: &Connection) -> Result<Map<String, Value>, AppError> {
    let mut stmt = conn.prepare("SELECT key, value_json FROM settings ORDER BY key")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = Map::new();
    for row in rows {
        let (key, json) = row?;
        // Rows are written by `set` only, so they always parse; skip rather than fail.
        if let Ok(value) = serde_json::from_str(&json) {
            out.insert(key, value);
        }
    }
    Ok(out)
}

pub fn get(conn: &Connection, key: &str) -> Result<Option<Value>, AppError> {
    validate_key(key)?;
    let json: Option<String> = conn
        .query_row(
            "SELECT value_json FROM settings WHERE key = ?1",
            [key],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json.and_then(|j| serde_json::from_str(&j).ok()))
}

pub fn set(conn: &Connection, key: &str, value: &Value) -> Result<(), AppError> {
    validate_key(key)?;
    let json = value.to_string();
    if json.len() > MAX_VALUE_BYTES {
        return Err(AppError::validation("value", "Setting value is too large"));
    }
    conn.execute(
        "INSERT INTO settings (key, value_json, updated_at_ms) VALUES (?1, ?2, ?3) \
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        params![key, json, now_ms()],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, key: &str) -> Result<bool, AppError> {
    validate_key(key)?;
    Ok(conn.execute("DELETE FROM settings WHERE key = ?1", [key])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Db;
    use serde_json::json;

    #[test]
    fn set_get_overwrite_delete() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        assert_eq!(get(&conn, "ui.theme").unwrap(), None);
        set(&conn, "ui.theme", &json!("dark")).unwrap();
        set(&conn, "ui.layout", &json!({"sidebarWidth": 300})).unwrap();
        set(&conn, "ui.theme", &json!("light")).unwrap();
        assert_eq!(get(&conn, "ui.theme").unwrap(), Some(json!("light")));
        let all = get_all(&conn).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all["ui.layout"]["sidebarWidth"], 300);
        assert!(delete(&conn, "ui.theme").unwrap());
        assert!(!delete(&conn, "ui.theme").unwrap());
    }

    #[test]
    fn keys_and_sizes_are_validated() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        for bad in ["", "UI.theme", "1abc", "a b", &"a".repeat(65)] {
            assert!(set(&conn, bad, &json!(1)).is_err(), "{bad:?}");
        }
        let big = json!("x".repeat(MAX_VALUE_BYTES));
        assert_eq!(set(&conn, "big", &big).unwrap_err().reason, Some("value"));
    }
}
