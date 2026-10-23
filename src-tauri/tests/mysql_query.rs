//! B13: the query executor against the compose MySQL (D022): streaming, DML results,
//! warnings, SQL errors, the execution deadline, Stop and unconfirmed cancellation; B14:
//! a connection lost mid-write is `outcome_unknown` and nothing is ever re-run; B28:
//! runs to a CSV file.
//! Needs `THRESHOLD_TEST_MYSQL_URL`; skipped when unset.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mysql_async::Opts;
use serde_json::Value;
use threshold_lib::db::cancellation::{CancelError, CancelRequest, DEFAULT_CONFIRM_GRACE};
use threshold_lib::db::connection_manager::{self, ControlTarget, Session};
use threshold_lib::db::query_executor::{self, QueryRequest, SinkClosed};
use threshold_lib::export::{Export, Exports};
use threshold_lib::persistence::profiles::{Environment, PasswordStorage, ProfileInput, TlsMode};
use threshold_lib::secrets::Secret;
use threshold_lib::streaming::{BatchOutput, ChannelSink, CreditGate, StreamLimits, StreamMessage};
use tokio::sync::mpsc;

fn target() -> Option<(ProfileInput, Secret)> {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return None;
    };
    let o = Opts::from_url(&url).expect("valid THRESHOLD_TEST_MYSQL_URL");
    let profile = ProfileInput {
        name: "query".into(),
        environment: Environment::Local,
        host: o.ip_or_hostname().to_owned(),
        port: o.tcp_port(),
        username: o.user().unwrap_or_default().to_owned(),
        default_schema: o.db_name().map(str::to_owned),
        tls_mode: TlsMode::Required,
        protected: false,
        password_storage: PasswordStorage::Session,
        connect_timeout_ms: 5_000,
        query_timeout_ms: None,
    };
    let pw = Secret::new(o.pass().unwrap_or_default().to_owned());
    Some((profile, pw))
}

async fn open() -> Option<Arc<Session>> {
    let (profile, pw) = target()?;
    let (conn, facts, _) = connection_manager::connect(&profile, Some(&pw))
        .await
        .expect("connect");
    let control = ControlTarget::new(profile, Some(pw));
    Some(Arc::new(
        Session::new("p1", conn, facts).with_control(control),
    ))
}

/// Records messages as JSON; acks batches at once unless the "renderer" is stalled.
#[derive(Clone)]
struct Recorder {
    messages: Arc<Mutex<Vec<Value>>>,
    gate: Arc<CreditGate>,
    ack: bool,
}

impl BatchOutput for Recorder {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        let value = serde_json::to_value(&message).unwrap();
        if self.ack && value["kind"] == "batch" {
            self.gate.ack(value["seq"].as_u64().unwrap());
        }
        self.messages.lock().unwrap().push(value);
        Ok(())
    }
}

struct Run {
    sql: &'static str,
    deadline: Option<Duration>,
    grace: Duration,
    ack: bool,
    limits: StreamLimits,
    /// Run to file (B28): rows go into this export.
    file: Option<Export>,
}

impl Run {
    fn new(sql: &'static str) -> Self {
        Self {
            sql,
            deadline: None,
            grace: DEFAULT_CONFIRM_GRACE,
            ack: true,
            limits: StreamLimits::default(),
            file: None,
        }
    }
}

type Canceller = Box<
    dyn FnMut()
            -> std::pin::Pin<Box<dyn Future<Output = Result<CancelRequest, CancelError>> + Send>>
        + Send,
>;

fn real_kill(session: &Arc<Session>) -> Canceller {
    let session = Arc::clone(session);
    Box::new(move || {
        let session = Arc::clone(&session);
        Box::pin(async move { query_executor::kill_query(&session).await })
    })
}

