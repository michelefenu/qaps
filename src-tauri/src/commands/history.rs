//! Query history from the WebView (B16, D025). Entries are written by `query_start`
//! itself; the WebView only reads, deletes and sets the retention policy.

use tauri::State;

use crate::errors::AppError;
use crate::persistence::AppDb;
use crate::persistence::history::{self, HistoryEntry, HistoryPolicy, HistoryQuery};

#[tauri::command]
pub async fn history_list(
    db: State<'_, AppDb>,
    query: Option<HistoryQuery>,
) -> Result<Vec<HistoryEntry>, AppError> {
    let query = query.unwrap_or_default();
    db.get()?.run(move |conn| history::list(conn, &query)).await
}

#[tauri::command]
pub async fn history_delete(db: State<'_, AppDb>, id: i64) -> Result<bool, AppError> {
    db.get()?.run(move |conn| history::delete(conn, id)).await
}

/// Removes every entry; returns how many there were.
#[tauri::command]
pub async fn history_clear(db: State<'_, AppDb>) -> Result<usize, AppError> {
    let removed = db.get()?.run(history::clear).await?;
    tracing::info!(removed, "history cleared");
    Ok(removed)
}

#[tauri::command]
pub async fn history_policy_get(db: State<'_, AppDb>) -> Result<HistoryPolicy, AppError> {
    db.get()?.run(|conn| history::policy(conn)).await
}

/// Stores the policy and applies it at once (prunes, wipes SQL text when off).
#[tauri::command]
pub async fn history_policy_set(
    db: State<'_, AppDb>,
    policy: HistoryPolicy,
) -> Result<HistoryPolicy, AppError> {
    let policy = db
        .get()?
        .run(move |conn| history::set_policy(conn, policy))
        .await?;
    tracing::info!(
        enabled = policy.enabled,
        retain_sql = policy.retain_sql,
        max_entries = policy.max_entries,
        max_age_days = policy.max_age_days,
        "history policy set"
    );
    Ok(policy)
}
