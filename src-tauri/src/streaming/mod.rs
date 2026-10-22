//! Bounded row batches over a Tauri `Channel` with credit-based backpressure
//! (TECHNICAL_ARCHITECTURE §5, D009).
//!
//! A stream may have at most `credits` batches in flight. Each batch costs one credit
//! and the frontend returns it with `stream_ack` once the batch is rendered, so a slow
//! renderer pauses the producer instead of growing a queue.

#[cfg(feature = "ipc-bench")]
pub mod synthetic;

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tokio::sync::Semaphore;

use crate::db::query_executor::{RowSink, SinkClosed};
use crate::db::value_codec::{CellValue, ColumnInfo};
use crate::errors::AppError;

pub const DEFAULT_BATCH_ROWS: usize = 100;
pub const DEFAULT_BATCH_BYTES: usize = 64 * 1024;
/// 16 × 100 rows per frame when acks follow rendering (D010); ≤ 1 MiB in flight.
pub const DEFAULT_CREDITS: usize = 16;
/// Text/JSON cells longer than this travel as a [`CellValue::Truncated`] preview.
pub const MAX_CELL_BYTES: usize = 8 * 1024;

/// Batch and credit limits for one stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StreamLimits {
    pub batch_rows: usize,
    pub batch_bytes: usize,
    pub credits: usize,
}

impl Default for StreamLimits {
    fn default() -> Self {
        Self {
            batch_rows: DEFAULT_BATCH_ROWS,
            batch_bytes: DEFAULT_BATCH_BYTES,
            credits: DEFAULT_CREDITS,
        }
    }
}

impl StreamLimits {
    /// Clamps values from the WebView to sane bounds.
    pub fn sanitized(self) -> Self {
        Self {
            batch_rows: self.batch_rows.clamp(1, 10_000),
            batch_bytes: self.batch_bytes.clamp(1024, 4 * 1024 * 1024),
            credits: self.credits.clamp(1, 64),
        }
    }
}

/// Why a cancellation was requested.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CancelReason {
    /// The user pressed Stop.
    Stop,
    /// The profile's execution deadline expired.
    Deadline,
}

/// How a query ended (UX_SPEC §3 terminal states).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    /// The final server response arrived without error.
    Succeeded,
    /// The server or driver reported an authoritative failure.
    Failed,
    /// Stop was confirmed: the statement ended after KILL QUERY.
    Cancelled,
    /// The deadline expired; see `cancel` for whether the statement was stopped.
    TimedOut,
    /// The connection failed; the session cannot be used again.
    Disconnected,
    /// The connection was lost (or the cancel unconfirmed) after the statement was
    /// sent: it may or may not have run.
    OutcomeUnknown,
}

/// What happened to a cancellation request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CancelStatus {
    /// The statement ended within the grace period after KILL QUERY.
    Confirmed,
    /// KILL QUERY was accepted but the statement had not ended after the grace period.
    Unconfirmed,
    /// KILL QUERY could not be delivered; the statement ran on.
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelSummary {
    pub reason: CancelReason,
    pub status: CancelStatus,
    /// From the KILL request to the statement's end (confirmed only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    /// Why KILL QUERY could not be delivered (failed only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

/// One row of `SHOW WARNINGS`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerWarning {
    pub level: String,
    pub code: u32,
    pub message: String,
}

/// Messages on a stream channel, in order: `started`; per result set `columns`,
/// `batch`*, `resultEnd`; then `warnings` (if any) and exactly one `ended`.
/// `cancelRequested`/`cancelFailed` may arrive at any point before `ended`.
#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StreamMessage {
    /// The statement is being sent (`running`). `query_id` is unset for the IPC bench.
    Started {
        stream_id: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        query_id: Option<String>,
    },
    Columns {
        result_index: u32,
        columns: Vec<ColumnInfo>,
        elapsed_ms: u64,
    },
    /// `rows` are pre-serialised `CellValue[]` arrays; `rows_total` counts every row
    /// of the query so far, this batch included.
    Batch {
        seq: u64,
        rows: Vec<Box<RawValue>>,
        rows_total: u64,
    },
    ResultEnd {
        result_index: u32,
        affected_rows: u64,
        warnings: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        last_insert_id: Option<u64>,
        elapsed_ms: u64,
    },
    /// Up to [`MAX_WARNINGS`] rows of `SHOW WARNINGS` after the statement.
    Warnings {
        items: Vec<ServerWarning>,
        /// The server reported more warnings than listed.
        truncated: bool,
    },
    /// KILL QUERY was accepted; the statement may still be running.
    CancelRequested {
        reason: CancelReason,
        elapsed_ms: u64,
    },
    /// KILL QUERY could not be delivered; the statement is still running.
    CancelFailed {
        reason: CancelReason,
        error: AppError,
    },
    /// Terminal: sent once, only after the server's result (or the connection's
    /// failure) is known.
    Ended {
        outcome: Outcome,
        rows: u64,
        batches: u64,
        bytes: u64,
        elapsed_ms: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<AppError>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cancel: Option<CancelSummary>,
    },
}

