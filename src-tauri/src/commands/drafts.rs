//! Query tab drafts from the WebView (B12, D021). Validation lives in
//! `persistence::drafts`; SQL text is never logged.

use tauri::State;

use crate::errors::AppError;
use crate::persistence::AppDb;
use crate::persistence::drafts::{self, Draft, DraftInput};

#[tauri::command]
pub async fn drafts_list(db: State<'_, AppDb>) -> Result<Vec<Draft>, AppError> {
    db.get()?.run(|conn| drafts::list(conn)).await
}

#[tauri::command]
pub async fn draft_save(db: State<'_, AppDb>, draft: DraftInput) -> Result<Draft, AppError> {
    db.get()?.run(move |conn| drafts::save(conn, draft)).await
}

#[tauri::command]
pub async fn draft_delete(db: State<'_, AppDb>, tab_id: String) -> Result<bool, AppError> {
    db.get()?
        .run(move |conn| drafts::delete(conn, &tab_id))
        .await
}
