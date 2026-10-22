//! Opening MySQL connections from a profile (B10). Per-tab sessions arrive with B11.
//!
//! The profile's TLS policy is applied exactly as chosen: nothing is retried with a
//! weaker mode when the handshake fails (TECHNICAL_ARCHITECTURE §8).

use std::time::{Duration, Instant};

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts, OptsBuilder, SslOpts};
use serde::Serialize;

use crate::errors::{AppError, ErrorContext, Phase};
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

/// Outcome of a successful connection test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResult {
    pub elapsed_ms: u64,
    pub server_version: String,
    pub current_user: String,
    pub connection_id: u32,
    pub tls_mode: TlsMode,
    /// TLS cipher reported by the server for this session; `None` = not encrypted.
    pub tls_cipher: Option<String>,
}

/// Connects with the profile's settings within its connect timeout, reads a few facts
/// and disconnects. Errors carry the phase and elapsed time.
pub async fn test_connection(
    profile: &ProfileInput,
    password: Option<&Secret>,
) -> Result<TestConnectionResult, AppError> {
    let started = Instant::now();
    let elapsed = || u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let limit = Duration::from_millis(u64::from(profile.connect_timeout_ms));
    let opts = opts(profile, password);

    let connect = async {
        let conn = Conn::new(opts)
            .await
            .map_err(|e| AppError::from_mysql(&e, ErrorContext::CONNECT))?;
        Ok::<_, AppError>(conn)
    };
    let mut conn = match tokio::time::timeout(limit, connect).await {
        Ok(Ok(conn)) => conn,
        Ok(Err(mut err)) => {
            err.elapsed_ms = Some(elapsed());
            return Err(err);
        }
        Err(_) => {
            return Err(AppError::timeout(Phase::Connect, elapsed()).with_reason("connect_timeout"));
        }
    };

    let facts = async {
        let (version, user): (String, String) = conn
            .query_first("SELECT VERSION(), CURRENT_USER()")
            .await?
            .unwrap_or_default();
        let cipher: Option<(String, String)> = conn
            .query_first("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
            .await?;
        Ok::<_, mysql_async::Error>((
            version,
            user,
            cipher.map(|(_, c)| c).filter(|c| !c.is_empty()),
        ))
    };
    let result = tokio::time::timeout(limit, facts).await;
    let id = conn.id();
    // Best effort: the test outcome is already known.
    let _ = conn.disconnect().await;
    match result {
        Ok(Ok((server_version, current_user, tls_cipher))) => Ok(TestConnectionResult {
            elapsed_ms: elapsed(),
            server_version,
            current_user,
            connection_id: id,
            tls_mode: profile.tls_mode,
            tls_cipher,
        }),
        Ok(Err(e)) => {
            let mut err = AppError::from_mysql(
                &e,
                ErrorContext {
                    phase: Phase::Connect,
                    statement_sent: false,
                },
            );
            err.elapsed_ms = Some(elapsed());
            Err(err)
        }
        Err(_) => Err(AppError::timeout(Phase::Connect, elapsed()).with_reason("connect_timeout")),
    }
}
