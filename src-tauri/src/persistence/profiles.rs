//! Connection profile store (B09). Metadata only: the password is never part of a
//! profile; `password_storage` records where the secret is expected (D018).

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use super::now_ms;
use crate::errors::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Environment {
    Local,
    Development,
    Staging,
    Production,
}

/// TLS policy. Weaker modes are explicit choices; nothing downgrades automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TlsMode {
    VerifyIdentity,
    VerifyCa,
    Required,
    Disabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PasswordStorage {
    Keyring,
    Session,
    None,
}

/// Editable profile fields as sent by the WebView. Unknown fields (e.g. a `password`)
/// are rejected rather than silently dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    pub name: String,
    pub environment: Environment,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub default_schema: Option<String>,
    pub tls_mode: TlsMode,
    pub protected: bool,
    pub password_storage: PasswordStorage,
    pub connect_timeout_ms: u32,
    /// `None` = no execution deadline.
    pub query_timeout_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    #[serde(flatten)]
    pub fields: ProfileInput,
    pub sort_order: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

pub const CONNECT_TIMEOUT_MS: std::ops::RangeInclusive<u32> = 1_000..=300_000;
pub const QUERY_TIMEOUT_MS: std::ops::RangeInclusive<u32> = 1_000..=86_400_000;

/// Trims and checks input; returns the normalised value.
pub fn validate(mut p: ProfileInput) -> Result<ProfileInput, AppError> {
    p.name = p.name.trim().to_owned();
    p.host = p.host.trim().to_owned();
    p.default_schema = p
        .default_schema
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let printable = |s: &str| !s.chars().any(char::is_control);
    if p.name.is_empty() || p.name.chars().count() > 100 || !printable(&p.name) {
        return Err(AppError::validation(
            "name",
            "Name must be 1–100 printable characters",
        ));
    }
    if p.host.is_empty()
        || p.host.len() > 253
        || p.host.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(AppError::validation(
            "host",
            "Host must be a host name or IP address",
        ));
    }
    if p.port == 0 {
        return Err(AppError::validation(
            "port",
            "Port must be between 1 and 65535",
        ));
    }
    if p.username.is_empty() || p.username.chars().count() > 80 || !printable(&p.username) {
        return Err(AppError::validation(
            "username",
            "User must be 1–80 printable characters",
        ));
    }
    if p.default_schema
        .as_ref()
        .is_some_and(|s| s.chars().count() > 64 || !printable(s))
    {
        return Err(AppError::validation(
            "defaultSchema",
            "Schema names are at most 64 characters",
        ));
    }
    if !CONNECT_TIMEOUT_MS.contains(&p.connect_timeout_ms) {
        return Err(AppError::validation(
            "connectTimeoutMs",
            "Connect timeout must be 1–300 s",
        ));
    }
    if p.query_timeout_ms
        .is_some_and(|t| !QUERY_TIMEOUT_MS.contains(&t))
    {
        return Err(AppError::validation(
            "queryTimeoutMs",
            "Query timeout must be 1 s–24 h or none",
        ));
    }
    Ok(p)
}

const COLUMNS: &str = "id, name, environment, host, port, username, default_schema, tls_mode, \
    protected, password_storage, connect_timeout_ms, query_timeout_ms, sort_order, \
    created_at_ms, updated_at_ms";

pub fn list(conn: &Connection) -> Result<Vec<Profile>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM profiles ORDER BY sort_order, name COLLATE NOCASE"
    ))?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Profile>, AppError> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM profiles WHERE id = ?1"),
            [id],
            from_row,
        )
        .optional()?)
}

pub fn create(conn: &Connection, input: ProfileInput) -> Result<Profile, AppError> {
    let p = validate(input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM profiles",
        [],
        |r| r.get(0),
    )?;
    conn.execute(
        &format!("INSERT INTO profiles ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)"),
        params![
            id, p.name, enum_text(&p.environment), p.host, p.port, p.username, p.default_schema,
            enum_text(&p.tls_mode), p.protected, enum_text(&p.password_storage),
            p.connect_timeout_ms, p.query_timeout_ms, sort_order, now,
        ],
    )
    .map_err(unique_name)?;
    get(conn, &id)?.ok_or_else(|| AppError::internal("created profile not found"))
}

