//! Schema metadata for the explorer (B11), read from `information_schema` on a
//! dedicated per-profile metadata connection, never on a query tab's session
//! (TECHNICAL_ARCHITECTURE §4).
//!
//! Lists are bounded: past `MAX_ITEMS` the result is cut and flagged `truncated`, so a
//! server with huge catalogues cannot exhaust memory or the tree.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mysql_async::Conn;
use mysql_async::prelude::Queryable;
use serde::Serialize;

use super::connection_manager::{self, ServerFacts, Session, SessionOp};
use crate::errors::{AppError, ErrorContext, Phase};
use crate::persistence::profiles::ProfileInput;
use crate::secrets::Secret;

/// Upper bound per list (schemas, tables of a schema, columns of a table).
pub const MAX_ITEMS: usize = 5_000;
/// Upper bound for one metadata query; `information_schema` can be slow on big servers.
pub const QUERY_LIMIT: Duration = Duration::from_secs(30);

const SYSTEM_SCHEMAS: [&str; 4] = ["information_schema", "mysql", "performance_schema", "sys"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing<T> {
    pub items: Vec<T>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaInfo {
    pub name: String,
    /// Server-internal schema (information_schema, mysql, performance_schema, sys).
    pub system: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TableKind {
    Table,
    View,
    SystemView,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub name: String,
    pub kind: TableKind,
    pub engine: Option<String>,
    pub comment: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub name: String,
    /// Full type as the server reports it, e.g. `decimal(10,2) unsigned`.
    pub column_type: String,
    pub nullable: bool,
    /// `PRI`, `UNI`, `MUL` or empty.
    pub key: String,
    /// Default expression text; `None` when there is no default (distinct from `'NULL'`).
    pub default: Option<String>,
    pub extra: String,
}

fn bounded<T>(mut items: Vec<T>) -> Listing<T> {
    let truncated = items.len() > MAX_ITEMS;
    items.truncate(MAX_ITEMS);
    Listing { items, truncated }
}

// The queries fetch MAX_ITEMS + 1 rows to detect truncation; these are bounded
// metadata lists, not user result sets.
const LIMIT: usize = MAX_ITEMS + 1;

pub async fn schemas(conn: &mut Conn) -> Result<Listing<SchemaInfo>, mysql_async::Error> {
    let names: Vec<String> = conn
        .exec(
            "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME LIMIT ?",
            (LIMIT as u64,),
        )
        .await?;
    Ok(bounded(
        names
            .into_iter()
            .map(|name| SchemaInfo {
                system: SYSTEM_SCHEMAS.contains(&name.to_lowercase().as_str()),
                name,
            })
            .collect(),
    ))
}

pub async fn tables(
    conn: &mut Conn,
    schema: &str,
) -> Result<Listing<TableInfo>, mysql_async::Error> {
    let rows: Vec<(String, String, Option<String>, Option<String>)> = conn
        .exec(
            "SELECT TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_COMMENT FROM information_schema.TABLES \
             WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME LIMIT ?",
            (schema, LIMIT as u64),
        )
        .await?;
    Ok(bounded(
        rows.into_iter()
            .map(|(name, kind, engine, comment)| TableInfo {
                name,
                kind: match kind.as_str() {
                    "VIEW" => TableKind::View,
                    "SYSTEM VIEW" => TableKind::SystemView,
                    _ => TableKind::Table,
                },
                engine,
                comment: comment.unwrap_or_default(),
            })
            .collect(),
    ))
}

pub async fn columns(
    conn: &mut Conn,
    schema: &str,
    table: &str,
) -> Result<Listing<ColumnMeta>, mysql_async::Error> {
    let rows: Vec<(String, String, String, String, Option<String>, String)> = conn
        .exec(
            "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA \
             FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? \
             ORDER BY ORDINAL_POSITION LIMIT ?",
            (schema, table, LIMIT as u64),
        )
        .await?;
    Ok(bounded(
        rows.into_iter()
            .map(
                |(name, column_type, nullable, key, default, extra)| ColumnMeta {
                    name,
                    column_type,
                    nullable: nullable == "YES",
                    key,
                    default,
                    extra,
                },
            )
            .collect(),
    ))
}

/// Per-profile metadata sessions (Tauri state). Opened on demand; a broken one is
/// replaced on the next request (metadata reads are the app's own, never user SQL).
#[derive(Default)]
pub struct Explorer {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl Explorer {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Session>>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Opens (or reuses) the metadata connection for a profile.
    pub async fn open(
        &self,
        profile_id: &str,
        profile: &ProfileInput,
        password: Option<&Secret>,
    ) -> Result<ServerFacts, AppError> {
        // Bind first: the map guard must not live across an await.
        let existing = self.lock().get(profile_id).cloned();
        if let Some(existing) = existing
            && existing.is_usable().await
        {
            return Ok(existing.facts.clone());
        }
        let (conn, facts, _) = connection_manager::connect(profile, password).await?;
        let session = Arc::new(Session::new(profile_id, conn, facts.clone()));
        let replaced = self.lock().insert(profile_id.to_owned(), session);
        if let Some(old) = replaced {
            old.close().await;
        }
        Ok(facts)
    }

    pub async fn close(&self, profile_id: &str) -> bool {
        let session = self.lock().remove(profile_id);
        match session {
            Some(s) => {
                s.close().await;
                true
            }
            None => false,
        }
    }

    /// Runs a metadata read on the profile's metadata session.
    pub async fn read<T>(
        &self,
        profile_id: &str,
        op: impl for<'c> FnOnce(&'c mut Conn) -> SessionOp<'c, T>,
    ) -> Result<T, AppError> {
        let session = self.lock().get(profile_id).cloned().ok_or_else(|| {
            let mut e = AppError::validation("profile", "This connection is not open");
            e.reason = Some("not_connected");
            e
        })?;
        let ctx = ErrorContext {
            phase: Phase::Receive,
            statement_sent: false,
        };
        session.run(ctx, Some(QUERY_LIMIT), op).await
    }
}