/// Executes `run`, sending Stop after `stop_after` if given. Returns the messages.
async fn execute(
    session: &Arc<Session>,
    run: Run,
    stop_after: Option<Duration>,
    cancel: Canceller,
) -> Vec<Value> {
    let gate = Arc::new(CreditGate::new(run.limits.credits));
    let out = Recorder {
        messages: Arc::default(),
        gate: Arc::clone(&gate),
        ack: run.ack,
    };
    let sink = ChannelSink::start(1, Some("q".into()), out.clone(), gate, run.limits).unwrap();
    let sink = match run.file {
        Some(file) => sink.with_file(file),
        None => sink,
    };
    let (stop_tx, stop_rx) = mpsc::channel(4);
    let request = QueryRequest {
        query_id: "q".into(),
        sql: run.sql.into(),
        deadline: run.deadline,
        grace: run.grace,
    };
    let task = tokio::spawn({
        let session = Arc::clone(session);
        async move { query_executor::execute(&session, request, sink, stop_rx, cancel).await }
    });
    if let Some(after) = stop_after {
        tokio::time::sleep(after).await;
        stop_tx.send(()).await.unwrap();
    }
    tokio::time::timeout(Duration::from_secs(30), task)
        .await
        .expect("query ended")
        .unwrap();
    out.messages.lock().unwrap().clone()
}

fn kinds(messages: &[Value]) -> Vec<&str> {
    messages
        .iter()
        .map(|m| m["kind"].as_str().unwrap())
        .collect()
}

fn ended(messages: &[Value]) -> &Value {
    let last = messages.last().unwrap();
    assert_eq!(
        last["kind"],
        "ended",
        "ended comes last: {:?}",
        kinds(messages)
    );
    assert_eq!(
        messages.iter().filter(|m| m["kind"] == "ended").count(),
        1,
        "exactly one ended"
    );
    last
}

async fn assert_usable(session: &Arc<Session>) {
    let m = execute(session, Run::new("SELECT 1"), None, real_kill(session)).await;
    assert_eq!(ended(&m)["outcome"], "succeeded");
}

/// Ten rows, 0–9; cross joins of it count without recursive CTEs, so the same SQL runs
/// on MySQL and MariaDB (MariaDB caps recursion at 1000 iterations by default and has
/// no `SET_VAR` hint; B23, D033).
macro_rules! digits {
    () => {
        "(SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL \
         SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL \
         SELECT 8 UNION ALL SELECT 9)"
    };
}

/// Rows 1..=2500 in order, with a label.
const ROWS_2500: &str = concat!(
    "SELECT n.i, CONCAT('row-', n.i) AS label FROM (SELECT a.d + 10 * b.d + 100 * c.d + \
     1000 * e.d + 1 AS i FROM ",
    digits!(),
    " a, ",
    digits!(),
    " b, ",
    digits!(),
    " c, ",
    digits!(),
    " e) n WHERE n.i <= 2500 ORDER BY n.i"
);

#[tokio::test]
async fn select_streams_metadata_then_batches_then_ends() {
    let Some(session) = open().await else { return };
    let m = execute(&session, Run::new(ROWS_2500), None, real_kill(&session)).await;
    let k = kinds(&m);
    assert_eq!(&k[..2], ["started", "columns"]);
    assert_eq!(m[0]["queryId"], "q");
    assert_eq!(m[1]["columns"][1]["name"], "label");
    let batches: Vec<&Value> = m.iter().filter(|x| x["kind"] == "batch").collect();
    assert_eq!(batches.len(), 25, "100-row batches");
    assert_eq!(batches[24]["rowsTotal"], 2500);
    // Then the transaction report (B26), then `ended`.
    assert_eq!(&k[k.len() - 3..], ["resultEnd", "transaction", "ended"]);
    let end = ended(&m);
    assert_eq!(
        (&end["outcome"], &end["rows"], &end["batches"]),
        (
            &Value::from("succeeded"),
            &Value::from(2500),
            &Value::from(25)
        )
    );
    assert!(end.get("error").is_none());
}

