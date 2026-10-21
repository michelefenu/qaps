//! Control-connection cancellation (TECHNICAL_ARCHITECTURE §6).
//!
//! Stopping a query is two separate facts:
//! 1. *requested* — `KILL QUERY <id>` was accepted on a separate, short-lived control
//!    connection;
//! 2. *confirmed* — the target session's own statement ended within the grace period.
//!
//! If the statement has not ended after the grace period the cancellation is
//! *unconfirmed*: the session's state is unknown and the caller must discard it.
//! A client-side deadline never counts as confirmation.

use std::future::Future;
use std::time::{Duration, Instant};

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts, OptsBuilder};

/// How long to wait for the target statement to end after KILL QUERY.
pub const DEFAULT_CONFIRM_GRACE: Duration = Duration::from_secs(5);

/// Upper bound for opening the control connection and running KILL.
pub const DEFAULT_CONTROL_TIMEOUT: Duration = Duration::from_secs(10);

/// `ER_QUERY_INTERRUPTED`: the target statement reports it was killed.
pub const ER_QUERY_INTERRUPTED: u16 = 1317;
/// `ER_NO_SUCH_THREAD`: the target connection no longer exists.
const ER_NO_SUCH_THREAD: u16 = 1094;
/// `ER_KILL_DENIED_ERROR`: the control user may not kill the target's thread.
const ER_KILL_DENIED_ERROR: u16 = 1095;

/// Why KILL QUERY could not be delivered. The query is still running (or gone) and
/// nothing was cancelled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CancelError {
    /// The control user lacks the privilege to kill the target's thread.
    Permission { mysql_code: u16, message: String },
    /// The target connection no longer exists on the server.
    TargetGone { mysql_code: u16, message: String },
    /// Any other server error returned by KILL.
    Server { mysql_code: u16, message: String },
    /// The control connection could not be opened or failed mid-way.
    Connection(String),
    /// Connecting plus KILL exceeded the control timeout.
    Timeout,
}

/// Proof that the server accepted KILL QUERY for one target connection.
#[derive(Debug, Clone, Copy)]
pub struct CancelRequest {
    pub target_connection_id: u32,
    pub requested_at: Instant,
}

/// Result of waiting for the target statement after a successful request.
#[derive(Debug)]
pub enum Confirmation<T> {
    /// The target statement ended; `output` is its authoritative result.
    Confirmed { output: T, latency: Duration },
    /// The statement had not ended after the grace period; discard the session.
    Unconfirmed { waited: Duration },
}

/// Opens a control connection with `control_opts`, sends `KILL QUERY` for
/// `target_connection_id` and closes it again. Never retries.
///
/// The control connection selects no default schema, so a profile's database
/// (or its permissions) cannot make the cancel fail.
pub async fn request_cancel(
    control_opts: Opts,
    target_connection_id: u32,
    timeout: Duration,
) -> Result<CancelRequest, CancelError> {
    let requested_at = Instant::now();
    let control_opts = OptsBuilder::from_opts(control_opts).db_name(None::<String>);
    let kill = async {
        let mut control = Conn::new(control_opts).await.map_err(classify)?;
        let result = control
            .query_drop(format!("KILL QUERY {target_connection_id}"))
            .await
            .map_err(classify);
        // The KILL outcome is already known; a failed disconnect must not mask it.
        let _ = control.disconnect().await;
        result
    };
    match tokio::time::timeout(timeout, kill).await {
        Ok(Ok(())) => Ok(CancelRequest {
            target_connection_id,
            requested_at,
        }),
        Ok(Err(err)) => Err(err),
        Err(_) => Err(CancelError::Timeout),
    }
}

/// Waits up to `grace` for the target statement (`running`) to end after `request`.
///
/// `running` must be the future that owns the target session's statement; if it is
/// not ready in time it is dropped and the session must be treated as unusable.
pub async fn confirm<F: Future>(
    request: &CancelRequest,
    running: F,
    grace: Duration,
) -> Confirmation<F::Output> {
    match tokio::time::timeout(grace, running).await {
        Ok(output) => Confirmation::Confirmed {
            output,
            latency: request.requested_at.elapsed(),
        },
        Err(_) => Confirmation::Unconfirmed {
            waited: request.requested_at.elapsed(),
        },
    }
}

/// `true` when a statement failed because it was killed (`ER_QUERY_INTERRUPTED`).
///
/// Some statements end *normally* when killed (`SLEEP()` returns 1, `BENCHMARK()`
/// returns 0), so callers must not treat the absence of this error as "not cancelled".
pub fn is_interrupted(err: &mysql_async::Error) -> bool {
    matches!(err, mysql_async::Error::Server(e) if e.code == ER_QUERY_INTERRUPTED)
}

fn classify(err: mysql_async::Error) -> CancelError {
    match err {
        mysql_async::Error::Server(e) => {
            let message = e.message;
            match e.code {
                ER_KILL_DENIED_ERROR => CancelError::Permission {
                    mysql_code: e.code,
                    message,
                },
                ER_NO_SUCH_THREAD => CancelError::TargetGone {
                    mysql_code: e.code,
                    message,
                },
                code => CancelError::Server {
                    mysql_code: code,
                    message,
                },
            }
        }
        other => CancelError::Connection(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> CancelRequest {
        CancelRequest {
            target_connection_id: 1,
            requested_at: Instant::now(),
        }
    }

    #[tokio::test]
    async fn statement_ending_within_grace_is_confirmed() {
        let outcome = confirm(&request(), async { 42 }, Duration::from_millis(100)).await;
        assert!(matches!(
            outcome,
            Confirmation::Confirmed { output: 42, .. }
        ));
    }

    #[tokio::test]
    async fn statement_still_running_after_grace_is_unconfirmed() {
        let grace = Duration::from_millis(50);
        let outcome = confirm(&request(), std::future::pending::<()>(), grace).await;
        match outcome {
            Confirmation::Unconfirmed { waited } => assert!(waited >= grace),
            Confirmation::Confirmed { .. } => panic!("a pending statement cannot be confirmed"),
        }
    }

    #[test]
    fn kill_errors_are_classified_not_swallowed() {
        let server = |code: u16| {
            mysql_async::Error::Server(mysql_async::ServerError {
                code,
                message: "m".into(),
                state: "HY000".into(),
            })
        };
        assert!(matches!(
            classify(server(1095)),
            CancelError::Permission {
                mysql_code: 1095,
                ..
            }
        ));
        assert!(matches!(
            classify(server(1094)),
            CancelError::TargetGone {
                mysql_code: 1094,
                ..
            }
        ));
        assert!(matches!(
            classify(server(1227)),
            CancelError::Server {
                mysql_code: 1227,
                ..
            }
        ));
        assert!(is_interrupted(&server(ER_QUERY_INTERRUPTED)));
        assert!(!is_interrupted(&server(1095)));
    }
}
