//! B17: what the app logs during a real session (D026). In its own test binary because
//! `tracing` caches callsite interest process-wide, which races with parallel tests
//! that run without a subscriber. Needs `THRESHOLD_TEST_MYSQL_URL`; skipped when unset.

use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mysql_async::Opts;
use serde_json::Value;
use threshold_lib::db::cancellation::DEFAULT_CONFIRM_GRACE;
use threshold_lib::db::connection_manager::{self, ControlTarget, Session};
use threshold_lib::db::query_executor::{self, QueryRequest, SinkClosed};
use threshold_lib::persistence::profiles::{Environment, PasswordStorage, ProfileInput, TlsMode};
use threshold_lib::secrets::Secret;
use threshold_lib::streaming::{BatchOutput, ChannelSink, CreditGate, StreamLimits, StreamMessage};
use tokio::sync::mpsc;

#[derive(Clone, Default)]
struct Buf(Arc<Mutex<Vec<u8>>>);

impl Write for Buf {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Acks every batch and keeps the `ended` message.
#[derive(Clone)]
struct Out {
    gate: Arc<CreditGate>,
    ended: Arc<Mutex<Option<Value>>>,
}

impl BatchOutput for Out {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        let value = serde_json::to_value(&message).unwrap();
        if value["kind"] == "batch" {
            self.gate.ack(value["seq"].as_u64().unwrap());
        }
        if value["kind"] == "ended" {
            *self.ended.lock().unwrap() = Some(value);
        }
        Ok(())
    }
}

async fn run(session: &Arc<Session>, sql: &str, stop_after: Option<Duration>) -> Value {
    let limits = StreamLimits::default();
    let gate = Arc::new(CreditGate::new(limits.credits));
    let out = Out {
        gate: Arc::clone(&gate),
        ended: Arc::default(),
    };
    let sink = ChannelSink::start(1, Some("q".into()), out.clone(), gate, limits).unwrap();
    let (stop_tx, stop_rx) = mpsc::channel(4);
    let request = QueryRequest {
        query_id: "q".into(),
        sql: sql.into(),
        deadline: None,
        grace: DEFAULT_CONFIRM_GRACE,
    };
    let control = Arc::clone(session);
    let exec = query_executor::execute(session, request, sink, stop_rx, move || {
        let session = Arc::clone(&control);
        Box::pin(async move { query_executor::kill_query(&session).await })
    });
    if let Some(after) = stop_after {
        tokio::spawn(async move {
            tokio::time::sleep(after).await;
            let _ = stop_tx.send(()).await;
        });
    }
    exec.await;
    out.ended.lock().unwrap().clone().unwrap()
}

#[tokio::test]
async fn logs_hold_ids_and_outcomes_but_no_sql_host_user_or_password() {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return;
    };
    let o = Opts::from_url(&url).unwrap();
    let profile = ProfileInput {
        name: "logs".into(),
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
    let password = o.pass().unwrap_or_default().to_owned();

    let buf = Buf::default();
    let writer = buf.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        // The app's default filter (logging::init): this crate only, never the driver.
        .with_env_filter(tracing_subscriber::EnvFilter::new("threshold_lib=info"))
        .with_writer(move || writer.clone())
        .finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();

    let secret = Secret::new(password.clone());
    let (conn, facts, _) = connection_manager::connect(&profile, Some(&secret))
        .await
        .unwrap();
    let session = Arc::new(
        Session::new("p1", conn, facts)
            .with_control(ControlTarget::new(profile.clone(), Some(secret))),
    );
    let marker = "LOG_MARKER_5e2b";
    let failed = run(&session, &format!("SELEC '{marker}' FROM nowhere"), None).await;
    assert_eq!(failed["outcome"], "failed");
    assert!(
        failed["error"]["driverMessage"]
            .as_str()
            .unwrap()
            .contains(marker),
        "the server quotes the SQL in its message"
    );
    let ok = run(&session, &format!("SELECT '{marker}'"), None).await;
    assert_eq!(ok["outcome"], "succeeded");
    let stopped = run(
        &session,
        "SELECT SLEEP(5)",
        Some(Duration::from_millis(200)),
    )
    .await;
    assert_eq!(stopped["outcome"], "cancelled");

    let out = String::from_utf8(buf.0.lock().unwrap().clone()).unwrap();
    for expected in [
        "\"connected\"",
        "\"mysql_code\":1064",
        "\"cancel requested\"",
        "\"cancel confirmed\"",
    ] {
        assert!(out.contains(expected), "missing {expected}: {out}");
    }
    // The user name also occurs in log targets (`threshold_lib`), so look for the
    // account forms the server uses. The compose password is `threshold` for the same
    // reason; the e2e run checks a distinctive password against the real log files.
    let account = format!("{}@", profile.username);
    let quoted = format!("'{}'", profile.username);
    let mut secrets = vec![marker, profile.host.as_str(), &account, &quoted, "SLEEP"];
    if !"threshold_lib".contains(password.as_str()) {
        secrets.push(&password);
    }
    for secret in secrets {
        assert!(
            !secret.is_empty() && !out.contains(secret),
            "{secret} in logs: {out}"
        );
    }
}