#[tokio::test]
async fn dml_reports_affected_rows_last_insert_id_and_warnings() {
    let Some(session) = open().await else { return };
    let kill = || real_kill(&session);
    let create = "CREATE TEMPORARY TABLE b13_t (id INT AUTO_INCREMENT PRIMARY KEY, v INT)";
    assert_eq!(
        ended(&execute(&session, Run::new(create), None, kill()).await)["outcome"],
        "succeeded"
    );
    let m = execute(
        &session,
        Run::new("INSERT INTO b13_t (v) VALUES (1), (2), (3)"),
        None,
        kill(),
    )
    .await;
    let result = m.iter().find(|x| x["kind"] == "resultEnd").unwrap();
    assert_eq!(result["affectedRows"], 3);
    assert_eq!(result["lastInsertId"], 1);
    assert_eq!(ended(&m)["rows"], 0);

    let m = execute(
        &session,
        Run::new("SELECT CAST('12abc' AS SIGNED) AS n"),
        None,
        kill(),
    )
    .await;
    let warnings = m
        .iter()
        .find(|x| x["kind"] == "warnings")
        .unwrap_or_else(|| panic!("warnings: {m:?}"));
    assert_eq!(warnings["items"][0]["code"], 1292);
    assert_eq!(warnings["truncated"], false);
    let k = kinds(&m);
    assert_eq!(
        &k[k.len() - 3..],
        ["warnings", "transaction", "ended"],
        "warnings, then the transaction report, precede ended"
    );
    // Regression: a SELECT must not report the previous INSERT's counts.
    let result = m.iter().find(|x| x["kind"] == "resultEnd").unwrap();
    assert_eq!(result["affectedRows"], 0);
    assert!(result.get("lastInsertId").is_none());
    assert_eq!(result["warnings"], 1);
}

#[tokio::test]
async fn sql_error_fails_and_keeps_the_session() {
    let Some(session) = open().await else { return };
    let m = execute(
        &session,
        Run::new("SELECT * FROM no_such_table_b13"),
        None,
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "failed");
    assert_eq!(end["error"]["mysqlCode"], 1146);
    assert_eq!(end["error"]["queryId"], "q");
    assert_usable(&session).await;
}

#[tokio::test]
async fn deadline_times_out_with_a_confirmed_cancel() {
    let Some(session) = open().await else { return };
    let started = Instant::now();
    let run = Run {
        deadline: Some(Duration::from_millis(500)),
        ..Run::new("SELECT SLEEP(10)")
    };
    let m = execute(&session, run, None, real_kill(&session)).await;
    let requested = m.iter().find(|x| x["kind"] == "cancelRequested").unwrap();
    assert_eq!(requested["reason"], "deadline");
    let end = ended(&m);
    assert_eq!(end["outcome"], "timed_out");
    assert_eq!(end["cancel"]["status"], "confirmed");
    assert_eq!(end["error"]["reason"], "execution_deadline");
    eprintln!("deadline cancel latency: {}", end["cancel"]["latencyMs"]);
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_usable(&session).await;
}

#[tokio::test]
async fn stop_cancels_and_keeps_the_session() {
    let Some(session) = open().await else { return };
    let started = Instant::now();
    let m = execute(
        &session,
        Run::new("SELECT SLEEP(10)"),
        Some(Duration::from_millis(300)),
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "cancelled");
    assert_eq!(end["cancel"]["reason"], "stop");
    assert_eq!(end["cancel"]["status"], "confirmed");
    assert!(end.get("error").is_none());
    eprintln!("stop latency: {}", end["cancel"]["latencyMs"]);
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_usable(&session).await;
}

#[tokio::test]
async fn stop_while_the_renderer_is_stalled_drains_and_ends() {
    let Some(session) = open().await else { return };
    let run = Run {
        ack: false,
        limits: StreamLimits {
            batch_rows: 10,
            batch_bytes: 64 * 1024,
            credits: 1,
            ..StreamLimits::default()
        },
        ..Run::new(ROWS_2500)
    };
    let m = execute(
        &session,
        run,
        Some(Duration::from_millis(300)),
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "cancelled");
    assert_eq!(end["rows"], 10, "only the one unacked batch was sent");
    assert_usable(&session).await;
}

#[tokio::test]
async fn a_kill_that_cannot_be_delivered_lets_the_statement_finish() {
    let Some(session) = open().await else { return };
    let denied: Canceller = Box::new(|| {
        Box::pin(async {
            Err(CancelError::Permission {
                mysql_code: 1095,
                message: "denied".into(),
            })
        })
    });
    let m = execute(
        &session,
        Run::new("SELECT SLEEP(1)"),
        Some(Duration::from_millis(100)),
        denied,
    )
    .await;
    let failed = m.iter().find(|x| x["kind"] == "cancelFailed").unwrap();
    assert_eq!(failed["error"]["category"], "permission");
    let end = ended(&m);
    assert_eq!(
        end["outcome"], "succeeded",
        "the statement's own result stands"
    );
    assert_eq!(end["cancel"]["status"], "failed");
    assert_usable(&session).await;
}

