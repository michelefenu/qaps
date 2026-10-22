//! MySQL connections from a profile (B10) and per-tab sessions (B11).
//!
//! The profile's TLS policy is applied exactly as chosen: nothing is retried with a
//! weaker mode when the handshake fails (TECHNICAL_ARCHITECTURE §8).
//!
//! Sessions (TECHNICAL_ARCHITECTURE §4): each query tab owns one MySQL connection,
//! identified by an app-generated id that every command must present. Operations on a
//! session are serialised; a connection/protocol failure makes it unusable for good
//! (no silent reconnect: session state such as transactions would be lost).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts, OptsBuilder, SslOpts};
use serde::Serialize;

use crate::errors::{AppError, ErrorCategory, ErrorContext, Phase};
use crate::persistence::profiles::{ProfileInput, TlsMode};
use crate::secrets::Secret;

/// Connection options for `profile`. The password is copied into the driver's options
/// for the handshake only; it is never logged or persisted from here.
pub fn opts(profile: &ProfileInput, password: Option<&Secret>) -> Opts {
    let builder = OptsBuilder::default()
        .ip_or_hostname(profile.host.clone())
        .tcp_port(profile.port)
        // Always TCP: a `localhost` profile must not silently switch to a Unix socket.
        .prefer_socket(false)
        .user(Some(profile.username.clone()))
        .pass(password.map(|p| p.expose().to_owned()))
        .db_name(profile.default_schema.clone())
        .ssl_opts(ssl_opts(profile.tls_mode));
    builder.into()
}

pub fn ssl_opts(mode: TlsMode) -> Option<SslOpts> {
    match mode {
        TlsMode::VerifyIdentity => Some(SslOpts::default()),
        TlsMode::VerifyCa => Some(SslOpts::default().with_danger_skip_domain_validation(true)),
        TlsMode::Required => Some(SslOpts::default().with_danger_accept_invalid_certs(true)),
        TlsMode::Disabled => None,
    }
}

/// What the server reported right after connecting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerFacts {
    pub server_version: String,
    pub current_user: String,
    pub connection_id: u32,
    pub tls_mode: TlsMode,
    /// TLS cipher reported by the server for this session; `None` = not encrypted.
    pub tls_cipher: Option<String>,
    /// `DATABASE()` when the connection opened; `None` = no schema selected (B21).
    pub schema: Option<String>,
}

/// Outcome of a successful connection test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResult {
    pub elapsed_ms: u64,
    #[serde(flatten)]
    pub facts: ServerFacts,
}

