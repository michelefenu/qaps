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

/// One open export: a hidden partial file, moved over the target on commit.
pub struct Export {
    target: PathBuf,
    partial: PathBuf,
    /// `None` only while dropping: closed before the partial file is removed (Windows
    /// can't delete an open file).
    file: Option<BufWriter<tokio::fs::File>>,
    bytes: u64,
}

impl Export {
    fn file(&mut self) -> &mut BufWriter<tokio::fs::File> {
        self.file.as_mut().expect("open until dropped")
    }

    /// Appends `text`; returns the bytes written so far.
    pub async fn write(&mut self, text: &str) -> Result<u64, AppError> {
        self.file()
            .write_all(text.as_bytes())
            .await
            .map_err(io_error)?;
        self.bytes += text.len() as u64;
        Ok(self.bytes)
    }

    pub fn bytes(&self) -> u64 {
        self.bytes
    }

    /// The target's file name, for messages (not its directory).
    pub fn file_name(&self) -> String {
        self.target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    /// Flushes, syncs and moves the file into place; returns its size. On failure the
    /// partial file is removed.
    pub async fn commit(mut self) -> Result<u64, AppError> {
        let flushed = async {
            self.file().flush().await?;
            self.file().get_ref().sync_all().await?;
            tokio::fs::rename(&self.partial, &self.target).await
        }
        .await;
        match flushed {
            Ok(()) => Ok(self.bytes),
            Err(err) => {
                discard(self).await;
                Err(io_error(err))
            }
        }
    }

    /// Removes the partial file; the target is left as it was.
    pub async fn discard(self) {
        discard(self).await;
    }
}

/// However an export ends (committed, discarded, or dropped unused because its query
/// never ran), no partial file stays behind. After a commit the file was already renamed,
/// so this removal fails harmlessly.
impl Drop for Export {
    fn drop(&mut self) {
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.partial);
    }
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
                file: Some(BufWriter::new(file)),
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
        if let Err(err) = export.file().write_all(chunk.as_bytes()).await {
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
        let export = self.take(id).await.ok_or_else(unknown)?;
        if commit {
            export.commit().await
        } else {
            export.discard().await;
            Ok(0)
        }
    }

    /// Hands the open export over, e.g. to a query that writes its rows into it (B28).
    pub async fn take(&self, id: &str) -> Option<Export> {
        self.open.lock().await.remove(id)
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
    // Dropping closes the file and removes it (`Drop for Export`).
    drop(export);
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

/// CSV text for a header line (B28): the same rules as the WebView's loaded-rows export
/// (`copy-export.ts`, D024), checked against the shared `csv-vectors.json`.
pub fn csv_header<'a>(names: impl IntoIterator<Item = &'a str>) -> String {
    let mut line = names
        .into_iter()
        .map(csv_quote)
        .collect::<Vec<_>>()
        .join(",");
    line.push_str("\r\n");
    line
}

/// CSV text for one row: NULL is an empty field, the empty string `""`, values exact.
pub fn csv_row(cells: &[crate::db::value_codec::CellValue]) -> String {
    let mut line = String::new();
    for (i, cell) in cells.iter().enumerate() {
        if i > 0 {
            line.push(',');
        }
        match raw(cell) {
            None => {}
            Some(v) if v.is_empty() => line.push_str("\"\""),
            Some(v) => line.push_str(&csv_quote(&v)),
        }
    }
    line.push_str("\r\n");
    line
}

/// The value as the server sent it (`cellRaw` in the WebView); `None` = SQL NULL.
fn raw(cell: &crate::db::value_codec::CellValue) -> Option<String> {
    use crate::db::value_codec::CellValue as C;
    Some(match cell {
        C::Null => return None,
        C::Int(n) => n.to_string(),
        C::BigIntStr(s)
        | C::Decimal(s)
        | C::Float(s)
        | C::Text(s)
        | C::Date(s)
        | C::Bit(s)
        | C::Json(s) => s.clone(),
        C::DateTime { raw, .. } | C::Time { raw, .. } => raw.clone(),
        C::Binary { preview, .. } => format!("0x{preview}"),
        C::Truncated { preview, .. } => preview.clone(),
    })
}

/// Quotes a field holding a separator, quote, line break, or edge whitespace (as JS
/// `trim()` sees it, so both writers agree byte for byte).
fn csv_quote(value: &str) -> String {
    let edge = value.starts_with(js_whitespace) || value.ends_with(js_whitespace);
    if edge || value.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

/// ECMAScript WhiteSpace and LineTerminator (what `String.prototype.trim` removes).
fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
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
    fn csv_matches_the_shared_vectors_byte_for_byte() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!(
            "../../src/app/features/results-grid/csv-vectors.json"
        ))
        .unwrap();
        for case in vectors["rows"].as_array().unwrap() {
            let cells: Vec<crate::db::value_codec::CellValue> =
                serde_json::from_value(case["cells"].clone()).unwrap();
            assert_eq!(csv_row(&cells), case["line"].as_str().unwrap(), "{case}");
        }
        for case in vectors["headers"].as_array().unwrap() {
            let names: Vec<&str> = case["names"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_str().unwrap())
                .collect();
            assert_eq!(csv_header(names), case["line"].as_str().unwrap());
        }
    }

    #[test]
    fn suggested_names_are_plain_csv_file_names() {
        assert_eq!(suggested_file_name("query-1.sql"), "query-1.sql.csv");
        assert_eq!(suggested_file_name("../../etc/passwd"), "etcpasswd.csv");
        assert_eq!(suggested_file_name("  "), "results.csv");
        assert_eq!(suggested_file_name("Orders.CSV"), "Orders.CSV");
    }
}