#[tokio::test]
async fn an_unconfirmed_cancel_abandons_and_discards_the_session() {
    let Some(session) = open().await else { return };
    // KILL "accepted" but never actually sent: the statement keeps running.
    let fake: Canceller = Box::new(|| {
        Box::pin(async {
            Ok(CancelRequest {
                target_connection_id: 0,
                requested_at: Instant::now(),
            })
        })
    });
    let run = Run {
        grace: Duration::from_millis(200),
        ..Run::new("SELECT SLEEP(3)")
    };
    let m = execute(&session, run, Some(Duration::from_millis(100)), fake).await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "outcome_unknown");
    assert_eq!(end["cancel"]["status"], "unconfirmed");
    assert!(!session.is_usable().await);
    let m = execute(&session, Run::new("SELECT 1"), None, real_kill(&session)).await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "disconnected");
    assert_eq!(end["error"]["reason"], "session_unusable");
}

/// A plain connection to the test server, outside any session.
async fn admin() -> mysql_async::Conn {
    let url = std::env::var("THRESHOLD_TEST_MYSQL_URL").unwrap();
    mysql_async::Conn::new(Opts::from_url(&url).unwrap())
        .await
        .expect("admin connection")
}

#[tokio::test]
async fn a_connection_lost_mid_write_is_outcome_unknown_and_never_retried() {
    use mysql_async::prelude::Queryable;
    let Some(session) = open().await else { return };
    let mut admin = admin().await;
    admin
        .query_drop(
            "CREATE TABLE IF NOT EXISTS b14_lost_writes (id INT AUTO_INCREMENT PRIMARY KEY, \
             slept INT) ENGINE = InnoDB",
        )
        .await
        .unwrap();
    admin.query_drop("TRUNCATE b14_lost_writes").await.unwrap();

    // The write is in flight when its connection dies; nobody can say if it committed.
    let target = session.facts.connection_id;
    let killer = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        admin
            .query_drop(format!("KILL CONNECTION {target}"))
            .await
            .unwrap();
        admin
    });
    let m = execute(
        &session,
        Run::new("INSERT INTO b14_lost_writes (slept) SELECT SLEEP(3)"),
        None,
        real_kill(&session),
    )
    .await;
    let mut admin = killer.await.unwrap();
    let end = ended(&m);
    assert_eq!(end["outcome"], "outcome_unknown", "{end}");
    assert_eq!(end["error"]["category"], "outcome_unknown");
    assert_eq!(end["error"]["retrySafety"], "unsafe");
    assert!(
        !kinds(&m).contains(&"cancelRequested"),
        "no Stop was involved"
    );
    assert!(
        !session.is_usable().await,
        "the broken session is discarded"
    );

    // The executor never re-sends: at most the one attempt reached the table, and the
    // discarded session refuses further work without contacting the server.
    tokio::time::sleep(Duration::from_millis(3500)).await;
    let rows: u64 = admin
        .query_first("SELECT COUNT(*) FROM b14_lost_writes")
        .await
        .unwrap()
        .unwrap();
    assert!(rows <= 1, "the write ran {rows} times");
    let m = execute(&session, Run::new("SELECT 1"), None, real_kill(&session)).await;
    assert_eq!(ended(&m)["error"]["reason"], "session_unusable");
    admin
        .query_drop("DROP TABLE b14_lost_writes")
        .await
        .unwrap();
}

#[tokio::test]
async fn the_result_cap_keeps_the_first_rows_and_drains_the_rest() {
    let Some(session) = open().await else { return };
    let run = Run {
        limits: StreamLimits {
            max_rows: 1000,
            ..StreamLimits::default()
        },
        ..Run::new(ROWS_2500)
    };
    let m = execute(&session, run, None, real_kill(&session)).await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "succeeded");
    assert_eq!(
        (&end["rows"], &end["rowsDiscarded"]),
        (&1000.into(), &1500.into())
    );
    let truncated: Vec<_> = m.iter().filter(|x| x["kind"] == "truncated").collect();
    assert_eq!(truncated.len(), 1);
    assert_eq!(truncated[0]["rowsRetained"], 1000);
    // The last retained row is row 1000, and nothing after it was sent.
    let last = m.iter().rev().find(|x| x["kind"] == "batch").unwrap();
    assert_eq!(
        last["rows"].as_array().unwrap().last().unwrap()[0]["v"],
        1000
    );
    assert_usable(&session).await;
}

