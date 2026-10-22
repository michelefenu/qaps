//! Query execution commands (B13, D022): `query_start` runs one statement on a tab's
//! session and streams it over a Channel; `query_cancel` asks for Stop. SQL text is
//! never logged.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use crate::db::cancellation::DEFAULT_CONFIRM_GRACE;
use crate::db::connection_manager::Sessions;
use crate::db::query_executor::{self, QueryRequest};
use crate::db::statement::single_statement;
use crate::errors::AppError;
use crate::persistence::profiles::enum_text;
use crate::persistence::{AppDb, history, now_ms, profiles};
use crate::streaming::{ChannelSink, StreamLimits, StreamMessage, StreamRegistry};

/// Largest statement accepted, in UTF-8 bytes (same cap as drafts).
pub const MAX_SQL_BYTES: usize = 1024 * 1024;

struct Running {
    session_id: String,
    stop: mpsc::Sender<()>,
}

/// Queries in progress by query id (Tauri state). One per session at a time.
#[derive(Default)]
pub struct Queries {
    map: Mutex<HashMap<String, Running>>,
}

impl Queries {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Running>> {
        self.map.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers a query unless its session already runs one.
    fn insert(&self, query_id: &str, running: Running) -> Result<(), AppError> {
        let mut map = self.lock();
        if map.values().any(|r| r.session_id == running.session_id) {
            return Err(AppError::validation(
                "session_busy",
                "A statement is already running in this tab",
            ));
        }
        map.insert(query_id.to_owned(), running);
        Ok(())
    }

    fn remove(&self, query_id: &str) {
        self.lock().remove(query_id);
    }

    /// Requests Stop. `false` when the query is unknown or already finished.
    pub fn stop(&self, query_id: &str) -> bool {
        // A full buffer means Stop requests are already pending; that is enough.
        self.lock()
            .get(query_id)
            .is_some_and(|r| r.stop.try_send(()).is_ok() || r.stop.capacity() == 0)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedQuery {
    pub query_id: String,
    pub stream_id: u64,
}

/// Starts one statement on `session_id` (which must belong to `profile_id`) and returns
/// at once; progress and the terminal `ended` message arrive on `on_event`. Rejects
/// anything but a single statement before touching the session, and refuses a protected
/// profile's statement unless the user confirmed this run (`confirmed`, UX_SPEC §7).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn query_start(
    app: AppHandle,
    db: State<'_, AppDb>,
    sessions: State<'_, Sessions>,
    queries: State<'_, Queries>,
    registry: State<'_, StreamRegistry>,
    session_id: String,
    profile_id: String,
    sql: String,
    confirmed: Option<bool>,
    limits: Option<StreamLimits>,
    on_event: Channel<StreamMessage>,
) -> Result<StartedQuery, AppError> {
    if sql.len() > MAX_SQL_BYTES {
        return Err(AppError::validation(
            "sql",
            "The statement is larger than 1 MiB",
        ));
    }
    let statement = single_statement(&sql)?.to_owned();
    let session = sessions.get(&session_id, Some(&profile_id))?;
    let profile = {
        let id = profile_id.clone();
        db.get()?
            .run(move |conn| profiles::get(conn, &id))
            .await?
            .ok_or_else(|| {
                AppError::validation("profile", "This connection profile no longer exists")
            })?
            .fields
    };
    check_confirmation(profile.protected, confirmed.unwrap_or(false))?;
    let deadline = profile
        .query_timeout_ms
        .map(|ms| Duration::from_millis(u64::from(ms)));

    let query_id = uuid::Uuid::new_v4().to_string();
    let (stop_tx, stop_rx) = mpsc::channel(4);
    queries.insert(
        &query_id,
        Running {
            session_id: session_id.clone(),
            stop: stop_tx,
        },
    )?;
    let limits = limits.unwrap_or_default().sanitized();
    let (stream_id, gate) = registry.register(limits.credits);
    let sink = match ChannelSink::start(stream_id, Some(query_id.clone()), on_event, gate, limits) {
        Ok(sink) => sink,
        Err(_) => {
            queries.remove(&query_id);
            registry.remove(stream_id);
            return Err(AppError::internal("the result channel is closed"));
        }
    };

    let started_at_ms = now_ms();
    tracing::info!(
        query_id,
        session_id,
        profile_id,
        deadline_ms = deadline.map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)),
        max_rows = limits.max_rows,
        "query started"
    );
    let request = QueryRequest {
        query_id: query_id.clone(),
        sql: statement.clone(),
        deadline,
        grace: DEFAULT_CONFIRM_GRACE,
    };
    let task_query_id = query_id.clone();
    tauri::async_runtime::spawn(async move {
        let control = std::sync::Arc::clone(&session);
        let summary = query_executor::execute(&session, request, sink, stop_rx, move || {
            let session = std::sync::Arc::clone(&control);
            async move { query_executor::kill_query(&session).await }
        })
        .await;
        app.state::<Queries>().remove(&task_query_id);
        app.state::<StreamRegistry>().remove(stream_id);
        tracing::info!(
            query_id = task_query_id,
            outcome = crate::logging::name(&summary.outcome),
            rows = summary.rows,
            rows_discarded = summary.rows_discarded,
            elapsed_ms = summary.elapsed_ms,
            error_category = summary.error_category.as_ref().map(crate::logging::name),
            "query ended"
        );
        let entry = history::NewEntry {
            profile_id,
            query_id: task_query_id,
            started_at_ms,
            duration_ms: summary.elapsed_ms,
            outcome: enum_text(&summary.outcome),
            rows: summary.rows,
            rows_discarded: summary.rows_discarded,
            error_category: summary.error_category.as_ref().map(enum_text),
            sql: statement,
        };
        record_history(&app, entry).await;
    });
    Ok(StartedQuery {
        query_id,
        stream_id,
    })
}