/// Most `SHOW WARNINGS` rows forwarded per statement.
pub const MAX_WARNINGS: usize = 50;

/// Accumulates serialised rows into batches of at most `batch_rows` rows and, unless a
/// single row is larger, at most `batch_bytes` bytes.
pub struct Batcher {
    limits: StreamLimits,
    rows: Vec<Box<RawValue>>,
    bytes: usize,
    ready: VecDeque<Vec<Box<RawValue>>>,
}

impl Batcher {
    pub fn new(limits: StreamLimits) -> Self {
        Self {
            limits,
            rows: Vec::new(),
            bytes: 0,
            ready: VecDeque::new(),
        }
    }

    pub fn push(&mut self, row: Box<RawValue>) {
        // +1 for the separating comma in the JSON array.
        let size = row.get().len() + 1;
        if !self.rows.is_empty() && self.bytes + size > self.limits.batch_bytes {
            self.close();
        }
        self.rows.push(row);
        self.bytes += size;
        if self.rows.len() >= self.limits.batch_rows || self.bytes >= self.limits.batch_bytes {
            self.close();
        }
    }

    /// Closes the open batch, if any (end of a result set).
    pub fn flush(&mut self) {
        if !self.rows.is_empty() {
            self.close();
        }
    }

    pub fn pop_ready(&mut self) -> Option<Vec<Box<RawValue>>> {
        self.ready.pop_front()
    }

    fn close(&mut self) {
        self.ready.push_back(std::mem::take(&mut self.rows));
        self.bytes = 0;
    }
}

/// Text/JSON cells above [`MAX_CELL_BYTES`] become a bounded preview; other cells pass.
pub fn bound_cell(cell: CellValue) -> CellValue {
    match cell {
        CellValue::Text(s) | CellValue::Json(s) if s.len() > MAX_CELL_BYTES => {
            let mut end = MAX_CELL_BYTES;
            while !s.is_char_boundary(end) {
                end -= 1;
            }
            CellValue::Truncated {
                bytes: s.len(),
                preview: s[..end].to_owned(),
            }
        }
        other => other,
    }
}

/// In-flight batch accounting for one stream.
pub struct CreditGate {
    credits: Semaphore,
    in_flight: Mutex<BTreeSet<u64>>,
}

impl CreditGate {
    pub fn new(credits: usize) -> Self {
        Self {
            credits: Semaphore::new(credits),
            in_flight: Mutex::new(BTreeSet::new()),
        }
    }

    /// Waits for a free credit and marks `seq` in flight. Fails once the gate is closed.
    pub async fn acquire(&self, seq: u64) -> Result<(), SinkClosed> {
        self.credits
            .acquire()
            .await
            .map_err(|_| SinkClosed)?
            .forget();
        self.lock().insert(seq);
        Ok(())
    }

    /// Returns the credit for `seq`. Unknown or repeated acks are ignored so the
    /// WebView cannot inflate the credit count.
    pub fn ack(&self, seq: u64) -> bool {
        let known = self.lock().remove(&seq);
        if known {
            self.credits.add_permits(1);
        }
        known
    }

    pub fn in_flight(&self) -> usize {
        self.lock().len()
    }

