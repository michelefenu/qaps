//! B03 integration test: streams the `codec_values` seed table (dev/seed) and checks
//! exact round-trip of every special value over both the text and binary protocols.
//!
//! Needs the compose database and `THRESHOLD_TEST_MYSQL_URL`; it is skipped when the variable
//! is unset (see dev/docker-compose.yml).

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts};
use threshold_lib::db::query_executor::{RowSink, SinkClosed, stream_result, stream_text_query};
use threshold_lib::db::value_codec::{CellValue, ColumnInfo, ColumnKind};

/// Test-only sink that records what it receives (a real sink forwards batches).
#[derive(Default)]
struct Recorder {
    columns: Vec<Vec<ColumnInfo>>,
    rows: Vec<Vec<CellValue>>,
    ends: Vec<u64>,
}

impl RowSink for Recorder {
    async fn columns(&mut self, columns: &[ColumnInfo]) -> Result<(), SinkClosed> {
        self.columns.push(columns.to_vec());
        Ok(())
    }
    async fn row(&mut self, row: Vec<CellValue>) -> Result<(), SinkClosed> {
        self.rows.push(row);
        Ok(())
    }
    async fn result_end(
        &mut self,
        affected_rows: u64,
        _warnings: u16,
        _last_insert_id: Option<u64>,
    ) -> Result<(), SinkClosed> {
        self.ends.push(affected_rows);
        Ok(())
    }
}

async fn connect() -> Option<Conn> {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return None;
    };
    let opts = Opts::from_url(&url).expect("valid THRESHOLD_TEST_MYSQL_URL");
    Some(Conn::new(opts).await.expect("connect to test MySQL"))
}

const SELECT: &str = "SELECT id, dec_max, dec2, ubig, sbig, i32, dt6, dt0, ts6, t6, d, yr, f, dbl, \
                      bits, vc, txt, js, blb, en FROM codec_values";

fn s(v: &str) -> String {
    v.to_owned()
}

fn dt(raw: &str, precision: u8) -> CellValue {
    CellValue::DateTime {
        raw: s(raw),
        precision,
    }
}

fn time(raw: &str, precision: u8) -> CellValue {
    CellValue::Time {
        raw: s(raw),
        precision,
    }
}

/// MariaDB stores `JSON` as `LONGTEXT` with a validity check: it arrives as text and
/// keeps the literal as written (`2.50`), where MySQL normalises it (`2.5`; B23, D033).
fn json(mysql: &str, mariadb: &str, maria: bool) -> CellValue {
    if maria {
        CellValue::Text(s(mariadb))
    } else {
        CellValue::Json(s(mysql))
    }
}

async fn is_mariadb(conn: &mut Conn) -> bool {
    use mysql_async::prelude::Queryable;
    let version: String = conn.query_first("SELECT VERSION()").await.unwrap().unwrap();
    version.contains("MariaDB")
}