/// Adds the finished statement to the query history (B16, D025) and tells the WebView.
/// History is best effort: a storage failure never changes the query's outcome, and
/// nothing about it (or the SQL) is logged.
async fn record_history(app: &AppHandle, entry: history::NewEntry) {
    let Ok(db) = app.state::<AppDb>().get() else {
        return;
    };
    match db.run(move |conn| history::record(conn, entry)).await {
        Ok(Some(id)) => {
            let _ = app.emit(HISTORY_CHANGED, id);
        }
        Ok(None) => {}
        Err(err) => crate::logging::error("history_record", &err),
    }
}

/// Event sent after the history changed; the payload is the new entry's id, if any.
pub const HISTORY_CHANGED: &str = "history-changed";

/// A protected profile runs nothing without a confirmation for this very run; the UI
/// asks every time (no SQL classification decides it is harmless).
fn check_confirmation(protected: bool, confirmed: bool) -> Result<(), AppError> {
    if protected && !confirmed {
        return Err(AppError::validation(
            "confirmation_required",
            "This connection is protected: confirm the statement before it runs",
        ));
    }
    Ok(())
}

/// Asks the running query to stop (KILL QUERY on a control connection). The outcome
/// arrives on the query's channel; `false` means there was nothing to stop.
#[tauri::command]
pub fn query_cancel(queries: State<'_, Queries>, query_id: String) -> bool {
    let running = queries.stop(&query_id);
    tracing::info!(query_id, running, "stop requested");
    running
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(session_id: &str) -> (Running, mpsc::Receiver<()>) {
        let (stop, rx) = mpsc::channel(4);
        (
            Running {
                session_id: session_id.into(),
                stop,
            },
            rx,
        )
    }

    #[test]
    fn protected_profiles_need_a_confirmed_run() {
        assert_eq!(
            check_confirmation(true, false).unwrap_err().reason,
            Some("confirmation_required")
        );
        check_confirmation(true, true).unwrap();
        check_confirmation(false, false).unwrap();
    }

    #[test]
    fn one_query_per_session_and_stop_reaches_it() {
        let queries = Queries::default();
        let (a, mut rx) = running("s1");
        queries.insert("q1", a).unwrap();
        let (b, _) = running("s1");
        assert_eq!(
            queries.insert("q2", b).unwrap_err().reason,
            Some("session_busy")
        );
        let (c, _) = running("s2");
        queries.insert("q3", c).unwrap();

        assert!(queries.stop("q1"));
        assert!(rx.try_recv().is_ok());
        for _ in 0..10 {
            assert!(queries.stop("q1"), "repeated Stop is fine");
        }
        assert!(!queries.stop("nope"));
        queries.remove("q1");
        assert!(!queries.stop("q1"));
        let (d, _) = running("s1");
        queries.insert("q4", d).unwrap();
    }
}