/// A session for another seed account (`dev/seed/02_users.sql`).
async fn open_as(user: &str, password: &str) -> Option<Arc<Session>> {
    let (mut profile, _) = target()?;
    profile.username = user.into();
    profile.default_schema = None;
    let pw = Secret::new(password.into());
    let (conn, facts, _) = connection_manager::connect(&profile, Some(&pw))
        .await
        .expect("connect");
    Some(Arc::new(
        Session::new("p1", conn, facts).with_control(ControlTarget::new(profile, Some(pw))),
    ))
}

#[tokio::test]
async fn permission_denied_fails_as_permission_and_keeps_the_session() {
    let Some(session) = open_as("threshold_low", "threshold_low").await else {
        return;
    };
    let m = execute(
        &session,
        Run::new("SELECT * FROM threshold_test.codec_values"),
        None,
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "failed");
    assert_eq!(end["error"]["category"], "permission", "{end}");
    assert_eq!(end["error"]["mysqlCode"], 1142);
    assert_usable(&session).await;
}

#[tokio::test]
async fn stop_on_sleep_30_is_confirmed_within_5_seconds() {
    // PRODUCT_SPEC §6: Stop is reflected at once and normally confirmed within 5 s.
    let Some(session) = open().await else { return };
    let started = Instant::now();
    let m = execute(
        &session,
        Run::new("SELECT SLEEP(30)"),
        Some(Duration::from_millis(500)),
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "cancelled");
    assert_eq!(end["cancel"]["status"], "confirmed");
    assert!(end["cancel"]["latencyMs"].as_u64().unwrap() < 5_000);
    assert!(
        started.elapsed() < Duration::from_secs(6),
        "{:?}",
        started.elapsed()
    );
    assert_usable(&session).await;
}

/// Acks each batch a little later, like a renderer, and records the peak in flight.
#[derive(Clone)]
struct SlowRenderer {
    gate: Arc<CreditGate>,
    peak: Arc<Mutex<usize>>,
    rows: Arc<Mutex<u64>>,
    ended: Arc<Mutex<Option<Value>>>,
}

impl BatchOutput for SlowRenderer {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        let value = serde_json::to_value(&message).unwrap();
        match value["kind"].as_str() {
            Some("batch") => {
                let in_flight = self.gate.in_flight();
                let mut peak = self.peak.lock().unwrap();
                *peak = (*peak).max(in_flight);
                *self.rows.lock().unwrap() += value["rows"].as_array().unwrap().len() as u64;
                let (gate, seq) = (Arc::clone(&self.gate), value["seq"].as_u64().unwrap());
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(2)).await;
                    gate.ack(seq);
                });
            }
            Some("ended") => *self.ended.lock().unwrap() = Some(value),
            _ => {}
        }
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_large_result_streams_with_bounded_batches_in_flight() {
    let Some(session) = open().await else { return };
    // Above ~51 MB of rows: the result cap must not interfere here.
    let limits = StreamLimits {
        max_rows: 1_000_000,
        max_bytes: 512 * 1024 * 1024,
        ..StreamLimits::default()
    };
    let gate = Arc::new(CreditGate::new(limits.credits));
    let out = SlowRenderer {
        gate: Arc::clone(&gate),
        peak: Arc::default(),
        rows: Arc::default(),
        ended: Arc::default(),
    };
    let sink = ChannelSink::start(1, Some("q".into()), out.clone(), gate, limits).unwrap();
    let (_stop, stop_rx) = mpsc::channel(4);
    let request = QueryRequest {
        query_id: "q".into(),
        sql: concat!(
            "SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d + 100000 * g.d AS i, \
             REPEAT('x', 100), (a.d + b.d) * 1.5 FROM ",
            digits!(),
            " a, ",
            digits!(),
            " b, ",
            digits!(),
            " c, ",
            digits!(),
            " e, ",
            digits!(),
            " f, ",
            digits!(),
            " g LIMIT 300000"
        )
        .into(),
        deadline: None,
        grace: DEFAULT_CONFIRM_GRACE,
    };
    let started = Instant::now();
    tokio::time::timeout(
        Duration::from_secs(60),
        query_executor::execute(&session, request, sink, stop_rx, real_kill(&session)),
    )
    .await
    .expect("large result ended");
    let end = out.ended.lock().unwrap().clone().unwrap();
    assert_eq!(end["outcome"], "succeeded");
    assert_eq!(end["rows"], 300_000);
    assert_eq!(*out.rows.lock().unwrap(), 300_000);
    let peak = *out.peak.lock().unwrap();
    assert!(
        peak <= limits.credits,
        "in flight {peak} > {} credits",
        limits.credits
    );
    assert!(
        peak > 1,
        "the slow renderer made batches queue up to the credit limit"
    );
    eprintln!(
        "300k rows in {:?}, peak in flight {peak}/{}",
        started.elapsed(),
        limits.credits
    );
    assert_usable(&session).await;
}

