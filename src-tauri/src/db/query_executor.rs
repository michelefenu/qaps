//! Streaming query execution (B03 core, B13 executor). Rows are decoded and handed
//! off one at a time, never collected into a result-set `Vec`. [`execute`] runs one
//! user statement on a session with the execution deadline and Stop (D022).

use std::future::Future;
use std::time::{Duration, Instant};

use futures_util::TryStreamExt;
use mysql_async::consts::StatusFlags;
use mysql_async::prelude::{Protocol, Queryable};
use mysql_async::{Conn, QueryResult, Row};
use tokio::sync::mpsc;

use super::cancellation::{
    CancelError, CancelRequest, Confirmation, confirm, is_interrupted, request_cancel,
};
use super::connection_manager::{ExclusiveOp, Health, Session};
use super::statement::leading_keyword;
use super::value_codec::{CellValue, ColumnInfo, decode_row, decode_row_full};
use crate::errors::{AppError, ErrorCategory, ErrorContext, Phase};
use crate::streaming::{
    BatchOutput, CancelReason, CancelStatus, CancelSummary, ChannelSink, MAX_WARNINGS, Outcome,
    RunSummary, ServerWarning, StreamMessage,
};

/// The consumer stopped accepting rows (stream cancelled or WebView gone).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SinkClosed;

/// Why streaming stopped before the end of the query.
#[derive(Debug)]
pub enum StreamError {
    Mysql(mysql_async::Error),
    /// The sink closed; the statement may still be running and must be cancelled.
    SinkClosed,
}

impl From<mysql_async::Error> for StreamError {
    fn from(err: mysql_async::Error) -> Self {
        Self::Mysql(err)
    }
}

impl From<SinkClosed> for StreamError {
    fn from(_: SinkClosed) -> Self {
        Self::SinkClosed
    }
}

/// Receives a query's output as it arrives. One query may produce several result sets.
/// Awaiting a method is how the sink applies backpressure.
pub trait RowSink {
    /// Start of a result set. Empty `columns` means a statement without rows (e.g. UPDATE).
    fn columns(&mut self, columns: &[ColumnInfo]) -> impl Future<Output = Result<(), SinkClosed>>;
    fn row(&mut self, row: Vec<CellValue>) -> impl Future<Output = Result<(), SinkClosed>>;
    /// Whole values instead of previews (binary in full): a sink writing to a file (B28).
    fn full_values(&self) -> bool {
        false
    }
    /// End of the current result set. `last_insert_id` is the server's value from the
    /// OK packet, when it reported one.
    fn result_end(
        &mut self,
        affected_rows: u64,
        warnings: u16,
        last_insert_id: Option<u64>,
    ) -> impl Future<Output = Result<(), SinkClosed>>;
}

/// Runs `sql` with the text protocol and streams every result set into `sink`.
pub async fn stream_text_query(
    conn: &mut Conn,
    sql: &str,
    sink: &mut impl RowSink,
) -> Result<(), StreamError> {
    let result = conn.query_iter(sql).await?;
    stream_result(result, sink).await
}

/// Streams all result sets of an already started query (text or binary protocol).
pub async fn stream_result<P: Protocol + Unpin>(
    mut result: QueryResult<'_, '_, P>,
    sink: &mut impl RowSink,
) -> Result<(), StreamError> {
    loop {
        let Some(mut stream) = result.stream::<Row>().await? else {
            break;
        };
        let columns: Vec<ColumnInfo> = stream
            .columns_ref()
            .iter()
            .map(ColumnInfo::from_column)
            .collect();
        sink.columns(&columns).await?;
        while let Some(row) = stream.try_next().await? {
            let values = row.unwrap();
            let cells = if sink.full_values() {
                decode_row_full(values, &columns)
            } else {
                decode_row(values, &columns)
            };
            sink.row(cells).await?;
        }
        drop(stream);
        // Read from the connection, which holds this set's terminating OK packet; the
        // stream's own copy was taken before the rows and can be the previous
        // statement's (found in B13: a SELECT reported an earlier INSERT's counts).
        let (affected, warnings) = (result.affected_rows(), result.warnings());
        let last_insert_id = result.last_insert_id().filter(|&id| id != 0);
        sink.result_end(affected, warnings, last_insert_id).await?;
    }
    Ok(())
}