fn expected_rows(maria: bool) -> Vec<Vec<CellValue>> {
    use CellValue::*;
    let long_text = format!("{}🪨", "ab".repeat(100_000));
    vec![
        vec![
            Int(1),
            Decimal(s(
                "99999999999999999999999999999999999.999999999999999999999999999999",
            )),
            Decimal(s("1.10")),
            BigIntStr(s("18446744073709551615")),
            BigIntStr(s("-9223372036854775808")),
            Int(2_147_483_647),
            dt("2024-02-29 23:59:59.123456", 6),
            dt("2024-01-01 12:00:00", 0),
            dt("2038-01-19 03:14:07.999999", 6),
            time("-838:59:59.000000", 6),
            Date(s("9999-12-31")),
            Int(2155),
            Float(s("3.14")),
            Float(s("2.718281828459045")),
            Bit(s("1010000001")),
            Text(String::new()),
            Text(long_text),
            json(
                r#"{"a": [1, 2.5, "x"], "n": null}"#,
                r#"{"a": [1, 2.50, "x"], "n": null}"#,
                maria,
            ),
            Binary {
                len: 7,
                preview: s("00FF10DEADBEEF"),
            },
            Text(s("b")),
        ],
        std::iter::once(Int(2))
            .chain(std::iter::repeat_n(Null, 19))
            .collect(),
        vec![
            Int(3),
            Decimal(s("-0.000000000000000000000000000001")),
            Decimal(s("0.00")),
            Int(9_007_199_254_740_991),
            BigIntStr(s("9007199254740992")),
            Int(-1),
            dt("1000-01-01 00:00:00.000001", 6),
            dt("1000-01-01 00:00:00", 0),
            dt("1970-01-01 00:00:01.000000", 6),
            time("00:00:00.500000", 6),
            Date(s("1000-01-01")),
            Int(1901),
            Float(s("0")),
            Float(s("1e-300")),
            Bit(s("0000000000")),
            Text(s("Grüße 🪨 日本")),
            Text(String::new()),
            json(r#""str""#, r#""str""#, maria),
            Binary {
                len: 0,
                preview: String::new(),
            },
            Text(s("a")),
        ],
    ]
}

fn assert_rows(actual: &[Vec<CellValue>], maria: bool) {
    let expected = expected_rows(maria);
    assert_eq!(actual.len(), expected.len(), "row count");
    for (row_idx, (got, want)) in actual.iter().zip(&expected).enumerate() {
        assert_eq!(got.len(), want.len(), "column count in row {row_idx}");
        for (col_idx, (g, w)) in got.iter().zip(want).enumerate() {
            assert_eq!(g, w, "row {row_idx} column {col_idx}");
        }
    }
}

#[tokio::test]
async fn text_protocol_round_trips_seed_values() {
    let Some(mut conn) = connect().await else {
        return;
    };
    let maria = is_mariadb(&mut conn).await;
    let mut sink = Recorder::default();
    stream_text_query(&mut conn, &format!("{SELECT} ORDER BY id"), &mut sink)
        .await
        .expect("query");

    assert_eq!(sink.columns.len(), 1, "one result set");
    let kinds: Vec<ColumnKind> = sink.columns[0].iter().map(|c| c.kind).collect();
    use ColumnKind::*;
    assert_eq!(
        kinds,
        [
            Integer,
            Decimal,
            Decimal,
            Integer,
            Integer,
            Integer,
            DateTime,
            DateTime,
            DateTime,
            Time,
            Date,
            Year,
            Float,
            Float,
            Bit,
            Text,
            Text,
            if maria { Text } else { Json },
            Binary,
            Text
        ]
    );
    let ubig = &sink.columns[0][3];
    assert!(ubig.unsigned && ubig.nullable && ubig.db_type == "BIGINT");
    assert_eq!(sink.columns[0][6].decimals, 6, "DATETIME(6) fsp");
    assert_eq!(sink.columns[0][18].db_type, "BLOB");
    assert_eq!(sink.columns[0][16].db_type, "TEXT");

    assert_rows(&sink.rows, maria);
    conn.disconnect().await.expect("disconnect");
}

#[tokio::test]
async fn binary_protocol_matches_text_protocol() {
    let Some(mut conn) = connect().await else {
        return;
    };
    let maria = is_mariadb(&mut conn).await;
    let mut sink = Recorder::default();
    let result = conn
        .exec_iter(format!("{SELECT} WHERE id >= ? ORDER BY id"), (0,))
        .await
        .expect("prepared query");
    stream_result(result, &mut sink).await.expect("stream");
    assert_rows(&sink.rows, maria);
    conn.disconnect().await.expect("disconnect");
}

#[tokio::test]
async fn streams_multiple_result_sets_and_rowless_statements() {
    let Some(mut conn) = connect().await else {
        return;
    };
    let mut sink = Recorder::default();
    stream_text_query(
        &mut conn,
        "SELECT 1 AS a; DO 0; SELECT 'x' AS b, NULL AS c, '' AS d",
        &mut sink,
    )
    .await
    .expect("multi-statement query");

    assert_eq!(sink.columns.len(), 3);
    assert!(sink.columns[1].is_empty(), "DO returns no columns");
    assert_eq!(sink.ends.len(), 3);
    assert_eq!(
        sink.rows,
        [
            vec![CellValue::Int(1)],
            vec![
                CellValue::Text(s("x")),
                CellValue::Null,
                CellValue::Text(String::new())
            ],
        ]
    );
    conn.disconnect().await.expect("disconnect");
}