fn ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// Connects within the profile's connect timeout and reads the server facts. Errors
/// carry the phase and elapsed time.
pub async fn connect(
    profile: &ProfileInput,
    password: Option<&Secret>,
) -> Result<(Conn, ServerFacts, u64), AppError> {
    let started = Instant::now();
    let limit = Duration::from_millis(u64::from(profile.connect_timeout_ms));
    let opts = opts(profile, password);
    let tls_mode = profile.tls_mode;

    let attempt = async {
        let mut conn = Conn::new(opts)
            .await
            .map_err(|e| AppError::from_mysql(&e, ErrorContext::CONNECT))?;
        let facts = async {
            let (version, user, schema): (String, String, Option<String>) = conn
                .query_first("SELECT VERSION(), CURRENT_USER(), DATABASE()")
                .await?
                .unwrap_or_default();
            let cipher: Option<(String, String)> = conn
                .query_first("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
                .await?;
            Ok::<_, mysql_async::Error>((
                version,
                user,
                cipher.map(|(_, c)| c).filter(|c| !c.is_empty()),
                schema,
            ))
        }
        .await;
        match facts {
            Ok((server_version, current_user, tls_cipher, schema)) => {
                let connection_id = conn.id();
                Ok((
                    conn,
                    ServerFacts {
                        server_version,
                        current_user,
                        connection_id,
                        tls_mode,
                        tls_cipher,
                        schema,
                    },
                ))
            }
            Err(e) => {
                let _ = conn.disconnect().await;
                Err(AppError::from_mysql(&e, ErrorContext::CONNECT))
            }
        }
    };
    let result = match tokio::time::timeout(limit, attempt).await {
        Ok(Ok((conn, facts))) => Ok((conn, facts, ms(started))),
        Ok(Err(mut err)) => {
            err.elapsed_ms = Some(ms(started));
            Err(err)
        }
        Err(_) => {
            Err(AppError::timeout(Phase::Connect, ms(started)).with_reason("connect_timeout"))
        }
    };
    // No host or user name: only what the app generated or the server reported.
    match &result {
        Ok((_, facts, elapsed_ms)) => tracing::info!(
            connection_id = facts.connection_id,
            elapsed_ms,
            tls_mode = crate::logging::name(&facts.tls_mode),
            encrypted = facts.tls_cipher.is_some(),
            "connected"
        ),
        Err(err) => crate::logging::error("connect", err),
    }
    result
}

/// Connects, reads the server facts and disconnects.
pub async fn test_connection(
    profile: &ProfileInput,
    password: Option<&Secret>,
) -> Result<TestConnectionResult, AppError> {
    let (conn, facts, elapsed_ms) = connect(profile, password).await?;
    // Best effort: the test outcome is already known.
    let _ = conn.disconnect().await;
    Ok(TestConnectionResult { elapsed_ms, facts })
}

/// A session operation: borrows the connection for the duration of its future.
pub type SessionOp<'c, T> =
    Pin<Box<dyn Future<Output = Result<T, mysql_async::Error>> + Send + 'c>>;

enum Slot {
    Ready(Conn),
    /// The connection failed; the session can only be closed.
    Unusable(AppError),
    Closed,
}

/// What a control connection needs to reach the server a session runs on (KILL QUERY,
/// D008). Captured when the session opens, so Stop works even if the keyring locks
/// meanwhile or the password is never stored (`none`). Lives as long as the session.
pub struct ControlTarget {
    profile: ProfileInput,
    password: Option<Secret>,
}

impl ControlTarget {
    pub fn new(profile: ProfileInput, password: Option<Secret>) -> Self {
        Self { profile, password }
    }

    /// Driver options for a short-lived control connection.
    pub fn opts(&self) -> Opts {
        opts(&self.profile, self.password.as_ref())
    }

    /// Upper bound for connecting plus KILL: the profile's connect timeout.
    pub fn timeout(&self) -> Duration {
        Duration::from_millis(u64::from(self.profile.connect_timeout_ms))
    }
}

/// Whether the connection can still be trusted after an exclusive operation.
#[derive(Debug)]
pub enum Health {
    Usable,
    /// Discard the session (connection lost, desynchronised or cancellation unconfirmed).
    Broken(AppError),
}

/// An exclusive operation: borrows the connection and reports its health with the result.
pub type ExclusiveOp<'c, T> = Pin<Box<dyn Future<Output = (T, Health)> + Send + 'c>>;

/// One MySQL connection with serialised access.
pub struct Session {
    pub id: String,
    pub profile_id: String,
    pub facts: ServerFacts,
    control: Option<ControlTarget>,
    slot: tokio::sync::Mutex<Slot>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("id", &self.id)
            .field("profile_id", &self.profile_id)
            .field("connection_id", &self.facts.connection_id)
            .finish_non_exhaustive()
    }
}

/// Errors after which the connection cannot be trusted any more.
fn breaks_session(err: &AppError) -> bool {
    matches!(
        err.category,
        ErrorCategory::Connection
            | ErrorCategory::OutcomeUnknown
            | ErrorCategory::Protocol
            | ErrorCategory::Timeout
    )
}

