//! Deterministic synthetic result sets for the IPC benchmark (B05). No database involved.

use serde::Deserialize;

use crate::db::query_executor::{RowSink, SinkClosed};
use crate::db::value_codec::{CellValue, ColumnInfo, ColumnKind};

/// Shape of a generated result set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyntheticSpec {
    pub rows: u64,
    pub columns: u32,
    /// Upper bound for the variable-width text column, in characters.
    pub max_text: u32,
}

impl Default for SyntheticSpec {
    fn default() -> Self {
        Self {
            rows: 50_000,
            columns: 10,
            max_text: 200,
        }
    }
}

impl SyntheticSpec {
    pub fn sanitized(self) -> Self {
        Self {
            rows: self.rows.min(10_000_000),
            columns: self.columns.clamp(1, 500),
            max_text: self.max_text.min(1_000_000),
        }
    }
}

/// Column `i` cycles through this mix of kinds.
const PATTERN: [(&str, ColumnKind, &str); 8] = [
    ("id", ColumnKind::Integer, "BIGINT"),
    ("big", ColumnKind::Integer, "BIGINT"),
    ("amount", ColumnKind::Decimal, "DECIMAL"),
    ("code", ColumnKind::Text, "VARCHAR"),
    ("at", ColumnKind::DateTime, "DATETIME"),
    ("note", ColumnKind::Text, "TEXT"),
    ("maybe", ColumnKind::Integer, "INT"),
    ("doc", ColumnKind::Json, "JSON"),
];

pub fn columns(spec: &SyntheticSpec) -> Vec<ColumnInfo> {
    (0..spec.columns as usize)
        .map(|i| {
            let (name, kind, db_type) = PATTERN[i % PATTERN.len()];
            ColumnInfo {
                name: format!("{name}_{i}"),
                table: "synthetic".into(),
                schema: String::new(),
                db_type,
                kind,
                unsigned: false,
                nullable: true,
                decimals: if kind == ColumnKind::Decimal { 4 } else { 0 },
                length: 0,
            }
        })
        .collect()
}

/// xorshift64*: cheap, deterministic per row.
fn mix(mut x: u64) -> u64 {
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    x.wrapping_mul(0x2545_F491_4F6C_DD1D)
}

pub fn row(spec: &SyntheticSpec, index: u64) -> Vec<CellValue> {
    (0..spec.columns as usize)
        .map(|i| {
            let r = mix(index.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (i as u64 + 1));
            match i % PATTERN.len() {
                0 => CellValue::Int(index as i64),
                1 => CellValue::BigIntStr((u64::MAX - r % 1_000_000).to_string()),
                2 => CellValue::Decimal(format!("{}.{:04}", r % 1_000_000, r % 10_000)),
                3 => CellValue::Text(format!("C-{:08X}", r as u32)),
                4 => CellValue::DateTime {
                    raw: format!(
                        "2026-{:02}-{:02} {:02}:{:02}:{:02}.{:06}",
                        r % 12 + 1,
                        r % 28 + 1,
                        r % 24,
                        r % 60,
                        (r >> 8) % 60,
                        r % 1_000_000
                    ),
                    precision: 6,
                },
                5 => {
                    let len = if spec.max_text == 0 {
                        0
                    } else {
                        r % (u64::from(spec.max_text) + 1)
                    };
                    CellValue::Text("lorem ipsum ".chars().cycle().take(len as usize).collect())
                }
                6 if r.is_multiple_of(3) => CellValue::Null,
                6 => CellValue::Int((r % 100_000) as i64),
                _ => CellValue::Json(format!(r#"{{"k": {}, "tags": ["a", "b"]}}"#, r % 1000)),
            }
        })
        .collect()
}

/// Streams the whole synthetic result set into `sink` as one result set.
pub async fn run(spec: SyntheticSpec, sink: &mut impl RowSink) -> Result<(), SinkClosed> {
    sink.columns(&columns(&spec)).await?;
    for index in 0..spec.rows {
        sink.row(row(&spec, index)).await?;
    }
    sink.result_end(0, 0, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_are_deterministic_and_match_column_count() {
        let spec = SyntheticSpec {
            rows: 10,
            columns: 13,
            max_text: 50,
        };
        assert_eq!(columns(&spec).len(), 13);
        assert_eq!(row(&spec, 3), row(&spec, 3));
        assert_eq!(row(&spec, 3).len(), 13);
        assert_ne!(row(&spec, 3), row(&spec, 4));
    }
}