#[tokio::test]
async fn a_typed_use_reports_the_new_schema() {
    let Some(session) = open().await else { return };
    assert_eq!(session.facts.schema.as_deref(), Some("threshold_test"));
    let m = execute(
        &session,
        Run::new("/* switch */ use information_schema"),
        None,
        real_kill(&session),
    )
    .await;
    assert_eq!(ended(&m)["outcome"], "succeeded");
    let changed: Vec<_> = m.iter().filter(|x| x["kind"] == "schemaChanged").collect();
    assert_eq!(changed.len(), 1, "{:?}", kinds(&m));
    assert_eq!(changed[0]["schema"], "information_schema");
    // Unqualified names now resolve there; other statements report nothing.
    let m = execute(
        &session,
        Run::new("SELECT COUNT(*) FROM SCHEMATA"),
        None,
        real_kill(&session),
    )
    .await;
    assert_eq!(ended(&m)["outcome"], "succeeded");
    assert!(!kinds(&m).contains(&"schemaChanged"));
}

/// The last `transaction` report of a run.
fn transaction_open(m: &[Value]) -> Option<bool> {
    m.iter()
        .rev()
        .find(|x| x["kind"] == "transaction")
        .and_then(|x| x["open"].as_bool())
}

#[tokio::test]
async fn each_statement_reports_whether_a_transaction_is_open() {
    let Some(session) = open().await else { return };
    let run = |sql: &'static str| {
        let session = Arc::clone(&session);
        async move { execute(&session, Run::new(sql), None, real_kill(&session)).await }
    };
    assert_eq!(transaction_open(&run("SELECT 1").await), Some(false));
    assert_eq!(transaction_open(&run("BEGIN").await), Some(true));
    assert_eq!(
        transaction_open(&run("SELECT COUNT(*) FROM codec_values").await),
        Some(true)
    );
    // A failed statement doesn't end the transaction; DO 0 re-reads the flags.
    let failed = run("SELECT * FROM no_such_table_b26").await;
    assert_eq!(ended(&failed)["outcome"], "failed");
    assert_eq!(transaction_open(&failed), Some(true));
    assert_eq!(transaction_open(&run("COMMIT").await), Some(false));
    assert_eq!(
        transaction_open(&run("START TRANSACTION").await),
        Some(true)
    );
    assert_eq!(transaction_open(&run("ROLLBACK").await), Some(false));
    // With autocommit off, InnoDB opens a transaction at the first read.
    assert_eq!(
        transaction_open(&run("SET autocommit = 0").await),
        Some(false)
    );
    assert_eq!(
        transaction_open(&run("SELECT COUNT(*) FROM codec_values").await),
        Some(true)
    );
    assert_eq!(transaction_open(&run("ROLLBACK").await), Some(false));
    run("SET autocommit = 1").await;
}

