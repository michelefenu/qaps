//! Preferences from the WebView (B09). Values are JSON; keys are validated in
//! `persistence::settings`.

use serde_json::{Map, Value};
use tauri::State;

use crate::errors::AppError;
use crate::persistence::{AppDb, settings};

#[tauri::command]
pub async fn settings_get_all(db: State<'_, AppDb>) -> Result<Map<String, Value>, AppError> {
    db.get()?.run(|conn| settings::get_all(conn)).await
}

#[tauri::command]
pub async fn settings_set(db: State<'_, AppDb>, key: String, value: Value) -> Result<(), AppError> {
    db.get()?
        .run(move |conn| settings::set(conn, &key, &value))
        .await
}
