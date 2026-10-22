//! B19: network failures between the app and MySQL, injected with toxiproxy (D029):
//! a connection reset mid-statement, a network that goes silent, and a slow link at
//! connect time. Needs `THRESHOLD_TEST_MYSQL_URL` and `THRESHOLD_TEST_TOXIPROXY`
//! (`dev/docker-compose.yml` runs both); skipped when either is unset.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mysql_async::Opts;
use serde_json::{Value, json};
use threshold_lib::db::connection_manager::{self, ControlTarget, Session};
use threshold_lib::db::query_executor::{self, QueryRequest, SinkClosed};
use threshold_lib::persistence::profiles::{Environment, PasswordStorage, ProfileInput, TlsMode};
use threshold_lib::secrets::Secret;
use threshold_lib::streaming::{BatchOutput, ChannelSink, CreditGate, StreamLimits, StreamMessage};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

/// Each test gets its own proxy and port, so they can run in parallel. The proxy
/// forwards to the compose MySQL unless `THRESHOLD_TEST_TOXIPROXY_UPSTREAM` names
/// another service (`mariadb:3306`, B23).
fn upstream() -> String {
    std::env::var("THRESHOLD_TEST_TOXIPROXY_UPSTREAM").unwrap_or_else(|_| "mysql:3306".into())
}

fn env() -> Option<(Opts, String)> {
    let (Ok(url), Ok(api)) = (
        std::env::var("THRESHOLD_TEST_MYSQL_URL"),
        std::env::var("THRESHOLD_TEST_TOXIPROXY"),
    ) else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL / THRESHOLD_TEST_TOXIPROXY not set; skipping");
        return None;
    };
    Some((Opts::from_url(&url).unwrap(), api))
}

/// One HTTP request to the toxiproxy API; returns the status code and body.
async fn api(addr: &str, method: &str, path: &str, body: Option<Value>) -> (u16, String) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("toxiproxy API");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    let status = response
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = response
        .split("\r\n\r\n")
        .nth(1)
        .unwrap_or_default()
        .to_owned();
    (status, body)
}

struct Proxy {
    api: String,
    name: String,
    port: u16,
}

impl Proxy {
    async fn new(api_addr: &str, name: &str, port: u16) -> Self {
        let proxy = Self {
            api: api_addr.to_owned(),
            name: name.to_owned(),
            port,
        };
        let _ = api(&proxy.api, "DELETE", &format!("/proxies/{name}"), None).await;
        let (status, body) = api(
            &proxy.api,
            "POST",
            "/proxies",
            Some(
                json!({"name": name, "listen": format!("0.0.0.0:{port}"), "upstream": upstream()}),
            ),
        )
        .await;
        assert_eq!(status, 201, "create proxy: {body}");
        proxy
    }

    /// Adds a toxic on the server → client direction.
    async fn toxic(&self, kind: &str, attributes: Value) {
        let (status, body) = api(
            &self.api,
            "POST",
            &format!("/proxies/{}/toxics", self.name),
            Some(json!({"type": kind, "stream": "downstream", "attributes": attributes})),
        )
        .await;
        assert_eq!(status, 200, "add toxic: {body}");
    }

    /// Closes every connection through the proxy and refuses new ones.
    async fn disable(&self) {
        let (status, body) = api(
            &self.api,
            "POST",
            &format!("/proxies/{}", self.name),
            Some(json!({"enabled": false})),
        )
        .await;
        assert_eq!(status, 200, "disable: {body}");
    }

    async fn remove(self) {
        let _ = api(
            &self.api,
            "DELETE",
            &format!("/proxies/{}", self.name),
            None,
        )
        .await;
    }

    fn profile(&self, opts: &Opts, connect_timeout_ms: u32) -> ProfileInput {
        ProfileInput {
            name: "network".into(),
            environment: Environment::Local,
            host: "127.0.0.1".into(),
            port: self.port,
            username: opts.user().unwrap_or_default().to_owned(),
            default_schema: opts.db_name().map(str::to_owned),
            tls_mode: TlsMode::Required,
            protected: false,
            password_storage: PasswordStorage::Session,
            connect_timeout_ms,
            query_timeout_ms: None,
        }
    }
}

async fn session(profile: &ProfileInput, opts: &Opts) -> Arc<Session> {
    let pw = Secret::new(opts.pass().unwrap_or_default().to_owned());
    let (conn, facts, _) = connection_manager::connect(profile, Some(&pw))
        .await
        .expect("connect through the proxy");
    Arc::new(
        Session::new("p1", conn, facts).with_control(ControlTarget::new(profile.clone(), Some(pw))),
    )
}

/// Acks every batch; keeps the non-batch messages and counts rows.
#[derive(Clone)]
struct Out {
    gate: Arc<CreditGate>,
    messages: Arc<Mutex<Vec<Value>>>,
}

impl BatchOutput for Out {
    fn send(&self, message: StreamMessage) -> Result<(), SinkClosed> {
        let value = serde_json::to_value(&message).unwrap();
        if value["kind"] == "batch" {
            self.gate.ack(value["seq"].as_u64().unwrap());
            return Ok(());
        }
        self.messages.lock().unwrap().push(value);
        Ok(())
    }
}