pub fn update(conn: &Connection, id: &str, input: ProfileInput) -> Result<Profile, AppError> {
    let p = validate(input)?;
    let changed = conn
        .execute(
            "UPDATE profiles SET name = ?2, environment = ?3, host = ?4, port = ?5, username = ?6, \
             default_schema = ?7, tls_mode = ?8, protected = ?9, password_storage = ?10, \
             connect_timeout_ms = ?11, query_timeout_ms = ?12, updated_at_ms = ?13 WHERE id = ?1",
            params![
                id,
                p.name,
                enum_text(&p.environment),
                p.host,
                p.port,
                p.username,
                p.default_schema,
                enum_text(&p.tls_mode),
                p.protected,
                enum_text(&p.password_storage),
                p.connect_timeout_ms,
                p.query_timeout_ms,
                now_ms(),
            ],
        )
        .map_err(unique_name)?;
    if changed == 0 {
        return Err(not_found());
    }
    get(conn, id)?.ok_or_else(not_found)
}

/// Deletes the profile row. Returns whether it existed. The caller removes the keyring
/// entry only after this succeeded (UX_SPEC §7).
pub fn delete(conn: &Connection, id: &str) -> Result<bool, AppError> {
    Ok(conn.execute("DELETE FROM profiles WHERE id = ?1", [id])? > 0)
}

fn not_found() -> AppError {
    AppError::validation("id", "This connection profile no longer exists")
}

fn unique_name(err: rusqlite::Error) -> AppError {
    match &err {
        rusqlite::Error::SqliteFailure(e, Some(msg))
            if e.code == rusqlite::ErrorCode::ConstraintViolation
                && msg.contains("profiles.name") =>
        {
            AppError::validation("name", "A connection profile with this name already exists")
        }
        _ => err.into(),
    }
}

/// Serde's snake_case name of a unit enum variant, as stored in the DB.
pub(crate) fn enum_text<T: Serialize>(v: &T) -> String {
    match serde_json::to_value(v) {
        Ok(serde_json::Value::String(s)) => s,
        _ => unreachable!("unit enum variants serialise to strings"),
    }
}

fn enum_from<T: serde::de::DeserializeOwned>(row: &Row, idx: usize) -> rusqlite::Result<T> {
    let text: String = row.get(idx)?;
    serde_json::from_value(serde_json::Value::String(text.clone())).map_err(|_| {
        rusqlite::Error::FromSqlConversionFailure(
            idx,
            rusqlite::types::Type::Text,
            format!("unknown value {text:?}").into(),
        )
    })
}

