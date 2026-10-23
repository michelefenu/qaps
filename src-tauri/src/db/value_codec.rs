//! Lossless tagged value representation (TECHNICAL_ARCHITECTURE §5 "Preserve values").
//!
//! Every MySQL value is decoded into a [`CellValue`] that keeps the server's exact
//! representation. Display formatting happens in the frontend and never feeds back
//! into copy/export values.

use std::fmt::Write as _;

use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::{Column, Value};
use serde::Serialize;

/// Largest integer a JavaScript `number` holds exactly (`Number.MAX_SAFE_INTEGER`).
pub const JS_MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// Bytes of a binary value that travel to the frontend as a hex preview.
pub const BINARY_PREVIEW_BYTES: usize = 32;

/// MySQL's `binary` character set id: marks BLOB/BINARY/VARBINARY columns.
const BINARY_CHARSET: u16 = 63;

/// Maximum fractional-second precision MySQL supports.
const MAX_FSP: u8 = 6;

/// One decoded cell. Serialised as `{"t": "<tag>", "v": <payload>}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
// Tests read the shared CSV vectors (`csv-vectors.json`, B28).
#[cfg_attr(test, derive(serde::Deserialize))]
#[serde(tag = "t", content = "v", rename_all = "camelCase")]
pub enum CellValue {
    Null,
    /// Integer within ±[`JS_MAX_SAFE_INTEGER`].
    Int(i64),
    /// Integer outside the JS safe range, as decimal text.
    BigIntStr(String),
    /// DECIMAL/NUMERIC exactly as the server sent it (scale preserved, e.g. `1.10`).
    Decimal(String),
    /// FLOAT/DOUBLE as text (server text in the text protocol).
    Float(String),
    Text(String),
    /// `YYYY-MM-DD`.
    Date(String),
    /// DATETIME/TIMESTAMP as `YYYY-MM-DD HH:MM:SS[.ffffff]`; `precision` is the column's fsp.
    DateTime {
        raw: String,
        precision: u8,
    },
    /// TIME as `[-]HHH:MM:SS[.ffffff]`, hours may exceed 24.
    Time {
        raw: String,
        precision: u8,
    },
    /// BIT(n) as a string of `n` binary digits, most significant first.
    Bit(String),
    /// JSON text exactly as the server serialised it.
    Json(String),
    /// Binary value: total length plus a hex preview of the first [`BINARY_PREVIEW_BYTES`].
    Binary {
        len: usize,
        preview: String,
    },
    /// Text or JSON too long for a row batch: the first bytes (on a char boundary) and the
    /// full length in bytes. Produced by the IPC layer, never by [`decode`]; the full value
    /// is fetched separately for copy/export (B15).
    Truncated {
        bytes: usize,
        preview: String,
    },
}

/// How a column's values are decoded; derived once per result set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ColumnKind {
    Integer,
    Decimal,
    Float,
    Date,
    DateTime,
    Time,
    Year,
    Bit,
    Json,
    Text,
    Binary,
}

/// Column metadata sent to the frontend ahead of the first row batch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub table: String,
    pub schema: String,
    /// Server type name, e.g. `DECIMAL`, `DATETIME`, `BLOB`.
    pub db_type: &'static str,
    pub kind: ColumnKind,
    pub unsigned: bool,
    pub nullable: bool,
    /// Scale for DECIMAL, fsp for temporal types (server-reported).
    pub decimals: u8,
    /// Server-reported display length (bits for BIT).
    pub length: u32,
}

impl ColumnInfo {
    pub fn from_column(column: &Column) -> Self {
        let flags = column.flags();
        let binary_charset = column.character_set() == BINARY_CHARSET;
        Self {
            name: column.name_str().into_owned(),
            table: column.table_str().into_owned(),
            schema: column.schema_str().into_owned(),
            db_type: db_type_name(column.column_type(), binary_charset),
            kind: column_kind(column.column_type(), binary_charset),
            unsigned: flags.contains(ColumnFlags::UNSIGNED_FLAG),
            nullable: !flags.contains(ColumnFlags::NOT_NULL_FLAG),
            decimals: column.decimals(),
            length: column.column_length(),
        }
    }

    fn fsp(&self) -> u8 {
        self.decimals.min(MAX_FSP)
    }
}