/// One user statement to run on a session (B13, D022).
pub struct QueryRequest {
    pub query_id: String,
    /// Already checked by [`super::statement::single_statement`].
    pub sql: String,
    /// The profile's execution deadline; `None` = never.
    pub deadline: Option<Duration>,
    /// How long to wait for the statement to end after KILL QUERY.
    pub grace: Duration,
}

/// How the statement's future ended.
#[derive(Debug)]
pub enum RunEnd {
    Done(Result<(), StreamError>),
    /// Cancellation was not confirmed in time and the statement was abandoned
    /// mid-protocol: the connection cannot be used again.
    Abandoned,
}

/// Runs `request` on `session` and streams it into `sink`, ending with exactly one
/// `ended` message (TECHNICAL_ARCHITECTURE §5). Stop requests arrive on `stop`; the
/// deadline and Stop both go through `cancel` (KILL QUERY on a control connection) and
/// are confirmed only by the statement's own end (D008). Nothing is ever retried.
/// Returns what `ended` reported.
pub async fn execute<O, C, F>(
    session: &Session,
    request: QueryRequest,
    mut sink: ChannelSink<O>,
    mut stop: mpsc::Receiver<()>,
    mut cancel: C,
) -> RunSummary
where
    O: BatchOutput + 'static,
    C: FnMut() -> F + Send + 'static,
    F: Future<Output = Result<CancelRequest, CancelError>> + Send + 'static,
{
    let QueryRequest {
        query_id,
        sql,
        deadline,
        grace,
    } = request;
    let changes_schema = leading_keyword(&sql).as_deref() == Some("USE");
    let events = sink.output();
    let fallback = sink.output();
    let drain = sink.drain_handle();
    let started = Instant::now();
    let qid = query_id.clone();

    let result = session.exclusive(move |conn: &mut Conn| -> ExclusiveOp<'_, _> {
        Box::pin(async move {
            let mut summary: Option<CancelSummary> = None;
            let end = {
                let run = stream_text_query(conn, &sql, &mut sink);
                tokio::pin!(run);
                let timer = tokio::time::sleep(deadline.unwrap_or(Duration::MAX));
                tokio::pin!(timer);
                let (mut deadline_armed, mut stop_armed) = (deadline.is_some(), true);
                loop {
                    let reason = tokio::select! {
                        result = &mut run => break RunEnd::Done(result),
                        () = &mut timer, if deadline_armed => {
                            deadline_armed = false;
                            CancelReason::Deadline
                        }
                        request = stop.recv(), if stop_armed => match request {
                            Some(()) => CancelReason::Stop,
                            None => { stop_armed = false; continue; }
                        },
                    };
                    match cancel().await {
                        Ok(kill) => {
                            tracing::info!(
                                query_id = %qid,
                                reason = crate::logging::name(&reason),
                                elapsed_ms = ms(started),
                                "cancel requested"
                            );
                            drain.start();
                            let _ = events.send(StreamMessage::CancelRequested {
                                reason,
                                elapsed_ms: ms(started),
                            });
                            match confirm(&kill, &mut run, grace).await {
                                Confirmation::Confirmed { output, latency } => {
                                    tracing::info!(
                                        query_id = %qid,
                                        latency_ms = u64::try_from(latency.as_millis()).unwrap_or(u64::MAX),
                                        "cancel confirmed"
                                    );
                                    summary = Some(CancelSummary {
                                        reason,
                                        status: CancelStatus::Confirmed,
                                        latency_ms: Some(
                                            u64::try_from(latency.as_millis()).unwrap_or(u64::MAX),
                                        ),
                                        error: None,
                                    });
                                    break RunEnd::Done(output);
                                }
                                Confirmation::Unconfirmed { .. } => {
                                    tracing::warn!(query_id = %qid, "cancel unconfirmed");
                                    summary = Some(CancelSummary {
                                        reason,
                                        status: CancelStatus::Unconfirmed,
                                        latency_ms: None,
                                        error: None,
                                    });
                                    break RunEnd::Abandoned;
                                }
                            }
                        }
                        Err(err) => {
                            let unreachable = matches!(
                                err,
                                CancelError::Connection(_) | CancelError::Timeout
                            );
                            let error = AppError::from(err);
                            crate::logging::error("cancel", &error);
                            let _ = events.send(StreamMessage::CancelFailed {
                                reason,
                                error: error.clone(),
                            });
                            summary = Some(CancelSummary {
                                reason,
                                status: CancelStatus::Failed,
                                latency_ms: None,
                                error: Some(error),
                            });
                            // The server refused KILL (e.g. permission): it is reachable,
                            // so the statement runs on and its own end is authoritative; a
                            // later Stop may try again. Unreachable: the session's link is
                            // probably dead or silent too, so give the statement the grace
                            // period to end by itself, then abandon it rather than wait
                            // forever (B19, D029).
                            if unreachable {
                                match tokio::time::timeout(grace, &mut run).await {
                                    Ok(result) => break RunEnd::Done(result),
                                    Err(_) => {
                                        tracing::warn!(query_id = %qid, "statement abandoned: server unreachable");
                                        break RunEnd::Abandoned;
                                    }
                                }
                            }
                        }
                    }
                }
            };
            sink.mark_finished();
            let (outcome, mut error, health) = decide(end, summary.as_ref(), ms(started));
            if let Some(e) = error.as_mut() {
                e.query_id = Some(qid);
                crate::logging::error("query", e);
            }
            // A typed `USE` changed the schema: report the server's view (B21).
            if outcome == Outcome::Succeeded
                && changes_schema
                && let Ok(schema) = conn
                    .query_first::<Option<String>, _>("SELECT DATABASE()")
                    .await
            {
                let _ = sink.output().send(StreamMessage::SchemaChanged {
                    schema: schema.flatten(),
                });
            }
            if outcome == Outcome::Succeeded && sink.warnings() > 0 {
                // Best effort, and on the same session before anything else runs there.
                if let Ok(warnings) = show_warnings(conn).await {
                    let _ = sink.output().send(warnings);
                }
            }
            // Whether the session holds an open transaction (B26), from the server's own
            // status flags. A successful statement's final OK packet carries them; after a
            // failure or a cancel (no OK packet, or a deadlock that rolled back) a no-op
            // `DO 0` asks again. Skipped when the session is about to be discarded.
            if matches!(health, Health::Usable) {
                if outcome != Outcome::Succeeded {
                    let _ = conn.query_drop("DO 0").await;
                }
                if let Some(ok) = conn.last_ok_packet() {
                    let _ = sink.output().send(StreamMessage::Transaction {
                        open: ok.status_flags().contains(StatusFlags::SERVER_STATUS_IN_TRANS),
                    });
                }
            }
            // Run to file (B28): the file is moved into place only after the statement
            // succeeded; anything else removes it.
            if sink.writes_file() {
                sink.finish_file(outcome == Outcome::Succeeded).await;
            }
            ((sink, outcome, error, summary), health)
        })
    });
    match result.await {
        Ok((sink, outcome, error, summary)) => sink.end(outcome, error, summary),
        // Unusable or closed before anything ran. `sink` moved into the op, so report
        // on a fresh handle of the same channel.
        Err(mut error) => {
            error.query_id = Some(query_id);
            let outcome = if error.reason == Some("session_unusable") {
                Outcome::Disconnected
            } else {
                Outcome::Failed
            };
            let summary = RunSummary {
                outcome,
                rows: 0,
                rows_discarded: 0,
                elapsed_ms: ms(started),
                error_category: Some(error.category),
            };
            let _ = fallback.send(StreamMessage::Ended {
                outcome,
                rows: 0,
                rows_discarded: 0,
                batches: 0,
                bytes: 0,
                elapsed_ms: summary.elapsed_ms,
                error: Some(error),
                cancel: None,
                // A run to file never started: its partial file goes with the dropped sink.
                export: None,
            });
            summary
        }
    }
}

