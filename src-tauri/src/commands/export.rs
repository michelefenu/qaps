//! CSV export commands (B15, D024). `export_csv_begin` shows the save dialog itself,
//! so the only paths the WebView can write to are ones the user picked there.

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::AppError;
use crate::export::{Exports, suggested_file_name};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStarted {
    pub export_id: String,
    /// The chosen file's name (not its directory), for messages.
    pub file_name: String,
}

/// Asks where to save; `None` when the user cancels the dialog.
#[tauri::command]
pub async fn export_csv_begin(
    app: AppHandle,
    exports: State<'_, Exports>,
    suggested_name: String,
) -> Result<Option<ExportStarted>, AppError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Export loaded rows as CSV")
        .set_file_name(suggested_file_name(&suggested_name))
        .add_filter("CSV", &["csv"])
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    let Some(path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|_| AppError::validation("path", "Choose a local file for the export"))?;
    begin(&exports, path).await.map(Some)
}

/// Appends a chunk of CSV text; returns the bytes written so far.
#[tauri::command]
pub async fn export_write(
    exports: State<'_, Exports>,
    export_id: String,
    chunk: String,
) -> Result<u64, AppError> {
    exports
        .write(&export_id, &chunk)
        .await
        .inspect_err(|e| crate::logging::error("export_write", e))
}

/// Commits (`true`) or abandons the export; returns the file size on commit.
#[tauri::command]
pub async fn export_finish(
    exports: State<'_, Exports>,
    export_id: String,
    commit: bool,
) -> Result<u64, AppError> {
    let result = exports.finish(&export_id, commit).await;
    match &result {
        Ok(bytes) => tracing::info!(export_id, commit, bytes, "export finished"),
        Err(e) => crate::logging::error("export_finish", e),
    }
    result
}

/// Dev-only (`ipc-bench`): an export to a fixed path, for the e2e page without a dialog.
#[cfg(feature = "ipc-bench")]
#[tauri::command]
pub async fn export_csv_begin_at(
    exports: State<'_, Exports>,
    path: String,
) -> Result<Option<ExportStarted>, AppError> {
    begin(&exports, std::path::PathBuf::from(path))
        .await
        .map(Some)
}

async fn begin(exports: &Exports, path: std::path::PathBuf) -> Result<ExportStarted, AppError> {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let export_id = exports
        .begin(path)
        .await
        .inspect_err(|e| crate::logging::error("export_begin", e))?;
    // The path is the user's: not logged.
    tracing::info!(export_id, "export started");
    Ok(ExportStarted {
        export_id,
        file_name,
    })
}
