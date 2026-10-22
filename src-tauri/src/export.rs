//! Loaded-row CSV export (B15, D024). The WebView produces the CSV text from the rows
//! it holds and sends it in chunks; Rust owns the file. The path only ever comes from
//! the save dialog shown by Rust, so the WebView has no filesystem or dialog
//! permission. Data goes to a hidden sibling file, renamed over the target on commit
//! and deleted on abort, so a failed export never leaves a half-written CSV.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use tokio::io::{AsyncWriteExt, BufWriter};
use tokio::sync::Mutex;

use crate::errors::{AppError, ErrorCategory, Phase};

/// Largest chunk accepted per write.
pub const MAX_CHUNK_BYTES: usize = 4 * 1024 * 1024;

struct Export {
    target: PathBuf,
    partial: PathBuf,
    file: BufWriter<tokio::fs::File>,
    bytes: u64,
}

/// Open exports by backend-generated id (Tauri state).
#[derive(Default)]
pub struct Exports {
    open: Mutex<HashMap<String, Export>>,
}

impl Exports {
    /// Starts an export to `target` (chosen by the user). Returns its id.
    pub async fn begin(&self, target: PathBuf) -> Result<String, AppError> {
        let partial = partial_path(&target)?;
        let file = tokio::fs::File::create(&partial).await.map_err(io_error)?;
        let id = uuid::Uuid::new_v4().to_string();
        self.open.lock().await.insert(
            id.clone(),
            Export {
                target,
                partial,
                file: BufWriter::new(file),
                bytes: 0,
            },
        );
        Ok(id)
    }

    /// Appends `chunk`. A failed write aborts the export (the partial file is removed).
    pub async fn write(&self, id: &str, chunk: &str) -> Result<u64, AppError> {
        if chunk.len() > MAX_CHUNK_BYTES {
            return Err(AppError::validation(
                "chunk",
                "Export chunk larger than 4 MiB",
            ));
        }
        let mut open = self.open.lock().await;
        let export = open.get_mut(id).ok_or_else(unknown)?;
        if let Err(err) = export.file.write_all(chunk.as_bytes()).await {
            if let Some(export) = open.remove(id) {
                discard(export).await;
            }
            return Err(io_error(err));
        }
        export.bytes += chunk.len() as u64;
        Ok(export.bytes)
    }

    /// Ends the export: `commit` flushes and moves the file into place and returns its
    /// size; otherwise the partial file is deleted and the target is left untouched.
    pub async fn finish(&self, id: &str, commit: bool) -> Result<u64, AppError> {
        let mut export = self.open.lock().await.remove(id).ok_or_else(unknown)?;
        if !commit {
            discard(export).await;
            return Ok(0);
        }
        let flushed = async {
            export.file.flush().await?;
            export.file.get_ref().sync_all().await?;
            tokio::fs::rename(&export.partial, &export.target).await
        }
        .await;
        if let Err(err) = flushed {
            discard(export).await;
            return Err(io_error(err));
        }
        Ok(export.bytes)
    }
}

/// `.name.csv.threshold-partial` next to the target, so the rename stays on one volume.
fn partial_path(target: &Path) -> Result<PathBuf, AppError> {
    let name = target
        .file_name()
        .ok_or_else(|| AppError::validation("path", "Choose a file name for the export"))?;
    let mut partial = std::ffi::OsString::from(".");
    partial.push(name);
    partial.push(".threshold-partial");
    Ok(target.with_file_name(partial))
}

async fn discard(export: Export) {
    drop(export.file);
    let _ = tokio::fs::remove_file(&export.partial).await;
}

fn unknown() -> AppError {
    AppError::validation("export", "This export is no longer open")
}

fn io_error(err: io::Error) -> AppError {
    let mut e = AppError::new(ErrorCategory::Storage, Phase::Persist).with_reason("export");
    e.summary = "The export file could not be written".into();
    e.driver_message = Some(err.to_string());
    e
}

/// A file name for the save dialog: no path separators or control characters.
pub fn suggested_file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .take(120)
        .collect();
    let clean = clean.trim().trim_start_matches('.');
    let stem = if clean.is_empty() { "results" } else { clean };
    if stem.to_ascii_lowercase().ends_with(".csv") {
        stem.to_owned()
    } else {
        format!("{stem}.csv")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("threshold-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn commit_moves_the_complete_file_into_place() {
        let d = dir();
        let target = d.join("out.csv");
        std::fs::write(&target, "old").unwrap();
        let exports = Exports::default();
        let id = exports.begin(target.clone()).await.unwrap();
        assert!(d.join(".out.csv.threshold-partial").exists());
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "old",
            "untouched until commit"
        );
        exports.write(&id, "a,b\r\n").await.unwrap();
        assert_eq!(exports.write(&id, "1,\"\"\r\n").await.unwrap(), 11);
        assert_eq!(exports.finish(&id, true).await.unwrap(), 11);
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "a,b\r\n1,\"\"\r\n"
        );
        assert!(!d.join(".out.csv.threshold-partial").exists());
        assert!(exports.write(&id, "x").await.is_err(), "closed");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[tokio::test]
    async fn abort_leaves_the_target_alone_and_removes_the_partial_file() {
        let d = dir();
        let target = d.join("keep.csv");
        std::fs::write(&target, "keep").unwrap();
        let exports = Exports::default();
        let id = exports.begin(target.clone()).await.unwrap();
        exports.write(&id, "half").await.unwrap();
        assert_eq!(exports.finish(&id, false).await.unwrap(), 0);
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[tokio::test]
    async fn oversized_chunks_and_unknown_ids_are_refused() {
        let exports = Exports::default();
        assert_eq!(
            exports.write("nope", "x").await.unwrap_err().reason,
            Some("export")
        );
        let d = dir();
        let id = exports.begin(d.join("big.csv")).await.unwrap();
        let big = "x".repeat(MAX_CHUNK_BYTES + 1);
        assert_eq!(
            exports.write(&id, &big).await.unwrap_err().reason,
            Some("chunk")
        );
        exports.finish(&id, false).await.unwrap();
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn suggested_names_are_plain_csv_file_names() {
        assert_eq!(suggested_file_name("query-1.sql"), "query-1.sql.csv");
        assert_eq!(suggested_file_name("../../etc/passwd"), "etcpasswd.csv");
        assert_eq!(suggested_file_name("  "), "results.csv");
        assert_eq!(suggested_file_name("Orders.CSV"), "Orders.CSV");
    }
}