    /// Stops the stream: pending and future `acquire` calls fail.
    pub fn close(&self) {
        self.credits.close();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeSet<u64>> {
        // The set holds plain integers, so a poisoned lock is still consistent.
        self.in_flight.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Live streams, keyed by backend-generated id. Managed as Tauri state.
#[derive(Default)]
pub struct StreamRegistry {
    next_id: AtomicU64,
    gates: Mutex<HashMap<u64, Arc<CreditGate>>>,
}

impl StreamRegistry {
    pub fn register(&self, credits: usize) -> (u64, Arc<CreditGate>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let gate = Arc::new(CreditGate::new(credits));
        self.lock().insert(id, Arc::clone(&gate));
        (id, gate)
    }

    pub fn get(&self, id: u64) -> Option<Arc<CreditGate>> {
        self.lock().get(&id).cloned()
    }

    pub fn remove(&self, id: u64) {
        if let Some(gate) = self.lock().remove(&id) {
            gate.close();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Arc<CreditGate>>> {
        self.gates.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Where batches go: a Tauri channel in the app, a recorder in tests. Clones share
/// the destination, so control messages can be sent while rows are streaming.
pub trait BatchOutput: Send + Clone {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed>;
}

impl BatchOutput for Channel<StreamMessage> {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        Channel::send(self, message).map_err(|_| SinkClosed)
    }
}

/// Switches a [`ChannelSink`] to drain mode from outside: after Stop or a deadline the
/// remaining rows are read from the server and dropped instead of sent, so the
/// statement's own end can still be observed (and a paused renderer cannot block it).
#[derive(Clone)]
pub struct Drain {
    flag: Arc<AtomicBool>,
    gate: Arc<CreditGate>,
}

impl Drain {
    pub fn start(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // Wakes a producer waiting for a credit; it then drops the batch.
        self.gate.close();
    }

    pub fn is_draining(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

/// [`RowSink`] that batches rows and sends them under credit control.
pub struct ChannelSink<O: BatchOutput> {
    output: O,
    gate: Arc<CreditGate>,
    drain: Drain,
    batcher: Batcher,
    next_seq: u64,
    result_index: u32,
    rows: u64,
    bytes: u64,
    warnings: u64,
    started_at: Instant,
    finished_ms: Option<u64>,
}

impl<O: BatchOutput> ChannelSink<O> {
    /// Sends `started` and returns the sink. Elapsed times count from here.
    pub fn start(
        stream_id: u64,
        query_id: Option<String>,
        output: O,
        gate: Arc<CreditGate>,
        limits: StreamLimits,
    ) -> Result<Self, SinkClosed> {
        output.send(StreamMessage::Started {
            stream_id,
            query_id,
        })?;
        let drain = Drain {
            flag: Arc::new(AtomicBool::new(false)),
            gate: Arc::clone(&gate),
        };
        Ok(Self {
            output,
            gate,
            drain,
            batcher: Batcher::new(limits),
            next_seq: 0,
            result_index: 0,
            rows: 0,
            bytes: 0,
            warnings: 0,
            started_at: Instant::now(),
            finished_ms: None,
        })
    }

    pub fn drain_handle(&self) -> Drain {
        self.drain.clone()
    }

    /// Monotonic time since `started`.
    pub fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.started_at.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Rows sent to the WebView so far.
    pub fn rows(&self) -> u64 {
        self.rows
    }

    /// Warnings reported by the server across all result sets.
    pub fn warnings(&self) -> u64 {
        self.warnings
    }

    /// Fixes the `ended` elapsed time now (the statement's end), so follow-up work such
    /// as reading warnings is not counted as query time.
    pub fn mark_finished(&mut self) {
        self.finished_ms.get_or_insert(self.elapsed_ms());
    }

    /// A handle on the same channel, for control messages (cancellation) sent while
    /// the sink itself is busy streaming.
    pub fn output(&self) -> O {
        self.output.clone()
    }

    /// Sends the terminal `ended` message with this stream's totals. A closed channel
    /// has nobody left to tell, so the send result is ignored.
    pub fn end(self, outcome: Outcome, error: Option<AppError>, cancel: Option<CancelSummary>) {
        let _ = self.output.send(StreamMessage::Ended {
            outcome,
            rows: self.rows,
            batches: self.next_seq,
            bytes: self.bytes,
            elapsed_ms: self.finished_ms.unwrap_or_else(|| self.elapsed_ms()),
            error,
            cancel,
        });
    }

    async fn send_ready(&mut self) -> Result<(), SinkClosed> {
        while let Some(rows) = self.batcher.pop_ready() {
            let seq = self.next_seq;
            match self.gate.acquire(seq).await {
                Ok(()) => {}
                Err(_) if self.drain.is_draining() => continue,
                Err(e) => return Err(e),
            }
            self.next_seq += 1;
            // Counted when sent, so totals match what the WebView received.
            self.rows += rows.len() as u64;
            self.bytes += rows.iter().map(|r| r.get().len() as u64).sum::<u64>();
            self.output.send(StreamMessage::Batch {
                seq,
                rows,
                rows_total: self.rows,
            })?;
        }
        Ok(())
    }
}

impl<O: BatchOutput> RowSink for ChannelSink<O> {
    async fn columns(&mut self, columns: &[ColumnInfo]) -> Result<(), SinkClosed> {
        self.output.send(StreamMessage::Columns {
            result_index: self.result_index,
            columns: columns.to_vec(),
            elapsed_ms: self.elapsed_ms(),
        })
    }

    async fn row(&mut self, row: Vec<CellValue>) -> Result<(), SinkClosed> {
        if self.drain.is_draining() {
            return Ok(());
        }
        let row: Vec<CellValue> = row.into_iter().map(bound_cell).collect();
        // Serialising plain data into a string cannot fail.
        let raw = serde_json::value::to_raw_value(&row).map_err(|_| SinkClosed)?;
        self.batcher.push(raw);
        self.send_ready().await
    }

    async fn result_end(
        &mut self,
        affected_rows: u64,
        warnings: u16,
        last_insert_id: Option<u64>,
    ) -> Result<(), SinkClosed> {
        self.batcher.flush();
        self.send_ready().await?;
        self.warnings += u64::from(warnings);
        self.output.send(StreamMessage::ResultEnd {
            result_index: self.result_index,
            affected_rows,
            warnings,
            last_insert_id,
            elapsed_ms: self.elapsed_ms(),
        })?;
        self.result_index += 1;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn raw(len: usize) -> Box<RawValue> {
        // A JSON string literal of exactly `len` bytes (including quotes).
        serde_json::value::to_raw_value(&"x".repeat(len - 2)).unwrap()
    }

    fn limits(batch_rows: usize, batch_bytes: usize) -> StreamLimits {
        StreamLimits {
            batch_rows,
            batch_bytes,
            credits: 2,
        }
    }

    fn drain(b: &mut Batcher) -> Vec<usize> {
        std::iter::from_fn(|| b.pop_ready())
            .map(|batch| batch.len())
            .collect()
    }

    #[test]
    fn batches_close_at_row_limit() {
        let mut b = Batcher::new(limits(3, 1 << 20));
        for _ in 0..7 {
            b.push(raw(10));
        }
        b.flush();
        assert_eq!(drain(&mut b), [3, 3, 1]);
    }

    #[test]
    fn batches_never_exceed_byte_budget_unless_one_row_does() {
        let mut b = Batcher::new(limits(100, 100));
        for _ in 0..5 {
            b.push(raw(39)); // 40 bytes with separator: two fit in 100
        }
        b.push(raw(500)); // oversized row travels alone
        b.push(raw(9));
        b.flush();
        assert_eq!(drain(&mut b), [2, 2, 1, 1, 1]);
    }

    #[test]
    fn long_text_is_bounded_on_a_char_boundary() {
        let long = format!("{}é", "a".repeat(MAX_CELL_BYTES - 1)); // é straddles the cap
        match bound_cell(CellValue::Text(long.clone())) {
            CellValue::Truncated { bytes, preview } => {
                assert_eq!(bytes, long.len());
                assert_eq!(preview.len(), MAX_CELL_BYTES - 1);
            }
            other => panic!("unexpected {other:?}"),
        }
        let short = CellValue::Text("a".repeat(MAX_CELL_BYTES));
        assert_eq!(bound_cell(short.clone()), short);
        let dec = CellValue::Decimal("1".repeat(MAX_CELL_BYTES + 1));
        assert_eq!(
            bound_cell(dec.clone()),
            dec,
            "only text and JSON are bounded"
        );
    }

    #[tokio::test]
    async fn producer_waits_for_acks_and_ignores_bogus_ones() {
        let gate = Arc::new(CreditGate::new(2));
        gate.acquire(0).await.unwrap();
        gate.acquire(1).await.unwrap();
        assert_eq!(gate.in_flight(), 2);

        let blocked = tokio::time::timeout(Duration::from_millis(30), gate.acquire(2)).await;
        assert!(blocked.is_err(), "third batch must wait for a credit");

        assert!(!gate.ack(7), "unknown seq");
        assert!(gate.ack(0));
        assert!(!gate.ack(0), "duplicate ack");
        gate.acquire(2).await.unwrap();
        assert_eq!(gate.in_flight(), 2);
    }

    #[tokio::test]
    async fn closing_the_gate_releases_a_waiting_producer() {
        let gate = Arc::new(CreditGate::new(1));
        gate.acquire(0).await.unwrap();
        let waiter = tokio::spawn({
            let gate = Arc::clone(&gate);
            async move { gate.acquire(1).await }
        });
        gate.close();
        assert_eq!(waiter.await.unwrap(), Err(SinkClosed));
    }

    #[derive(Default, Clone)]
    struct Recorder(Arc<Mutex<Vec<String>>>);

    impl BatchOutput for Recorder {
        fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
            self.0
                .lock()
                .unwrap()
                .push(serde_json::to_string(&message).unwrap());
            Ok(())
        }
    }

    /// Recorded messages as JSON, with timing fields removed.
    fn recorded(out: &Recorder) -> Vec<serde_json::Value> {
        out.0
            .lock()
            .unwrap()
            .iter()
            .map(|m| {
                let mut v: serde_json::Value = serde_json::from_str(m).unwrap();
                v.as_object_mut().unwrap().remove("elapsedMs");
                v
            })
            .collect()
    }

    #[tokio::test]
    async fn sink_emits_ordered_protocol_messages() {
        use serde_json::json;
        let out = Recorder::default();
        let gate = Arc::new(CreditGate::new(8));
        let mut sink = ChannelSink::start(
            9,
            Some("q-1".into()),
            out.clone(),
            Arc::clone(&gate),
            limits(2, 1 << 20),
        )
        .unwrap();
        sink.columns(&[]).await.unwrap();
        for i in 0..3 {
            sink.row(vec![CellValue::Int(i)]).await.unwrap();
        }
        sink.result_end(0, 1, Some(42)).await.unwrap();
        sink.end(Outcome::Succeeded, None, None);

        let messages = recorded(&out);
        assert_eq!(
            messages[0],
            json!({"kind": "started", "streamId": 9, "queryId": "q-1"})
        );
        assert_eq!(
            messages[1],
            json!({"kind": "columns", "resultIndex": 0, "columns": []})
        );
        assert_eq!(
            messages[2],
            json!({"kind": "batch", "seq": 0, "rowsTotal": 2,
                   "rows": [[{"t": "int", "v": 0}], [{"t": "int", "v": 1}]]})
        );
        assert_eq!(
            messages[3],
            json!({"kind": "batch", "seq": 1, "rowsTotal": 3, "rows": [[{"t": "int", "v": 2}]]})
        );
        assert_eq!(
            messages[4],
            json!({"kind": "resultEnd", "resultIndex": 0, "affectedRows": 0, "warnings": 1,
                   "lastInsertId": 42})
        );
        assert_eq!(messages[5]["kind"], "ended");
        assert_eq!(messages[5]["outcome"], "succeeded");
        assert_eq!(
            (
                messages[5]["rows"].as_u64(),
                messages[5]["batches"].as_u64()
            ),
            (Some(3), Some(2))
        );
        assert!(messages[5].get("error").is_none());
        assert_eq!(gate.in_flight(), 2, "no acks were sent");
    }

    #[tokio::test]
    async fn drain_drops_rows_and_frees_a_blocked_producer() {
        let out = Recorder::default();
        let gate = Arc::new(CreditGate::new(1));
        let mut sink =
            ChannelSink::start(1, None, out.clone(), Arc::clone(&gate), limits(1, 1 << 20))
                .unwrap();
        let drain = sink.drain_handle();
        sink.row(vec![CellValue::Int(0)]).await.unwrap();
        // The second batch waits for a credit that never comes...
        let blocked = tokio::spawn(async move {
            sink.row(vec![CellValue::Int(1)]).await.unwrap();
            sink.row(vec![CellValue::Int(2)]).await.unwrap();
            sink
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!blocked.is_finished());
        // ...until draining starts: it is dropped, and later rows are not sent.
        drain.start();
        let sink = blocked.await.unwrap();
        assert_eq!(sink.rows(), 1, "only the sent row counts");
        sink.end(Outcome::Cancelled, None, None);
        let kinds: Vec<_> = recorded(&out).iter().map(|m| m["kind"].clone()).collect();
        assert_eq!(kinds, ["started", "batch", "ended"]);
    }
}