impl Session {
    pub fn new(profile_id: impl Into<String>, conn: Conn, facts: ServerFacts) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            profile_id: profile_id.into(),
            facts,
            control: None,
            slot: tokio::sync::Mutex::new(Slot::Ready(conn)),
        }
    }

    /// Attaches what Stop and the execution deadline need for KILL QUERY.
    pub fn with_control(mut self, control: ControlTarget) -> Self {
        self.control = Some(control);
        self
    }

    pub fn control(&self) -> Option<&ControlTarget> {
        self.control.as_ref()
    }

    /// Runs `op` with the connection after any operation already running on this
    /// session. Unlike [`Session::run`], `op` owns timing, cancellation and error
    /// mapping; when it reports [`Health::Broken`] the session becomes unusable.
    pub async fn exclusive<T>(
        &self,
        op: impl for<'c> FnOnce(&'c mut Conn) -> ExclusiveOp<'c, T>,
    ) -> Result<T, AppError> {
        let mut slot = self.slot.lock().await;
        let conn = match &mut *slot {
            Slot::Ready(conn) => conn,
            Slot::Unusable(err) => return Err(unusable(err)),
            Slot::Closed => return Err(stale()),
        };
        let (value, health) = op(conn).await;
        if let Health::Broken(err) = health {
            tracing::warn!(
                session_id = %self.id,
                category = crate::logging::name(&err.category),
                "session unusable"
            );
            *slot = Slot::Unusable(err);
        }
        Ok(value)
    }

    /// Runs `op` on the connection, after any operation already running on this
    /// session. `limit` bounds the whole operation; exceeding it, or a connection or
    /// protocol failure, makes the session unusable. Server-side SQL errors do not.
    pub async fn run<T>(
        &self,
        ctx: ErrorContext,
        limit: Option<Duration>,
        op: impl for<'c> FnOnce(&'c mut Conn) -> SessionOp<'c, T>,
    ) -> Result<T, AppError> {
        let started = Instant::now();
        let mut slot = self.slot.lock().await;
        let conn = match &mut *slot {
            Slot::Ready(conn) => conn,
            Slot::Unusable(err) => return Err(unusable(err)),
            Slot::Closed => return Err(stale()),
        };
        let result = match limit {
            Some(limit) => match tokio::time::timeout(limit, op(conn)).await {
                Ok(r) => r.map_err(|e| AppError::from_mysql(&e, ctx)),
                Err(_) => {
                    Err(AppError::timeout(ctx.phase, ms(started)).with_reason("operation_timeout"))
                }
            },
            None => op(conn).await.map_err(|e| AppError::from_mysql(&e, ctx)),
        };
        match result {
            Ok(v) => Ok(v),
            Err(mut err) => {
                err.elapsed_ms = Some(ms(started));
                if breaks_session(&err) {
                    tracing::warn!(
                        session_id = %self.id,
                        category = crate::logging::name(&err.category),
                        "session unusable"
                    );
                    // The driver connection is dropped here (its own background cleanup).
                    *slot = Slot::Unusable(err.clone());
                }
                Err(err)
            }
        }
    }

    pub async fn is_usable(&self) -> bool {
        matches!(*self.slot.lock().await, Slot::Ready(_))
    }

    /// Disconnects; waits for a running operation on this session to finish first.
    pub async fn close(&self) {
        let mut slot = self.slot.lock().await;
        if let Slot::Ready(conn) = std::mem::replace(&mut *slot, Slot::Closed) {
            let _ = conn.disconnect().await;
        }
    }
}

fn unusable(cause: &AppError) -> AppError {
    let mut e =
        AppError::new(ErrorCategory::Connection, Phase::Execute).with_reason("session_unusable");
    e.summary = "This session's connection failed and cannot be used any more".into();
    e.driver_message = cause.driver_message.clone();
    e
}

fn stale() -> AppError {
    AppError::validation("session", "This session is closed or no longer exists")
}

/// All open query sessions, by app-generated id (Tauri state).
#[derive(Default)]
pub struct Sessions {
    map: Mutex<HashMap<String, Arc<Session>>>,
}

impl Sessions {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Session>>> {
        self.map.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn insert(&self, session: Session) -> Arc<Session> {
        let session = Arc::new(session);
        self.lock().insert(session.id.clone(), Arc::clone(&session));
        session
    }

    /// The session for `id`, which must also belong to `profile_id` when given. Unknown
    /// or mismatched ids are rejected, so a stale tab can never reach another session.
    pub fn get(&self, id: &str, profile_id: Option<&str>) -> Result<Arc<Session>, AppError> {
        let session = self.lock().get(id).cloned().ok_or_else(stale)?;
        if profile_id.is_some_and(|p| p != session.profile_id) {
            return Err(stale());
        }
        Ok(session)
    }

    /// Every open session's id.
    pub fn ids(&self) -> Vec<String> {
        self.lock().keys().cloned().collect()
    }

    pub async fn close(&self, id: &str) -> bool {
        let session = self.lock().remove(id);
        match session {
            Some(s) => {
                s.close().await;
                true
            }
            None => false,
        }
    }

    pub fn ids_for_profile(&self, profile_id: &str) -> Vec<String> {
        self.lock()
            .values()
            .filter(|s| s.profile_id == profile_id)
            .map(|s| s.id.clone())
            .collect()
    }
}