fn from_row(row: &Row) -> rusqlite::Result<Profile> {
    Ok(Profile {
        id: row.get(0)?,
        fields: ProfileInput {
            name: row.get(1)?,
            environment: enum_from(row, 2)?,
            host: row.get(3)?,
            port: row.get(4)?,
            username: row.get(5)?,
            default_schema: row.get(6)?,
            tls_mode: enum_from(row, 7)?,
            protected: row.get(8)?,
            password_storage: enum_from(row, 9)?,
            connect_timeout_ms: row.get(10)?,
            query_timeout_ms: row.get(11)?,
        },
        sort_order: row.get(12)?,
        created_at_ms: row.get(13)?,
        updated_at_ms: row.get(14)?,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::errors::ErrorCategory;
    use crate::persistence::Db;

    pub(crate) fn input(name: &str) -> ProfileInput {
        ProfileInput {
            name: name.into(),
            environment: Environment::Local,
            host: "127.0.0.1".into(),
            port: 3306,
            username: "app".into(),
            default_schema: Some("app_db".into()),
            tls_mode: TlsMode::VerifyIdentity,
            protected: false,
            password_storage: PasswordStorage::Keyring,
            connect_timeout_ms: 10_000,
            query_timeout_ms: Some(60_000),
        }
    }

    #[test]
    fn create_get_list_update_delete() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        let a = create(&conn, input("  local  ")).unwrap();
        assert_eq!(a.fields.name, "local", "trimmed");
        assert_eq!(a.id.len(), 36);
        let mut b_in = input("prod");
        b_in.environment = Environment::Production;
        b_in.protected = true;
        b_in.tls_mode = TlsMode::VerifyCa;
        b_in.query_timeout_ms = None;
        b_in.default_schema = Some("  ".into());
        let b = create(&conn, b_in).unwrap();
        assert_eq!(b.fields.default_schema, None, "blank schema becomes none");
        assert_eq!(
            get(&conn, &b.id).unwrap().unwrap(),
            b,
            "round-trips every field"
        );
        assert_eq!(
            list(&conn)
                .unwrap()
                .iter()
                .map(|p| p.fields.name.as_str())
                .collect::<Vec<_>>(),
            ["local", "prod"]
        );

        let mut changed = input("local renamed");
        changed.port = 3307;
        let updated = update(&conn, &a.id, changed).unwrap();
        assert_eq!(
            (updated.fields.port, updated.created_at_ms),
            (3307, a.created_at_ms)
        );
        assert!(updated.updated_at_ms >= a.updated_at_ms);

        assert!(delete(&conn, &a.id).unwrap());
        assert!(
            !delete(&conn, &a.id).unwrap(),
            "second delete reports nothing removed"
        );
        assert_eq!(list(&conn).unwrap().len(), 1);
        let err = update(&conn, &a.id, input("ghost")).unwrap_err();
        assert_eq!(
            (err.category, err.reason),
            (ErrorCategory::Validation, Some("id"))
        );
    }

    #[test]
    fn duplicate_names_are_a_validation_error() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.lock();
        create(&conn, input("Local")).unwrap();
        let err = create(&conn, input("local")).unwrap_err();
        assert_eq!(
            (err.category, err.reason),
            (ErrorCategory::Validation, Some("name"))
        );
    }

    #[test]
    fn invalid_input_is_rejected_with_the_field() {
        type Mutation = Box<dyn Fn(&mut ProfileInput)>;
        let cases: Vec<(Mutation, &str)> = vec![
            (Box::new(|p| p.name = "  ".into()), "name"),
            (Box::new(|p| p.host = "bad host".into()), "host"),
            (Box::new(|p| p.port = 0), "port"),
            (Box::new(|p| p.username = String::new()), "username"),
            (
                Box::new(|p| p.default_schema = Some("x".repeat(65))),
                "defaultSchema",
            ),
            (Box::new(|p| p.connect_timeout_ms = 10), "connectTimeoutMs"),
            (Box::new(|p| p.query_timeout_ms = Some(0)), "queryTimeoutMs"),
        ];
        for (mutate, field) in cases {
            let mut p = input("x");
            mutate(&mut p);
            assert_eq!(validate(p).unwrap_err().reason, Some(field));
        }
    }

    #[test]
    fn webview_cannot_smuggle_a_password_field() {
        let json = serde_json::json!({
            "name": "x", "environment": "local", "host": "h", "port": 3306, "username": "u",
            "defaultSchema": null, "tlsMode": "verify_identity", "protected": false,
            "passwordStorage": "keyring", "connectTimeoutMs": 10000, "queryTimeoutMs": null,
            "password": "hunter2"
        });
        let err = serde_json::from_value::<ProfileInput>(json).unwrap_err();
        assert!(
            err.to_string().contains("unknown field `password`"),
            "{err}"
        );
    }

    #[test]
    fn serialises_flat_camel_case_for_the_webview() {
        let db = Db::open_in_memory().unwrap();
        let p = create(&db.lock(), input("x")).unwrap();
        let json = serde_json::to_value(&p).unwrap();
        for key in [
            "id",
            "name",
            "tlsMode",
            "passwordStorage",
            "connectTimeoutMs",
            "queryTimeoutMs",
            "sortOrder",
            "createdAtMs",
        ] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
        assert_eq!(json["tlsMode"], "verify_identity");
    }
}