/// 100,000 rows of exact values: DECIMAL scale, BIGINT UNSIGNED max, NULL vs empty
/// string, DATETIME(6), and a 300-byte binary value (longer than the grid's preview).
const FILE_ROWS: &str = concat!(
    "SELECT n.i, CAST('99999.000010' AS DECIMAL(20,6)) AS d, 18446744073709551615 AS u, \
     IF(n.i % 2 = 0, NULL, '') AS e, CAST('2024-02-29 23:59:59.123456' AS DATETIME(6)) AS t, \
     UNHEX(REPEAT('AB', 300)) AS b FROM (SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + \
     10000 * f.d + 1 AS i FROM ",
    digits!(),
    " a, ",
    digits!(),
    " b, ",
    digits!(),
    " c, ",
    digits!(),
    " e, ",
    digits!(),
    " f) n ORDER BY n.i"
);

/// A fresh directory and an export to `name` in it, taken over as a query would.
async fn file_export(name: &str) -> (std::path::PathBuf, Export) {
    let dir = std::env::temp_dir().join(format!("threshold-b28-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let exports = Exports::default();
    let id = exports.begin(dir.join(name)).await.unwrap();
    let export = exports.take(&id).await.unwrap();
    (dir, export)
}

fn dir_entries(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_run_to_file_writes_every_row_exactly_past_the_result_cap() {
    let Some(session) = open().await else { return };
    let (dir, export) = file_export("all.csv").await;
    let mut run = Run::new(FILE_ROWS);
    run.limits.max_rows = 1_000; // ignored for a file: the file is the point
    run.file = Some(export);
    let m = execute(&session, run, None, real_kill(&session)).await;
    let k = kinds(&m);
    assert!(!k.contains(&"batch"), "rows never cross the channel");
    assert!(!k.contains(&"truncated"));
    assert_eq!(k.iter().filter(|k| **k == "exportProgress").count(), 10);
    let end = ended(&m);
    assert_eq!(end["outcome"], "succeeded");
    assert_eq!(end["rows"], 100_000);
    assert_eq!(end["export"]["fileName"], "all.csv");
    assert_eq!(end["export"]["committed"], true);
    assert_eq!(end["export"]["rows"], 100_000);

    let text = std::fs::read_to_string(dir.join("all.csv")).unwrap();
    assert_eq!(end["export"]["bytes"], text.len());
    let lines: Vec<&str> = text.split_terminator("\r\n").collect();
    assert_eq!(lines.len(), 100_001);
    let hex = "AB".repeat(300);
    assert_eq!(lines[0], "i,d,u,e,t,b");
    assert_eq!(
        lines[1],
        format!("1,99999.000010,18446744073709551615,\"\",2024-02-29 23:59:59.123456,0x{hex}")
    );
    assert_eq!(
        lines[100_000],
        format!("100000,99999.000010,18446744073709551615,,2024-02-29 23:59:59.123456,0x{hex}")
    );
    assert_eq!(dir_entries(&dir), ["all.csv"], "no partial file left");
    std::fs::remove_dir_all(dir).unwrap();
    assert_usable(&session).await;
}

#[tokio::test]
async fn a_stopped_or_failed_run_to_file_leaves_no_file() {
    let Some(session) = open().await else { return };
    // Stop: the partial file goes, and an existing target is left as it was.
    let (dir, export) = file_export("keep.csv").await;
    std::fs::write(dir.join("keep.csv"), "before").unwrap();
    let mut run = Run::new("SELECT SLEEP(10) AS s");
    run.file = Some(export);
    let m = execute(
        &session,
        run,
        Some(Duration::from_millis(300)),
        real_kill(&session),
    )
    .await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "cancelled");
    assert_eq!(end["export"]["committed"], false);
    assert_eq!(
        std::fs::read_to_string(dir.join("keep.csv")).unwrap(),
        "before"
    );
    assert_eq!(dir_entries(&dir), ["keep.csv"]);
    std::fs::remove_dir_all(dir).unwrap();

    // A SQL error: nothing at all.
    let (dir, export) = file_export("err.csv").await;
    let mut run = Run::new("SELECT * FROM no_such_table");
    run.file = Some(export);
    let m = execute(&session, run, None, real_kill(&session)).await;
    let end = ended(&m);
    assert_eq!(end["outcome"], "failed");
    assert_eq!(end["export"]["committed"], false);
    assert!(dir_entries(&dir).is_empty());
    std::fs::remove_dir_all(dir).unwrap();
    assert_usable(&session).await;
}
