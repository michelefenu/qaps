//! Query tab drafts (B12, D021). A draft is written only when the user saves the tab
//! (Ctrl/Cmd+S) and removed when the tab is closed. SQL text is user data: it is
//! stored here on request and never logged.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use super::now_ms;
use crate::errors::AppError;

/// Largest draft accepted, in UTF-8 bytes.
pub const MAX_SQL_BYTES: usize = 1024 * 1024;
pub const MAX_TITLE_CHARS: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftInput {
    pub tab_id: String,
    pub title: String,
    pub profile_id: Option<String>,
    pub sql: String,
    pub position: u32,
    /// The tab's schema (B21); `None` = the profile's default.
    #[serde(default)]
    pub schema: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub tab_id: String,
    pub title: String,
    /// `None` when unbound, including after the bound profile was deleted.
    pub profile_id: Option<String>,
    pub sql: String,
    pub position: u32,
    pub schema: Option<String>,
    pub updated_at_ms: i64,
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<Draft> {
    Ok(Draft {
        tab_id: r.get(0)?,
        title: r.get(1)?,
        profile_id: r.get(2)?,
        sql: r.get(3)?,
        position: r.get(4)?,
        updated_at_ms: r.get(5)?,
        schema: r.get(6)?,
    })
}

const COLUMNS: &str = "tab_id, title, profile_id, sql_text, position, updated_at_ms, schema_name";

fn validate_tab_id(id: &str) -> Result<(), AppError> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| AppError::validation("tabId", "Invalid tab id"))
}

fn validate(input: &DraftInput) -> Result<(), AppError> {
    validate_tab_id(&input.tab_id)?;
    let title = input.title.trim();
    if title.is_empty()
        || title.chars().count() > MAX_TITLE_CHARS
        || title.chars().any(char::is_control)
    {
        return Err(AppError::validation("title", "Invalid tab title"));
    }
    if input
        .schema
        .as_ref()
        .is_some_and(|s| s.trim().is_empty() || s.chars().count() > 64)
    {
        return Err(AppError::validation("schema", "Not a valid schema name"));
    }
    if input.sql.len() > MAX_SQL_BYTES {
        return Err(AppError::validation(
            "sql",
            "The draft is larger than 1 MiB and was not saved",
        ));
    }
    Ok(())
}

/// Drafts in tab order.
pub fn list(conn: &Connection) -> Result<Vec<Draft>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM drafts ORDER BY position, updated_at_ms"
    ))?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Inserts or replaces the tab's draft. A profile id that no longer exists (deleted
/// while the tab was open) is stored as unbound rather than failing the save.
pub fn save(conn: &Connection, input: DraftInput) -> Result<Draft, AppError> {
    validate(&input)?;
    let profile_id = match input.profile_id {
        Some(id) => conn
            .query_row("SELECT id FROM profiles WHERE id = ?1", [&id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?,
        None => None,
    };
    let draft = Draft {
        tab_id: input.tab_id,
        title: input.title.trim().to_owned(),
        profile_id,
        sql: input.sql,
        position: input.position,
        schema: input.schema,
        updated_at_ms: now_ms(),
    };
    conn.execute(
        &format!(
            "INSERT INTO drafts ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
             ON CONFLICT (tab_id) DO UPDATE SET title = excluded.title, \
             profile_id = excluded.profile_id, sql_text = excluded.sql_text, \
             position = excluded.position, updated_at_ms = excluded.updated_at_ms, \
             schema_name = excluded.schema_name"
        ),
        params![
            draft.tab_id,
            draft.title,
            draft.profile_id,
            draft.sql,
            draft.position,
            draft.updated_at_ms,
            draft.schema
        ],
    )?;
    Ok(draft)
}

pub fn delete(conn: &Connection, tab_id: &str) -> Result<bool, AppError> {
    validate_tab_id(tab_id)?;
    Ok(conn.execute("DELETE FROM drafts WHERE tab_id = ?1", [tab_id])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::Db;
    use crate::persistence::profiles;

    fn input(tab_id: &str, sql: &str, position: u32) -> DraftInput {
        DraftInput {
            tab_id: tab_id.into(),
            title: "query-1.sql".into(),
            profile_id: None,
            sql: sql.into(),
            position,
            schema: None,
        }
    }

    const A: &str = "6f0c2c3e-6b1a-4f43-9d55-0b3f3c0e9a01";
    const B: &str = "6f0c2c3e-6b1a-4f43-9d55-0b3f3c0e9a02";

    #[test]
    fn save_overwrites_and_lists_in_tab_order() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        save(&conn, input(A, "SELECT 1", 1)).unwrap();
        save(&conn, input(B, "SELECT 2", 0)).unwrap();
        save(&conn, input(A, "SELECT 'é' -- ✓\n", 1)).unwrap();
        let all = list(&conn).unwrap();
        assert_eq!(
            all.iter()
                .map(|d| (d.tab_id.as_str(), d.sql.as_str()))
                .collect::<Vec<_>>(),
            [(B, "SELECT 2"), (A, "SELECT 'é' -- ✓\n")]
        );
        assert!(delete(&conn, A).unwrap());
        assert!(!delete(&conn, A).unwrap());
        assert_eq!(list(&conn).unwrap().len(), 1);
    }

    #[test]
    fn profile_binding_survives_until_the_profile_is_deleted() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let p = profiles::create(&conn, profiles::tests::input("local")).unwrap();
        let saved = save(
            &conn,
            DraftInput {
                profile_id: Some(p.id.clone()),
                ..input(A, "SELECT 1", 0)
            },
        )
        .unwrap();
        assert_eq!(saved.profile_id.as_deref(), Some(p.id.as_str()));
        profiles::delete(&conn, &p.id).unwrap();
        assert_eq!(list(&conn).unwrap()[0].profile_id, None);
        // A stale id is stored unbound instead of failing the save.
        let stale = save(
            &conn,
            DraftInput {
                profile_id: Some(p.id),
                ..input(A, "SELECT 1", 0)
            },
        )
        .unwrap();
        assert_eq!(stale.profile_id, None);
    }

    #[test]
    fn inputs_are_validated() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let reason = |i: DraftInput| save(&conn, i).unwrap_err().reason;
        assert_eq!(reason(input("q1", "", 0)), Some("tabId"));
        for title in ["", "  ", "a\nb", &"x".repeat(MAX_TITLE_CHARS + 1)] {
            let i = DraftInput {
                title: title.into(),
                ..input(A, "", 0)
            };
            assert_eq!(reason(i), Some("title"), "{title:?}");
        }
        assert_eq!(
            reason(input(A, &"x".repeat(MAX_SQL_BYTES + 1), 0)),
            Some("sql")
        );
        save(&conn, input(A, &"x".repeat(MAX_SQL_BYTES), 0)).unwrap();
        assert_eq!(delete(&conn, "../x").unwrap_err().reason, Some("tabId"));
    }

    #[test]
    fn the_tab_schema_round_trips_and_is_validated() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let saved = save(
            &conn,
            DraftInput {
                schema: Some("app_db".into()),
                ..input(A, "SELECT 1", 0)
            },
        )
        .unwrap();
        assert_eq!(saved.schema.as_deref(), Some("app_db"));
        assert_eq!(list(&conn).unwrap()[0].schema.as_deref(), Some("app_db"));
        let bad = DraftInput {
            schema: Some(" ".into()),
            ..input(B, "x", 1)
        };
        assert_eq!(save(&conn, bad).unwrap_err().reason, Some("schema"));
    }
}
