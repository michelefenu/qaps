//! Row-stream control from the WebView: credit acks and cancellation.

use tauri::State;

use crate::streaming::StreamRegistry;

/// Returns the credit for batch `seq`. `false` for unknown streams or batches
/// (e.g. a late ack after the stream finished); never an error.
#[tauri::command]
pub fn stream_ack(registry: State<'_, StreamRegistry>, stream_id: u64, seq: u64) -> bool {
    registry.get(stream_id).is_some_and(|gate| gate.ack(seq))
}

/// Stops sending batches for `stream_id`. Database-side cancellation is separate (B14).
#[tauri::command]
pub fn stream_cancel(registry: State<'_, StreamRegistry>, stream_id: u64) -> bool {
    let known = registry.get(stream_id).is_some();
    registry.remove(stream_id);
    known
}