/// Maps how the statement ended, and any cancellation, to the terminal state. Pure, so
/// every combination is unit-tested.
pub fn decide(
    end: RunEnd,
    cancel: Option<&CancelSummary>,
    elapsed_ms: u64,
) -> (Outcome, Option<AppError>, Health) {
    let confirmed = cancel.filter(|c| c.status == CancelStatus::Confirmed);
    let deadline_error =
        || AppError::timeout(Phase::Execute, elapsed_ms).with_reason("execution_deadline");
    match end {
        RunEnd::Abandoned => {
            let deadline = cancel.is_some_and(|c| c.reason == CancelReason::Deadline);
            let mut error = if deadline {
                deadline_error()
            } else {
                AppError::new(ErrorCategory::OutcomeUnknown, Phase::Cancel)
                    .with_reason("cancel_unconfirmed")
            };
            error.elapsed_ms = Some(elapsed_ms);
            let outcome = if deadline {
                Outcome::TimedOut
            } else {
                Outcome::OutcomeUnknown
            };
            (outcome, Some(error.clone()), Health::Broken(error))
        }
        // A killed statement may end normally (SLEEP returns 1, D008): the confirmed
        // cancel decides, unless the statement failed for a reason of its own.
        RunEnd::Done(Ok(())) => match confirmed {
            Some(c) => cancelled(c.reason, deadline_error),
            None => (Outcome::Succeeded, None, Health::Usable),
        },
        RunEnd::Done(Err(StreamError::Mysql(err))) => {
            if let Some(c) = confirmed
                && is_interrupted(&err)
            {
                return cancelled(c.reason, deadline_error);
            }
            let mut error = AppError::from_mysql(&err, ErrorContext::EXECUTE);
            error.elapsed_ms = Some(elapsed_ms);
            match error.category {
                ErrorCategory::OutcomeUnknown => (
                    Outcome::OutcomeUnknown,
                    Some(error.clone()),
                    Health::Broken(error),
                ),
                ErrorCategory::Connection | ErrorCategory::Protocol | ErrorCategory::Timeout => (
                    Outcome::Disconnected,
                    Some(error.clone()),
                    Health::Broken(error),
                ),
                _ => (Outcome::Failed, Some(error), Health::Usable),
            }
        }
        // The WebView stopped listening mid-result (not a drain): rows are left unread
        // on the connection, so it is not reused.
        RunEnd::Done(Err(StreamError::SinkClosed)) => {
            let mut error = AppError::internal("result stream closed by the WebView");
            error.reason = Some("stream_closed");
            error.elapsed_ms = Some(elapsed_ms);
            (Outcome::Failed, Some(error.clone()), Health::Broken(error))
        }
    }
}

