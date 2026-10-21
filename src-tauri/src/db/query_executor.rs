//! Streaming query execution. The full executor (state machine, IPC batching) is B13;
//! this holds the B03 streaming core: rows are decoded and handed off one at a time,
//! never collected into a result-set `Vec`.

use futures_util::TryStreamExt;
use mysql_async::prelude::{Protocol, Queryable};
use mysql_async::{Conn, QueryResult, Row};

use super::value_codec::{CellValue, ColumnInfo, decode_row};

/// Receives a query's output as it arrives. One query may produce several result sets.
pub trait RowSink {
    /// Start of a result set. Empty `columns` means a statement without rows (e.g. UPDATE).
    fn columns(&mut self, columns: &[ColumnInfo]);
    fn row(&mut self, row: Vec<CellValue>);
    /// End of the current result set.
    fn result_end(&mut self, affected_rows: u64, warnings: u16);
}

/// Runs `sql` with the text protocol and streams every result set into `sink`.
pub async fn stream_text_query(
    conn: &mut Conn,
    sql: &str,
    sink: &mut impl RowSink,
) -> mysql_async::Result<()> {
    let result = conn.query_iter(sql).await?;
    stream_result(result, sink).await
}

/// Streams all result sets of an already started query (text or binary protocol).
pub async fn stream_result<P: Protocol + Unpin>(
    mut result: QueryResult<'_, '_, P>,
    sink: &mut impl RowSink,
) -> mysql_async::Result<()> {
    while let Some(mut stream) = result.stream::<Row>().await? {
        let columns: Vec<ColumnInfo> = stream
            .columns_ref()
            .iter()
            .map(ColumnInfo::from_column)
            .collect();
        sink.columns(&columns);
        while let Some(row) = stream.try_next().await? {
            sink.row(decode_row(row.unwrap(), &columns));
        }
        let warnings = stream.ok_packet().map_or(0, |ok| ok.warnings());
        sink.result_end(stream.affected_rows(), warnings);
    }
    Ok(())
}
