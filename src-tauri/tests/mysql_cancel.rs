//! B04 integration tests: KILL QUERY over a separate control connection.
//!
//! Needs the compose database (dev/docker-compose.yml) and `THRESHOLD_TEST_MYSQL_URL`;
//! skipped when the variable is unset.

use std::time::Duration;

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts, OptsBuilder};
use threshold_lib::db::cancellation::{
    CancelError, Confirmation, DEFAULT_CONFIRM_GRACE, DEFAULT_CONTROL_TIMEOUT, confirm,
    is_interrupted, request_cancel,
};

fn opts() -> Option<Opts> {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return None;
    };
    Some(Opts::from_url(&url).expect("valid THRESHOLD_TEST_MYSQL_URL"))
}

/// Starts `sql` on a fresh target session in a task that hands the session back.
async fn start(
    opts: &Opts,
    sql: &'static str,
) -> (
    u32,
    tokio::task::JoinHandle<(Conn, mysql_async::Result<Vec<Option<i64>>>)>,
) {
    let mut conn = Conn::new(opts.clone()).await.expect("connect target");
    let id = conn.id();
    let task = tokio::spawn(async move {
        let result = conn.query::<Option<i64>, _>(sql).await;
        (conn, result)
    });
    // Let the statement reach the server before killing it.
    tokio::time::sleep(Duration::from_millis(300)).await;
    (id, task)
}

async fn assert_session_usable(conn: &mut Conn) {
    let value: Option<i64> = conn
        .query_first("SELECT 1")
        .await
        .expect("session still usable");
    assert_eq!(value, Some(1));
}

#[tokio::test]
async fn sleep_is_cancelled_and_session_stays_usable() {
    let Some(opts) = opts() else { return };
    let (id, task) = start(&opts, "SELECT SLEEP(30)").await;

    let request = request_cancel(opts.clone(), id, DEFAULT_CONTROL_TIMEOUT)
        .await
        .expect("KILL");
    let Confirmation::Confirmed { output, latency } =
        confirm(&request, task, DEFAULT_CONFIRM_GRACE).await
    else {
        panic!("SLEEP(30) cancellation not confirmed within grace");
    };
    let (mut conn, result) = output.expect("target task");
    // A killed SLEEP ends normally and returns 1 on MySQL (0 = slept the full time); on
    // MariaDB it fails with ER_QUERY_INTERRUPTED. The executor treats both as cancelled
    // once the KILL is confirmed (D008, D033).
    match result {
        Ok(rows) => assert_eq!(rows, vec![Some(1)]),
        Err(mysql_async::Error::Server(e)) => assert_eq!(e.code, 1317, "{e:?}"),
        Err(e) => panic!("unexpected {e:?}"),
    }
    eprintln!("cancel latency SLEEP(30): {latency:?}");
    assert!(latency < DEFAULT_CONFIRM_GRACE);

    assert_session_usable(&mut conn).await;
    conn.disconnect().await.expect("disconnect");
}

#[tokio::test]
async fn cpu_bound_query_reports_interruption() {
    let Some(opts) = opts() else { return };
    // A large cross join; BENCHMARK() is unsuitable because a killed BENCHMARK returns 0
    // like a completed one (see D008).
    let (id, task) = start(
        &opts,
        "SELECT COUNT(*) FROM information_schema.COLUMNS a, information_schema.COLUMNS b, \
         information_schema.COLUMNS c",
    )
    .await;

    let request = request_cancel(opts.clone(), id, DEFAULT_CONTROL_TIMEOUT)
        .await
        .expect("KILL");
    let Confirmation::Confirmed { output, latency } =
        confirm(&request, task, DEFAULT_CONFIRM_GRACE).await
    else {
        panic!("cross-join cancellation not confirmed within grace");
    };
    let (mut conn, result) = output.expect("target task");
    let err = result.expect_err("killed cross join must fail");
    assert!(
        is_interrupted(&err),
        "expected ER_QUERY_INTERRUPTED, got {err}"
    );
    eprintln!("cancel latency cross join: {latency:?}");

    assert_session_usable(&mut conn).await;
    conn.disconnect().await.expect("disconnect");
}

#[tokio::test]
async fn control_user_without_privilege_gets_permission_error() {
    let Some(opts) = opts() else { return };
    let (id, task) = start(&opts, "SELECT SLEEP(3)").await;

    let low = OptsBuilder::from_opts(opts.clone())
        .user(Some("threshold_low"))
        .pass(Some("threshold_low"));
    let err = request_cancel(low.into(), id, DEFAULT_CONTROL_TIMEOUT)
        .await
        .expect_err("threshold_low must not be able to kill threshold's query");
    assert!(
        matches!(
            err,
            CancelError::Permission {
                mysql_code: 1095,
                ..
            }
        ),
        "got {err:?}"
    );

    // Nothing was cancelled: the statement runs to completion (SLEEP returns 0).
    let (mut conn, result) = task.await.expect("target task");
    assert_eq!(result.expect("SLEEP result"), vec![Some(0)]);
    assert_session_usable(&mut conn).await;
    conn.disconnect().await.expect("disconnect");
}

#[tokio::test]
async fn unknown_target_is_reported() {
    let Some(opts) = opts() else { return };
    let err = request_cancel(opts, u32::MAX, DEFAULT_CONTROL_TIMEOUT)
        .await
        .expect_err("no such thread");
    assert!(
        matches!(
            err,
            CancelError::TargetGone {
                mysql_code: 1094,
                ..
            }
        ),
        "got {err:?}"
    );
}
