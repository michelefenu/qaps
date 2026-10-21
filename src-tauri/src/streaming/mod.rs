//! Bounded row batches over a Tauri `Channel` with credit-based backpressure
//! (TECHNICAL_ARCHITECTURE §5, D009).
//!
//! A stream may have at most `credits` batches in flight. Each batch costs one credit
//! and the frontend returns it with `stream_ack` once the batch is rendered, so a slow
//! renderer pauses the producer instead of growing a queue.

#[cfg(feature = "ipc-bench")]
pub mod synthetic;

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tokio::sync::Semaphore;

use crate::db::query_executor::{RowSink, SinkClosed};
use crate::db::value_codec::{CellValue, ColumnInfo};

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

/// Messages on a stream channel, in order:
/// `started`, then per result set `columns`, `batch`*, `resultEnd`, then `finished` or `failed`.
#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StreamMessage {
    Started {
        stream_id: u64,
    },
    Columns {
        result_index: u32,
        columns: Vec<ColumnInfo>,
    },
    /// `rows` are pre-serialised `CellValue[]` arrays.
    Batch {
        seq: u64,
        rows: Vec<Box<RawValue>>,
    },
    ResultEnd {
        result_index: u32,
        affected_rows: u64,
        warnings: u16,
    },
    Finished {
        rows: u64,
        batches: u64,
        bytes: u64,
        elapsed_ms: u64,
    },
    /// Placeholder until the app error contract lands (B09).
    Failed {
        message: String,
    },
}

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

/// Where batches go: a Tauri channel in the app, a recorder in tests.
pub trait BatchOutput: Send {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed>;
}

impl BatchOutput for Channel<StreamMessage> {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        Channel::send(self, message).map_err(|_| SinkClosed)
    }
}

/// [`RowSink`] that batches rows and sends them under credit control.
pub struct ChannelSink<O: BatchOutput> {
    output: O,
    gate: Arc<CreditGate>,
    batcher: Batcher,
    next_seq: u64,
    result_index: u32,
    rows: u64,
    bytes: u64,
    started_at: Instant,
}

impl<O: BatchOutput> ChannelSink<O> {
    /// Sends `started` and returns the sink.
    pub fn start(
        stream_id: u64,
        output: O,
        gate: Arc<CreditGate>,
        limits: StreamLimits,
    ) -> Result<Self, SinkClosed> {
        output.send(StreamMessage::Started { stream_id })?;
        Ok(Self {
            output,
            gate,
            batcher: Batcher::new(limits),
            next_seq: 0,
            result_index: 0,
            rows: 0,
            bytes: 0,
            started_at: Instant::now(),
        })
    }

    /// Sends `finished` with the totals.
    pub fn finish(self) -> Result<(), SinkClosed> {
        self.output.send(StreamMessage::Finished {
            rows: self.rows,
            batches: self.next_seq,
            bytes: self.bytes,
            elapsed_ms: u64::try_from(self.started_at.elapsed().as_millis()).unwrap_or(u64::MAX),
        })
    }

    pub fn fail(self, message: String) {
        // The stream is over either way; a closed channel has nobody left to tell.
        let _ = self.output.send(StreamMessage::Failed { message });
    }

    async fn send_ready(&mut self) -> Result<(), SinkClosed> {
        while let Some(rows) = self.batcher.pop_ready() {
            let seq = self.next_seq;
            self.next_seq += 1;
            self.gate.acquire(seq).await?;
            self.output.send(StreamMessage::Batch { seq, rows })?;
        }
        Ok(())
    }
}

impl<O: BatchOutput> RowSink for ChannelSink<O> {
    async fn columns(&mut self, columns: &[ColumnInfo]) -> Result<(), SinkClosed> {
        self.output.send(StreamMessage::Columns {
            result_index: self.result_index,
            columns: columns.to_vec(),
        })
    }

    async fn row(&mut self, row: Vec<CellValue>) -> Result<(), SinkClosed> {
        let row: Vec<CellValue> = row.into_iter().map(bound_cell).collect();
        // Serialising plain data into a string cannot fail.
        let raw = serde_json::value::to_raw_value(&row).map_err(|_| SinkClosed)?;
        self.rows += 1;
        self.bytes += raw.get().len() as u64;
        self.batcher.push(raw);
        self.send_ready().await
    }

    async fn result_end(&mut self, affected_rows: u64, warnings: u16) -> Result<(), SinkClosed> {
        self.batcher.flush();
        self.send_ready().await?;
        self.output.send(StreamMessage::ResultEnd {
            result_index: self.result_index,
            affected_rows,
            warnings,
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

    #[tokio::test]
    async fn sink_emits_ordered_protocol_messages() {
        let out = Recorder::default();
        let gate = Arc::new(CreditGate::new(8));
        let mut sink =
            ChannelSink::start(9, out.clone(), Arc::clone(&gate), limits(2, 1 << 20)).unwrap();
        sink.columns(&[]).await.unwrap();
        for i in 0..3 {
            sink.row(vec![CellValue::Int(i)]).await.unwrap();
        }
        sink.result_end(0, 0).await.unwrap();
        sink.finish().unwrap();

        let messages = out.0.lock().unwrap().clone();
        assert_eq!(messages[0], r#"{"kind":"started","streamId":9}"#);
        assert_eq!(
            messages[1],
            r#"{"kind":"columns","resultIndex":0,"columns":[]}"#
        );
        assert_eq!(
            messages[2],
            r#"{"kind":"batch","seq":0,"rows":[[{"t":"int","v":0}],[{"t":"int","v":1}]]}"#
        );
        assert_eq!(
            messages[3],
            r#"{"kind":"batch","seq":1,"rows":[[{"t":"int","v":2}]]}"#
        );
        assert_eq!(
            messages[4],
            r#"{"kind":"resultEnd","resultIndex":0,"affectedRows":0,"warnings":0}"#
        );
        assert!(messages[5].starts_with(r#"{"kind":"finished","rows":3,"batches":2,"bytes":"#));
        assert_eq!(gate.in_flight(), 2, "no acks were sent");
    }
}