fn column_kind(column_type: ColumnType, binary_charset: bool) -> ColumnKind {
    use ColumnType::*;
    match column_type {
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG
        | MYSQL_TYPE_LONGLONG => ColumnKind::Integer,
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => ColumnKind::Decimal,
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => ColumnKind::Float,
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => ColumnKind::Date,
        MYSQL_TYPE_DATETIME
        | MYSQL_TYPE_DATETIME2
        | MYSQL_TYPE_TIMESTAMP
        | MYSQL_TYPE_TIMESTAMP2 => ColumnKind::DateTime,
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => ColumnKind::Time,
        MYSQL_TYPE_YEAR => ColumnKind::Year,
        MYSQL_TYPE_BIT => ColumnKind::Bit,
        MYSQL_TYPE_JSON => ColumnKind::Json,
        MYSQL_TYPE_GEOMETRY | MYSQL_TYPE_VECTOR => ColumnKind::Binary,
        _ if binary_charset => ColumnKind::Binary,
        _ => ColumnKind::Text,
    }
}

fn db_type_name(column_type: ColumnType, binary_charset: bool) -> &'static str {
    use ColumnType::*;
    match column_type {
        MYSQL_TYPE_TINY => "TINYINT",
        MYSQL_TYPE_SHORT => "SMALLINT",
        MYSQL_TYPE_INT24 => "MEDIUMINT",
        MYSQL_TYPE_LONG => "INT",
        MYSQL_TYPE_LONGLONG => "BIGINT",
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => "DECIMAL",
        MYSQL_TYPE_FLOAT => "FLOAT",
        MYSQL_TYPE_DOUBLE => "DOUBLE",
        MYSQL_TYPE_NULL => "NULL",
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => "DATE",
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => "DATETIME",
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => "TIMESTAMP",
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => "TIME",
        MYSQL_TYPE_YEAR => "YEAR",
        MYSQL_TYPE_BIT => "BIT",
        MYSQL_TYPE_JSON => "JSON",
        MYSQL_TYPE_ENUM => "ENUM",
        MYSQL_TYPE_SET => "SET",
        MYSQL_TYPE_GEOMETRY => "GEOMETRY",
        MYSQL_TYPE_VECTOR => "VECTOR",
        MYSQL_TYPE_TINY_BLOB | MYSQL_TYPE_MEDIUM_BLOB | MYSQL_TYPE_LONG_BLOB | MYSQL_TYPE_BLOB => {
            if binary_charset {
                "BLOB"
            } else {
                "TEXT"
            }
        }
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING => {
            if binary_charset {
                "VARBINARY"
            } else {
                "VARCHAR"
            }
        }
        MYSQL_TYPE_STRING => {
            if binary_charset {
                "BINARY"
            } else {
                "CHAR"
            }
        }
        _ => "UNKNOWN",
    }
}

/// Decodes one value. Works for both the text protocol (everything arrives as
/// `Value::Bytes`) and the binary protocol (typed variants).
pub fn decode(value: Value, column: &ColumnInfo) -> CellValue {
    match (column.kind, value) {
        (_, Value::NULL) => CellValue::Null,

        (ColumnKind::Integer | ColumnKind::Year, Value::Bytes(bytes)) => int_from_text(bytes),
        (_, Value::Int(n)) => int_cell(i128::from(n)),
        (_, Value::UInt(n)) => int_cell(i128::from(n)),

        (ColumnKind::Decimal, Value::Bytes(bytes)) => text_or_binary(bytes, CellValue::Decimal),
        (ColumnKind::Float, Value::Bytes(bytes)) => text_or_binary(bytes, CellValue::Float),
        (_, Value::Float(f)) => CellValue::Float(float_text(format!("{f:?}"))),
        (_, Value::Double(d)) => CellValue::Float(float_text(format!("{d:?}"))),

        (ColumnKind::Date, Value::Bytes(bytes)) => text_or_binary(bytes, CellValue::Date),
        (ColumnKind::DateTime, Value::Bytes(bytes)) => {
            let precision = column.fsp();
            text_or_binary(bytes, |raw| CellValue::DateTime { raw, precision })
        }
        (ColumnKind::Time, Value::Bytes(bytes)) => {
            let precision = column.fsp();
            text_or_binary(bytes, |raw| CellValue::Time { raw, precision })
        }
        (ColumnKind::Date, Value::Date(y, m, d, ..)) => {
            CellValue::Date(format!("{y:04}-{m:02}-{d:02}"))
        }
        (_, Value::Date(y, mo, d, h, mi, s, us)) => {
            let precision = column.fsp();
            let mut raw = format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}");
            push_fraction(&mut raw, us, precision);
            CellValue::DateTime { raw, precision }
        }
        (_, Value::Time(negative, days, h, mi, s, us)) => {
            let precision = column.fsp();
            let hours = u64::from(days) * 24 + u64::from(h);
            let sign = if negative { "-" } else { "" };
            let mut raw = format!("{sign}{hours:02}:{mi:02}:{s:02}");
            push_fraction(&mut raw, us, precision);
            CellValue::Time { raw, precision }
        }

        (ColumnKind::Bit, Value::Bytes(bytes)) => CellValue::Bit(bit_string(&bytes, column.length)),
        (ColumnKind::Json, Value::Bytes(bytes)) => text_or_binary(bytes, CellValue::Json),
        (ColumnKind::Binary, Value::Bytes(bytes)) => binary(&bytes),
        (ColumnKind::Text, Value::Bytes(bytes)) => text_or_binary(bytes, CellValue::Text),
    }
}