fn cancelled(
    reason: CancelReason,
    deadline_error: impl Fn() -> AppError,
) -> (Outcome, Option<AppError>, Health) {
    match reason {
        CancelReason::Stop => (Outcome::Cancelled, None, Health::Usable),
        CancelReason::Deadline => (Outcome::TimedOut, Some(deadline_error()), Health::Usable),
    }
}

/// `SHOW WARNINGS` for the statement that just ran, capped at [`MAX_WARNINGS`].
async fn show_warnings(conn: &mut Conn) -> Result<StreamMessage, mysql_async::Error> {
    let limit = MAX_WARNINGS + 1;
    let rows: Vec<(String, u32, String)> =
        conn.query(format!("SHOW WARNINGS LIMIT {limit}")).await?;
    let truncated = rows.len() > MAX_WARNINGS;
    let items = rows
        .into_iter()
        .take(MAX_WARNINGS)
        .map(|(level, code, message)| ServerWarning {
            level,
            code,
            message,
        })
        .collect();
    Ok(StreamMessage::Warnings { items, truncated })
}

/// KILL QUERY for the statement running on `session`, over a control connection built
/// from the session's own target (D008).
pub async fn kill_query(session: &Session) -> Result<CancelRequest, CancelError> {
    let control = session
        .control()
        .ok_or_else(|| CancelError::Connection("no control target for this session".into()))?;
    request_cancel(
        control.opts(),
        session.facts.connection_id,
        control.timeout(),
    )
    .await
}