/// Runs `sql` to its `ended`, failing the test if that takes longer than `limit`
/// (a hang is the bug these tests look for). `during` runs once the statement is sent.
async fn run<F: Future<Output = ()>>(
    session: &Arc<Session>,
    sql: &str,
    deadline: Option<Duration>,
    limit: Duration,
    during: F,
) -> (Value, Vec<Value>, Duration) {
    let limits = StreamLimits::default();
    let gate = Arc::new(CreditGate::new(limits.credits));
    let out = Out {
        gate: Arc::clone(&gate),
        messages: Arc::default(),
    };
    let sink = ChannelSink::start(1, Some("q".into()), out.clone(), gate, limits).unwrap();
    let (_stop_tx, stop_rx) = mpsc::channel(4);
    let request = QueryRequest {
        query_id: "q".into(),
        sql: sql.into(),
        deadline,
        grace: Duration::from_secs(2),
    };
    let control = Arc::clone(session);
    let started = Instant::now();
    let exec = query_executor::execute(session, request, sink, stop_rx, move || {
        let session = Arc::clone(&control);
        Box::pin(async move { query_executor::kill_query(&session).await })
    });
    let ((), _summary) = tokio::time::timeout(limit, async { tokio::join!(during, exec) })
        .await
        .unwrap_or_else(|_| panic!("no `ended` within {limit:?}: the run hung"));
    let messages = out.messages.lock().unwrap().clone();
    let ended = messages.last().cloned().unwrap();
    assert_eq!(ended["kind"], "ended");
    (ended, messages, started.elapsed())
}

#[tokio::test]
async fn a_reset_connection_mid_statement_is_outcome_unknown_and_discards_the_session() {
    let Some((opts, api_addr)) = env() else {
        return;
    };
    let proxy = Proxy::new(&api_addr, "b19_reset", 33310).await;
    let profile = proxy.profile(&opts, 5_000);
    let s = session(&profile, &opts).await;
    let (ended, _, elapsed) = run(
        &s,
        "SELECT SLEEP(5)",
        None,
        Duration::from_secs(20),
        async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            proxy.disable().await;
        },
    )
    .await;
    assert_eq!(ended["outcome"], "outcome_unknown", "{ended}");
    assert_eq!(ended["error"]["retrySafety"], "unsafe");
    assert!(
        elapsed < Duration::from_secs(3),
        "noticed at once: {elapsed:?}"
    );
    assert!(!s.is_usable().await);
    proxy.remove().await;
}

#[tokio::test]
async fn a_reset_while_rows_stream_is_outcome_unknown_with_the_rows_so_far() {
    let Some((opts, api_addr)) = env() else {
        return;
    };
    let proxy = Proxy::new(&api_addr, "b19_stream", 33311).await;
    let profile = proxy.profile(&opts, 5_000);
    let s = session(&profile, &opts).await;
    // Cross joins, not a recursive CTE: MariaDB caps recursion at 1000 (D033).
    let d = "(SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL \
             SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL \
             SELECT 8 UNION ALL SELECT 9)";
    let sql = format!(
        "SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d + 100000 * g.d \
         + 1000000 * h.d AS i, REPEAT('x', 50) FROM {d} a, {d} b, {d} c, {d} e, {d} f, {d} g, \
         {d} h LIMIT 3000000"
    );
    let sql = sql.as_str();
    let (ended, _, _) = run(&s, sql, None, Duration::from_secs(30), async {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        proxy.disable().await;
    })
    .await;
    assert_eq!(ended["outcome"], "outcome_unknown", "{ended}");
    let rows = ended["rows"].as_u64().unwrap();
    assert!(rows > 0 && rows < 3_000_000, "partial rows: {rows}");
    proxy.remove().await;
}

#[tokio::test]
async fn a_silent_network_hits_the_deadline_and_never_hangs() {
    let Some((opts, api_addr)) = env() else {
        return;
    };
    let proxy = Proxy::new(&api_addr, "b19_silent", 33312).await;
    // Short connect limit: the control connection for KILL QUERY goes through the same
    // silent proxy.
    let profile = proxy.profile(&opts, 1_500);
    let s = session(&profile, &opts).await;
    let deadline = Duration::from_secs(1);
    // From now on everything from the server is held; nothing is closed (existing links
    // included).
    proxy.toxic("timeout", json!({"timeout": 0})).await;
    let (ended, messages, elapsed) = run(
        &s,
        "SELECT 1",
        Some(deadline),
        Duration::from_secs(20),
        async {},
    )
    .await;
    assert!(
        messages.iter().any(|m| m["kind"] == "cancelFailed"),
        "KILL could not be delivered: {messages:?}"
    );
    assert_eq!(ended["outcome"], "timed_out", "{ended}");
    assert_eq!(ended["cancel"]["status"], "failed");
    assert!(
        !s.is_usable().await,
        "an abandoned statement leaves the session unusable"
    );
    // deadline + control connect limit + grace, with slack.
    assert!(elapsed < Duration::from_secs(8), "ended after {elapsed:?}");
    proxy.remove().await;
}

#[tokio::test]
async fn a_slow_link_at_connect_time_stops_at_the_connect_limit() {
    let Some((opts, api_addr)) = env() else {
        return;
    };
    let proxy = Proxy::new(&api_addr, "b19_slow", 33313).await;
    proxy.toxic("latency", json!({"latency": 5_000})).await;
    let profile = proxy.profile(&opts, 1_000);
    let pw = Secret::new(opts.pass().unwrap_or_default().to_owned());
    let started = Instant::now();
    let Err(err) = connection_manager::connect(&profile, Some(&pw)).await else {
        panic!("expected the connect limit to stop a 5 s link");
    };
    let elapsed = started.elapsed();
    let err = serde_json::to_value(&err).unwrap();
    assert_eq!(err["category"], "timeout", "{err}");
    assert_eq!(err["reason"], "connect_timeout");
    assert!(
        elapsed >= Duration::from_millis(1_000) && elapsed < Duration::from_millis(2_000),
        "{elapsed:?}"
    );
    proxy.remove().await;
}