/// Decodes a full row in column order.
pub fn decode_row(values: Vec<Value>, columns: &[ColumnInfo]) -> Vec<CellValue> {
    values
        .into_iter()
        .zip(columns)
        .map(|(value, column)| decode(value, column))
        .collect()
}

/// Like [`decode_row`], but binary values (and any non-UTF-8 bytes) are kept in full
/// rather than as a preview: for writing a result to a file (B28).
pub fn decode_row_full(values: Vec<Value>, columns: &[ColumnInfo]) -> Vec<CellValue> {
    values
        .into_iter()
        .zip(columns)
        .map(|(value, column)| match value {
            Value::Bytes(bytes)
                if column.kind == ColumnKind::Binary || std::str::from_utf8(&bytes).is_err() =>
            {
                CellValue::Binary {
                    len: bytes.len(),
                    preview: hex(&bytes),
                }
            }
            value => decode(value, column),
        })
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02X}");
    }
    out
}

fn int_cell(n: i128) -> CellValue {
    if n.unsigned_abs() <= JS_MAX_SAFE_INTEGER as u128 {
        // Within ±2^53-1, so it fits i64.
        CellValue::Int(n as i64)
    } else {
        CellValue::BigIntStr(n.to_string())
    }
}

/// Integer columns in the text protocol: parse to choose Int vs BigIntStr, but keep the
/// server's text for big values. Unparseable text is returned as-is rather than guessed.
fn int_from_text(bytes: Vec<u8>) -> CellValue {
    match std::str::from_utf8(&bytes)
        .ok()
        .and_then(|s| s.parse::<i128>().ok())
    {
        Some(n) if n.unsigned_abs() <= JS_MAX_SAFE_INTEGER as u128 => CellValue::Int(n as i64),
        Some(_) => text_or_binary(bytes, CellValue::BigIntStr),
        None => text_or_binary(bytes, CellValue::Text),
    }
}

/// UTF-8 text goes through `wrap`; anything else is kept as binary so no byte is lost.
fn text_or_binary(bytes: Vec<u8>, wrap: impl FnOnce(String) -> CellValue) -> CellValue {
    match String::from_utf8(bytes) {
        Ok(text) => wrap(text),
        Err(err) => binary(err.as_bytes()),
    }
}

fn binary(bytes: &[u8]) -> CellValue {
    let shown = &bytes[..bytes.len().min(BINARY_PREVIEW_BYTES)];
    let mut preview = String::with_capacity(shown.len() * 2);
    for byte in shown {
        let _ = write!(preview, "{byte:02X}");
    }
    CellValue::Binary {
        len: bytes.len(),
        preview,
    }
}

/// BIT(n) arrives big-endian in ceil(n/8) bytes; render exactly `n` digits.
fn bit_string(bytes: &[u8], bit_len: u32) -> String {
    let mut all = String::with_capacity(bytes.len() * 8);
    for byte in bytes {
        let _ = write!(all, "{byte:08b}");
    }
    let keep = (bit_len as usize).clamp(1, all.len().max(1));
    all.split_off(all.len().saturating_sub(keep))
}