fn ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(code: u16) -> StreamError {
        StreamError::Mysql(mysql_async::Error::Server(mysql_async::ServerError {
            code,
            message: "m".into(),
            state: "HY000".into(),
        }))
    }

    fn lost() -> StreamError {
        StreamError::Mysql(mysql_async::Error::Driver(
            mysql_async::DriverError::ConnectionClosed,
        ))
    }

    fn cancel(reason: CancelReason, status: CancelStatus) -> CancelSummary {
        CancelSummary {
            reason,
            status,
            latency_ms: None,
            error: None,
        }
    }

    fn outcome(end: RunEnd, c: Option<CancelSummary>) -> (Outcome, Option<AppError>, bool) {
        let (o, e, h) = decide(end, c.as_ref(), 1234);
        (o, e, matches!(h, Health::Usable))
    }

    use CancelReason::{Deadline, Stop};
    use CancelStatus::{Confirmed, Failed, Unconfirmed};

    #[test]
    fn plain_results() {
        assert_eq!(
            outcome(RunEnd::Done(Ok(())), None),
            (Outcome::Succeeded, None, true)
        );
        let (o, e, usable) = outcome(RunEnd::Done(Err(server(1146))), None);
        assert_eq!(
            (o, usable),
            (Outcome::Failed, true),
            "SQL errors keep the session"
        );
        let e = e.unwrap();
        assert_eq!((e.category, e.mysql_code), (ErrorCategory::Sql, Some(1146)));
        assert_eq!(e.elapsed_ms, Some(1234));
    }

    #[test]
    fn lost_connection_after_sending_is_outcome_unknown_and_breaks_the_session() {
        let (o, e, usable) = outcome(RunEnd::Done(Err(lost())), None);
        assert_eq!((o, usable), (Outcome::OutcomeUnknown, false));
        assert_eq!(e.unwrap().category, ErrorCategory::OutcomeUnknown);
    }

    #[test]
    fn confirmed_cancels_win_over_a_normal_end() {
        // A killed SLEEP returns normally (D008).
        assert_eq!(
            outcome(RunEnd::Done(Ok(())), Some(cancel(Stop, Confirmed))),
            (Outcome::Cancelled, None, true)
        );
        let (o, e, usable) = outcome(RunEnd::Done(Ok(())), Some(cancel(Deadline, Confirmed)));
        assert_eq!((o, usable), (Outcome::TimedOut, true));
        let e = e.unwrap();
        assert_eq!(
            (e.category, e.reason),
            (ErrorCategory::Timeout, Some("execution_deadline"))
        );
        assert_eq!(
            outcome(
                RunEnd::Done(Err(server(1317))),
                Some(cancel(Stop, Confirmed))
            )
            .0,
            Outcome::Cancelled
        );
        // The statement's own failure is still reported as such.
        assert_eq!(
            outcome(
                RunEnd::Done(Err(server(1062))),
                Some(cancel(Stop, Confirmed))
            )
            .0,
            Outcome::Failed
        );
    }

    #[test]
    fn unconfirmed_cancels_discard_the_session() {
        let (o, e, usable) = outcome(RunEnd::Abandoned, Some(cancel(Stop, Unconfirmed)));
        assert_eq!((o, usable), (Outcome::OutcomeUnknown, false));
        assert_eq!(e.unwrap().reason, Some("cancel_unconfirmed"));
        let (o, _, usable) = outcome(RunEnd::Abandoned, Some(cancel(Deadline, Unconfirmed)));
        assert_eq!((o, usable), (Outcome::TimedOut, false));
    }

    #[test]
    fn a_failed_kill_leaves_the_statement_result_authoritative() {
        assert_eq!(
            outcome(RunEnd::Done(Ok(())), Some(cancel(Deadline, Failed))).0,
            Outcome::Succeeded
        );
        // ER_QUERY_INTERRUPTED without a confirmed cancel of ours (someone else's KILL).
        assert_eq!(
            outcome(RunEnd::Done(Err(server(1317))), Some(cancel(Stop, Failed))).0,
            Outcome::Failed
        );
    }

    #[test]
    fn a_closed_stream_breaks_the_session() {
        let (o, e, usable) = outcome(RunEnd::Done(Err(StreamError::SinkClosed)), None);
        assert_eq!((o, usable), (Outcome::Failed, false));
        assert_eq!(e.unwrap().reason, Some("stream_closed"));
    }
}
