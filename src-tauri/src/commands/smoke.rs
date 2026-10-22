//! Packaged-build smoke test (B20, D030). With `THRESHOLD_SMOKE_OUT=<file>` set, the
//! page checks itself once the workspace is up, the report is written to that file and
//! the app exits: 0 when every check passed, 1 otherwise. Without the variable both
//! commands do nothing, so release builds carry them safely (no `ipc-bench` feature
//! needed, which is the point: it tests the build users install).

use std::path::PathBuf;

use tauri::AppHandle;

pub const SMOKE_ENV: &str = "THRESHOLD_SMOKE_OUT";

fn target() -> Option<PathBuf> {
    std::env::var_os(SMOKE_ENV)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// `true` when the page should run its smoke checks.
#[tauri::command]
pub fn smoke_requested() -> bool {
    target().is_some()
}

/// Writes the page's report and exits. Ignored unless a smoke run was requested.
#[tauri::command]
pub fn smoke_report(app: AppHandle, report: serde_json::Value) {
    let Some(path) = target() else { return };
    let ok = report.get("ok").and_then(serde_json::Value::as_bool) == Some(true);
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    if std::fs::write(&path, text).is_err() {
        eprintln!("threshold smoke: cannot write {}", path.to_string_lossy());
        app.exit(2);
        return;
    }
    tracing::info!(ok, "smoke report written");
    app.exit(if ok { 0 } else { 1 });
}