/// Binary-protocol floats: Rust's shortest round-trip form, without the `.0` suffix the
/// server never prints (`3.0` -> `3`, `1e-300` stays). Exactly re-parses to the same value.
fn float_text(mut debug: String) -> String {
    if let Some(stripped) = debug.strip_suffix(".0") {
        debug.truncate(stripped.len());
    }
    debug
}

fn push_fraction(out: &mut String, micros: u32, precision: u8) {
    if precision > 0 {
        let digits = format!("{micros:06}");
        out.push('.');
        out.push_str(&digits[..usize::from(precision)]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(column_type: ColumnType) -> Column {
        Column::new(column_type).with_character_set(255)
    }

    fn info(column: Column) -> ColumnInfo {
        ColumnInfo::from_column(&column)
    }

    fn bytes(s: &str) -> Value {
        Value::Bytes(s.as_bytes().to_vec())
    }

    #[test]
    fn null_is_distinct_from_empty_text() {
        let c = info(col(ColumnType::MYSQL_TYPE_VAR_STRING));
        assert_eq!(decode(Value::NULL, &c), CellValue::Null);
        assert_eq!(decode(bytes(""), &c), CellValue::Text(String::new()));
    }

    #[test]
    fn integers_switch_to_strings_outside_js_safe_range() {
        let c = info(col(ColumnType::MYSQL_TYPE_LONGLONG));
        assert_eq!(
            decode(bytes("9007199254740991"), &c),
            CellValue::Int(JS_MAX_SAFE_INTEGER)
        );
        assert_eq!(
            decode(bytes("-9007199254740991"), &c),
            CellValue::Int(-JS_MAX_SAFE_INTEGER)
        );
        assert_eq!(
            decode(bytes("9007199254740992"), &c),
            CellValue::BigIntStr("9007199254740992".into())
        );
        assert_eq!(
            decode(Value::UInt(u64::MAX), &c),
            CellValue::BigIntStr("18446744073709551615".into())
        );
        assert_eq!(
            decode(Value::Int(i64::MIN), &c),
            CellValue::BigIntStr("-9223372036854775808".into())
        );
        assert_eq!(decode(Value::Int(-1), &c), CellValue::Int(-1));
    }

    #[test]
    fn decimal_keeps_scale_and_digits() {
        let c = info(col(ColumnType::MYSQL_TYPE_NEWDECIMAL).with_decimals(2));
        assert_eq!(decode(bytes("1.10"), &c), CellValue::Decimal("1.10".into()));
        let big = "99999999999999999999999999999999999.999999999999999999999999999999";
        assert_eq!(decode(bytes(big), &c), CellValue::Decimal(big.into()));
    }

    #[test]
    fn binary_protocol_datetime_respects_precision() {
        let c6 = info(col(ColumnType::MYSQL_TYPE_DATETIME).with_decimals(6));
        assert_eq!(
            decode(Value::Date(2024, 2, 29, 23, 59, 59, 123_456), &c6),
            CellValue::DateTime {
                raw: "2024-02-29 23:59:59.123456".into(),
                precision: 6
            }
        );
        let c0 = info(col(ColumnType::MYSQL_TYPE_DATETIME));
        assert_eq!(
            decode(Value::Date(2024, 1, 1, 12, 0, 0, 0), &c0),
            CellValue::DateTime {
                raw: "2024-01-01 12:00:00".into(),
                precision: 0
            }
        );
        let c3 = info(col(ColumnType::MYSQL_TYPE_TIMESTAMP).with_decimals(3));
        assert_eq!(
            decode(Value::Date(1970, 1, 1, 0, 0, 1, 500_000), &c3),
            CellValue::DateTime {
                raw: "1970-01-01 00:00:01.500".into(),
                precision: 3
            }
        );
        let d = info(col(ColumnType::MYSQL_TYPE_DATE));
        assert_eq!(
            decode(Value::Date(1000, 1, 1, 0, 0, 0, 0), &d),
            CellValue::Date("1000-01-01".into())
        );
    }

    #[test]
    fn binary_protocol_time_folds_days_into_hours() {
        let c = info(col(ColumnType::MYSQL_TYPE_TIME).with_decimals(6));
        assert_eq!(
            decode(Value::Time(true, 34, 22, 59, 59, 0), &c),
            CellValue::Time {
                raw: "-838:59:59.000000".into(),
                precision: 6
            }
        );
        assert_eq!(
            decode(Value::Time(false, 0, 0, 0, 0, 500_000), &c),
            CellValue::Time {
                raw: "00:00:00.500000".into(),
                precision: 6
            }
        );
    }

    #[test]
    fn text_protocol_temporal_values_pass_through() {
        let c = info(col(ColumnType::MYSQL_TYPE_DATETIME).with_decimals(6));
        assert_eq!(
            decode(bytes("1000-01-01 00:00:00.000001"), &c),
            CellValue::DateTime {
                raw: "1000-01-01 00:00:00.000001".into(),
                precision: 6
            }
        );
    }

    #[test]
    fn bit_renders_declared_width() {
        let c = info(
            col(ColumnType::MYSQL_TYPE_BIT)
                .with_column_length(10)
                .with_character_set(63),
        );
        assert_eq!(
            decode(Value::Bytes(vec![0x02, 0x81]), &c),
            CellValue::Bit("1010000001".into())
        );
        assert_eq!(
            decode(Value::Bytes(vec![0, 0]), &c),
            CellValue::Bit("0000000000".into())
        );
    }

    #[test]
    fn blobs_carry_length_and_bounded_preview() {
        let c = info(col(ColumnType::MYSQL_TYPE_BLOB).with_character_set(BINARY_CHARSET));
        assert_eq!(c.db_type, "BLOB");
        assert_eq!(
            decode(Value::Bytes(vec![0x00, 0xFF, 0x10]), &c),
            CellValue::Binary {
                len: 3,
                preview: "00FF10".into()
            }
        );
        match decode(Value::Bytes(vec![0xAB; 1000]), &c) {
            CellValue::Binary { len, preview } => {
                assert_eq!(len, 1000);
                assert_eq!(preview.len(), BINARY_PREVIEW_BYTES * 2);
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(
            decode(Value::Bytes(vec![]), &c),
            CellValue::Binary {
                len: 0,
                preview: String::new()
            }
        );
    }

    #[test]
    fn invalid_utf8_in_text_column_is_not_lossy() {
        let c = info(col(ColumnType::MYSQL_TYPE_VAR_STRING));
        assert_eq!(
            decode(Value::Bytes(vec![0x66, 0xFF]), &c),
            CellValue::Binary {
                len: 2,
                preview: "66FF".into()
            }
        );
    }

    #[test]
    fn binary_protocol_floats_use_shortest_form() {
        let c = info(col(ColumnType::MYSQL_TYPE_DOUBLE));
        assert_eq!(
            decode(Value::Double(1e-300), &c),
            CellValue::Float("1e-300".into())
        );
        assert_eq!(decode(Value::Double(3.0), &c), CellValue::Float("3".into()));
        assert_eq!(
            decode(Value::Double(0.1 + 0.2), &c),
            CellValue::Float("0.30000000000000004".into())
        );
        assert_eq!(
            decode(Value::Float(1.1), &c),
            CellValue::Float("1.1".into())
        );
    }

    #[test]
    fn serialises_as_tagged_json() {
        let json = |v: &CellValue| serde_json::to_string(v).unwrap();
        assert_eq!(json(&CellValue::Null), r#"{"t":"null"}"#);
        assert_eq!(json(&CellValue::Int(7)), r#"{"t":"int","v":7}"#);
        assert_eq!(
            json(&CellValue::BigIntStr("1".into())),
            r#"{"t":"bigIntStr","v":"1"}"#
        );
        assert_eq!(
            json(&CellValue::DateTime {
                raw: "2024-01-01 00:00:00".into(),
                precision: 0
            }),
            r#"{"t":"dateTime","v":{"raw":"2024-01-01 00:00:00","precision":0}}"#
        );
        assert_eq!(
            json(&CellValue::Binary {
                len: 1,
                preview: "00".into()
            }),
            r#"{"t":"binary","v":{"len":1,"preview":"00"}}"#
        );
    }
}
