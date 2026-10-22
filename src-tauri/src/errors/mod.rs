//! App-level error contract (TECHNICAL_ARCHITECTURE §7, D018).
//!
//! Rust classifies; the UI owns wording and which actions are offered. `summary` is a
//! neutral fallback, never the raw driver text, and `suggestion` is set only where it
//! is grounded in a known category or MySQL error code. Driver/server text travels in
//! `driver_message` for the details view and is never parsed for meaning.

use std::fmt;
use std::io;

use serde::Serialize;

use crate::db::cancellation::CancelError;
use crate::secrets::SecretError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCategory {
    Connection,
    Authentication,
    Tls,
    Timeout,
    Cancelled,
    Sql,
    Permission,
    Protocol,
    Storage,
    Internal,
    /// The connection dropped after a statement was sent: it may or may not have run.
    OutcomeUnknown,
    /// Input rejected before anything was attempted (D018 addition).
    Validation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Connect,
    Authenticate,
    Execute,
    Receive,
    Cancel,
    Persist,
}

/// Whether repeating the operation is known to be harmless. Never acted on
/// automatically (no SQL retries); it only decides whether the UI may offer Retry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RetrySafety {
    Safe,
    Unsafe,
    Unknown,
}

/// The error crossing IPC. Boxed so `Result<T, AppError>` stays small; fields are
/// reached through `Deref` (`err.category`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct AppError(Box<AppErrorData>);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorData {
    pub category: ErrorCategory,
    pub summary: String,
    pub phase: Phase,
    /// Machine-readable sub-cause within the category (e.g. `refused`, `dns`), so the UI
    /// can word distinct messages without parsing driver text (D018 addition).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mysql_code: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sql_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver_message: Option<String>,
    pub retry_safety: RetrySafety,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
}

impl std::ops::Deref for AppError {
    type Target = AppErrorData;
    fn deref(&self) -> &AppErrorData {
        &self.0
    }
}

impl std::ops::DerefMut for AppError {
    fn deref_mut(&mut self) -> &mut AppErrorData {
        &mut self.0
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}/{:?}: {}", self.category, self.phase, self.summary)
    }
}

impl std::error::Error for AppError {}

/// What was happening when a driver error occurred.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ErrorContext {
    pub phase: Phase,
    /// A statement reached (or may have reached) the server. A lost connection after
    /// this point makes the outcome unknown.
    pub statement_sent: bool,
}

impl ErrorContext {
    pub const CONNECT: Self = Self {
        phase: Phase::Connect,
        statement_sent: false,
    };
    pub const EXECUTE: Self = Self {
        phase: Phase::Execute,
        statement_sent: true,
    };
    pub const RECEIVE: Self = Self {
        phase: Phase::Receive,
        statement_sent: true,
    };
}

impl AppError {
    pub fn new(category: ErrorCategory, phase: Phase) -> Self {
        Self(Box::new(AppErrorData {
            category,
            summary: default_summary(category).into(),
            phase,
            reason: None,
            mysql_code: None,
            sql_state: None,
            driver_message: None,
            retry_safety: default_retry(category, phase),
            query_id: None,
            elapsed_ms: None,
            suggestion: default_suggestion(category).map(Into::into),
        }))
    }

    pub fn validation(field: &'static str, message: impl Into<String>) -> Self {
        let mut e = Self::new(ErrorCategory::Validation, Phase::Persist);
        e.reason = Some(field);
        e.summary = message.into();
        e
    }

    pub fn internal(message: impl Into<String>) -> Self {
        let mut e = Self::new(ErrorCategory::Internal, Phase::Execute);
        e.driver_message = Some(message.into());
        e
    }

    /// A client-side deadline expired (connect/authenticate or execution).
    pub fn timeout(phase: Phase, elapsed_ms: u64) -> Self {
        let mut e = Self::new(ErrorCategory::Timeout, phase);
        e.elapsed_ms = Some(elapsed_ms);
        e
    }

    pub fn with_reason(mut self, reason: &'static str) -> Self {
        self.reason = Some(reason);
        self
    }

    pub fn with_query(mut self, query_id: impl Into<String>, elapsed_ms: u64) -> Self {
        self.query_id = Some(query_id.into());
        self.elapsed_ms = Some(elapsed_ms);
        self
    }

    /// Classifies a `mysql_async` error. Classification uses only typed data (error
    /// variants, MySQL codes, `io::ErrorKind`), never message text.
    pub fn from_mysql(err: &mysql_async::Error, ctx: ErrorContext) -> Self {
        use mysql_async::{DriverError, Error, IoError};
        match err {
            Error::Server(server) => {
                let (category, reason) = classify_server_code(server.code, ctx);
                let phase = match category {
                    ErrorCategory::Authentication => Phase::Authenticate,
                    _ => ctx.phase,
                };
                let mut e = Self::new(category, phase);
                e.reason = reason;
                e.mysql_code = Some(server.code);
                e.sql_state = Some(server.state.clone());
                e.driver_message = Some(server.message.clone());
                e.retry_safety = server_retry_safety(server.code, category, phase);
                if let Some(s) = code_suggestion(server.code) {
                    e.suggestion = Some(s.into());
                }
                e
            }
            Error::Io(IoError::Tls(tls)) => {
                let mut e = Self::new(ErrorCategory::Tls, Phase::Connect).with_reason("handshake");
                e.driver_message = Some(tls.to_string());
                e
            }
            // tokio-rustls reports certificate/handshake failures as io::Error wrapping
            // a rustls::Error, not as IoError::Tls.
            Error::Io(IoError::Io(io)) if is_tls_io(io) => {
                let mut e =
                    Self::new(ErrorCategory::Tls, Phase::Connect).with_reason(tls_reason(io));
                e.driver_message = Some(io.to_string());
                e
            }
            Error::Io(IoError::Io(io)) => connection_lost(ctx, Some(io), io.to_string()),
            Error::Driver(DriverError::ConnectionClosed) => {
                connection_lost(ctx, None, "connection closed".into())
            }
            Error::Driver(DriverError::NoClientSslFlagFromServer) => {
                let mut e =
                    Self::new(ErrorCategory::Tls, Phase::Connect).with_reason("server_without_tls");
                e.driver_message = Some(err.to_string());
                e
            }
            Error::Driver(
                DriverError::UnknownAuthPlugin { .. }
                | DriverError::MysqlOldPasswordDisabled
                | DriverError::CleartextPluginDisabled,
            ) => {
                let mut e = Self::new(ErrorCategory::Authentication, Phase::Authenticate)
                    .with_reason("auth_plugin");
                e.driver_message = Some(err.to_string());
                e
            }
            Error::Driver(_) => {
                // Unexpected packets etc.: the session can no longer be trusted.
                let mut e = Self::new(ErrorCategory::Protocol, ctx.phase);
                e.driver_message = Some(err.to_string());
                if ctx.statement_sent {
                    e.retry_safety = RetrySafety::Unknown;
                }
                e
            }
            Error::Url(_) | Error::Other(_) => Self::internal(err.to_string()),
        }
    }
}

fn connection_lost(ctx: ErrorContext, io: Option<&io::Error>, message: String) -> AppError {
    let reason = io.map(|e| io_reason(e.kind()));
    let mut e = if ctx.statement_sent {
        AppError::new(ErrorCategory::OutcomeUnknown, ctx.phase)
    } else if io.is_some_and(|e| e.kind() == io::ErrorKind::TimedOut) {
        AppError::new(ErrorCategory::Timeout, ctx.phase)
    } else {
        AppError::new(ErrorCategory::Connection, ctx.phase)
    };
    e.reason = reason.or(Some("closed"));
    e.driver_message = Some(message);
    e
}

fn rustls_error(io: &io::Error) -> Option<&rustls::Error> {
    io.get_ref()
        .and_then(|inner| inner.downcast_ref::<rustls::Error>())
}

fn is_tls_io(io: &io::Error) -> bool {
    rustls_error(io).is_some()
}

/// `certificate` for verification failures (untrusted issuer, wrong name, expired),
/// `handshake` for everything else.
fn tls_reason(io: &io::Error) -> &'static str {
    match rustls_error(io) {
        Some(rustls::Error::InvalidCertificate(_)) => "certificate",
        _ => "handshake",
    }
}

fn io_reason(kind: io::ErrorKind) -> &'static str {
    use io::ErrorKind::*;
    match kind {
        ConnectionRefused => "refused",
        TimedOut => "timed_out",
        ConnectionReset | ConnectionAborted | BrokenPipe | UnexpectedEof => "reset",
        HostUnreachable | NetworkUnreachable | AddrNotAvailable => "unreachable",
        // `ToSocketAddrs` reports a failed name lookup as an uncategorised error.
        NotFound | Other => "dns_or_io",
        // Failed name lookups are `ErrorKind::Uncategorized`, which is not nameable on
        // stable Rust; recognise it by the kind's own name (typed data, not message text).
        kind if format!("{kind:?}") == "Uncategorized" => "dns_or_io",
        _ => "io",
    }
}

/// MySQL/MariaDB server error codes by category. Anything unlisted is `sql`.
fn classify_server_code(code: u16, ctx: ErrorContext) -> (ErrorCategory, Option<&'static str>) {
    use ErrorCategory::*;
    match code {
        // ER_ACCESS_DENIED_ERROR, ER_ACCESS_DENIED_NO_PASSWORD_ERROR, ER_NOT_SUPPORTED_AUTH_MODE
        1045 | 1698 | 1251 => (Authentication, None),
        // ER_HOST_NOT_PRIVILEGED: the account may not connect from this host.
        1130 => (Permission, Some("host_not_allowed")),
        // DB/table/column/specific/routine privileges, KILL denied.
        1044 | 1142 | 1143 | 1227 | 1370 | 1095 => (Permission, None),
        // ER_CON_COUNT_ERROR, ER_TOO_MANY_USER_CONNECTIONS, ER_USER_LIMIT_REACHED
        1040 | 1203 | 1226 => (Connection, Some("too_many_connections")),
        // ER_HOST_IS_BLOCKED
        1129 => (Connection, Some("host_blocked")),
        // ER_SERVER_SHUTDOWN, ER_CONNECTION_KILLED (MariaDB): if a statement was running
        // its fate is unknown.
        1053 | 1927 if ctx.statement_sent => (OutcomeUnknown, Some("server_shutdown")),
        1053 | 1927 => (Connection, Some("server_shutdown")),
        // ER_QUERY_INTERRUPTED (KILL QUERY)
        1317 => (Cancelled, None),
        // ER_QUERY_TIMEOUT (MySQL max_execution_time), ER_STATEMENT_TIMEOUT (MariaDB)
        3024 | 1969 => (Timeout, Some("server_execution_limit")),
        // ER_LOCK_WAIT_TIMEOUT
        1205 => (Timeout, Some("lock_wait")),
        // ER_SECURE_TRANSPORT_REQUIRED
        3159 => (Tls, Some("server_requires_tls")),
        // ER_LOCK_DEADLOCK: the transaction was rolled back.
        1213 => (Sql, Some("deadlock")),
        // ER_BAD_DB_ERROR
        1049 => (Sql, Some("unknown_database")),
        _ => (Sql, None),
    }
}

/// Server errors that reject a statement before it changes anything.
const REJECTED_BEFORE_EXECUTION: &[u16] = &[
    1046, // ER_NO_DB_ERROR
    1049, // ER_BAD_DB_ERROR
    1054, // ER_BAD_FIELD_ERROR
    1064, // ER_PARSE_ERROR
    1146, // ER_NO_SUCH_TABLE
    1044, 1142, 1143, 1227, 1370, // privilege checks
];

fn server_retry_safety(code: u16, category: ErrorCategory, phase: Phase) -> RetrySafety {
    match (category, phase) {
        (ErrorCategory::OutcomeUnknown, _) => RetrySafety::Unsafe,
        (_, Phase::Connect | Phase::Authenticate) => RetrySafety::Safe,
        _ if REJECTED_BEFORE_EXECUTION.contains(&code) => RetrySafety::Safe,
        _ => RetrySafety::Unknown,
    }
}

fn default_retry(category: ErrorCategory, phase: Phase) -> RetrySafety {
    match (category, phase) {
        (ErrorCategory::OutcomeUnknown, _) => RetrySafety::Unsafe,
        (ErrorCategory::Validation | ErrorCategory::Storage, _) => RetrySafety::Safe,
        (_, Phase::Connect | Phase::Authenticate | Phase::Persist) => RetrySafety::Safe,
        _ => RetrySafety::Unknown,
    }
}

fn default_summary(category: ErrorCategory) -> &'static str {
    use ErrorCategory::*;
    match category {
        Connection => "Could not reach the database server",
        Authentication => "Could not authenticate with this account",
        Tls => "The secure connection could not be established",
        Timeout => "The operation took longer than its time limit",
        Cancelled => "The query was cancelled",
        Sql => "MySQL reported an error for this statement",
        Permission => "This account is not allowed to do that",
        Protocol => "The connection returned unexpected data and was closed",
        Storage => "Local app data could not be read or saved",
        Internal => "Something went wrong inside Threshold SQL",
        OutcomeUnknown => "Connection lost before the operation could be confirmed",
        Validation => "Some values are not valid",
    }
}

/// Category-level suggestions taken from UX_SPEC §4; nothing speculative.
fn default_suggestion(category: ErrorCategory) -> Option<&'static str> {
    match category {
        ErrorCategory::Authentication => {
            Some("Check the username, password and permissions, then test the connection again.")
        }
        ErrorCategory::OutcomeUnknown => Some(
            "The database may have completed some or all of the operation. Threshold SQL has not \
             retried it. Reconnect and inspect the affected data before running it again.",
        ),
        _ => None,
    }
}

fn code_suggestion(code: u16) -> Option<&'static str> {
    match code {
        1049 => Some("Check the default schema in the connection profile."),
        1213 => Some("The transaction was rolled back; none of its changes were kept."),
        _ => None,
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        let mut e = Self::new(ErrorCategory::Storage, Phase::Persist);
        e.driver_message = Some(err.to_string());
        e
    }
}

impl From<CancelError> for AppError {
    fn from(err: CancelError) -> Self {
        let (category, reason, code, message) = match err {
            CancelError::Permission {
                mysql_code,
                message,
            } => (
                ErrorCategory::Permission,
                None,
                Some(mysql_code),
                Some(message),
            ),
            CancelError::TargetGone {
                mysql_code,
                message,
            } => (
                ErrorCategory::Cancelled,
                Some("target_gone"),
                Some(mysql_code),
                Some(message),
            ),
            CancelError::Server {
                mysql_code,
                message,
            } => (ErrorCategory::Sql, None, Some(mysql_code), Some(message)),
            CancelError::Connection(message) => (
                ErrorCategory::Connection,
                Some("control_connection"),
                None,
                Some(message),
            ),
            CancelError::Timeout => (
                ErrorCategory::Timeout,
                Some("control_connection"),
                None,
                None,
            ),
        };
        let mut e = Self::new(category, Phase::Cancel);
        e.summary = "The cancellation request could not be delivered".into();
        e.reason = reason;
        e.mysql_code = code;
        e.driver_message = message;
        e.retry_safety = RetrySafety::Safe;
        e
    }
}

impl From<SecretError> for AppError {
    fn from(err: SecretError) -> Self {
        match err {
            SecretError::KeyringUnavailable { reason } => {
                let mut e = Self::new(ErrorCategory::Storage, Phase::Persist)
                    .with_reason("keyring_unavailable");
                e.summary = "The system credential store is not available".into();
                e.driver_message = Some(reason);
                e
            }
            SecretError::Keyring { reason } => {
                let mut e =
                    Self::new(ErrorCategory::Storage, Phase::Persist).with_reason("keyring");
                e.driver_message = Some(reason);
                e
            }
            SecretError::InvalidAccount => Self::validation("account", "Invalid credential key"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mysql_async::{DriverError, Error, IoError, ServerError};

    fn server(code: u16) -> Error {
        Error::Server(ServerError {
            code,
            message: "server text".into(),
            state: "HY000".into(),
        })
    }

    fn io(kind: io::ErrorKind) -> Error {
        Error::Io(IoError::Io(io::Error::new(kind, "io text")))
    }

    /// (error, context, category, phase, retry, reason)
    #[test]
    fn classification_table() {
        use ErrorCategory as C;
        use Phase as P;
        use RetrySafety as R;
        type Case = (Error, ErrorContext, C, P, R, Option<&'static str>);
        let cases: Vec<Case> = vec![
            (
                server(1045),
                ErrorContext::CONNECT,
                C::Authentication,
                P::Authenticate,
                R::Safe,
                None,
            ),
            (
                server(1698),
                ErrorContext::CONNECT,
                C::Authentication,
                P::Authenticate,
                R::Safe,
                None,
            ),
            (
                server(1130),
                ErrorContext::CONNECT,
                C::Permission,
                P::Connect,
                R::Safe,
                Some("host_not_allowed"),
            ),
            (
                server(1044),
                ErrorContext::CONNECT,
                C::Permission,
                P::Connect,
                R::Safe,
                None,
            ),
            (
                server(1142),
                ErrorContext::EXECUTE,
                C::Permission,
                P::Execute,
                R::Safe,
                None,
            ),
            (
                server(1040),
                ErrorContext::CONNECT,
                C::Connection,
                P::Connect,
                R::Safe,
                Some("too_many_connections"),
            ),
            (
                server(1049),
                ErrorContext::CONNECT,
                C::Sql,
                P::Connect,
                R::Safe,
                Some("unknown_database"),
            ),
            (
                server(1064),
                ErrorContext::EXECUTE,
                C::Sql,
                P::Execute,
                R::Safe,
                None,
            ),
            (
                server(1062),
                ErrorContext::EXECUTE,
                C::Sql,
                P::Execute,
                R::Unknown,
                None,
            ),
            (
                server(1213),
                ErrorContext::EXECUTE,
                C::Sql,
                P::Execute,
                R::Unknown,
                Some("deadlock"),
            ),
            (
                server(1317),
                ErrorContext::RECEIVE,
                C::Cancelled,
                P::Receive,
                R::Unknown,
                None,
            ),
            (
                server(3024),
                ErrorContext::EXECUTE,
                C::Timeout,
                P::Execute,
                R::Unknown,
                Some("server_execution_limit"),
            ),
            (
                server(1205),
                ErrorContext::EXECUTE,
                C::Timeout,
                P::Execute,
                R::Unknown,
                Some("lock_wait"),
            ),
            (
                server(3159),
                ErrorContext::CONNECT,
                C::Tls,
                P::Connect,
                R::Safe,
                Some("server_requires_tls"),
            ),
            (
                server(1053),
                ErrorContext::EXECUTE,
                C::OutcomeUnknown,
                P::Execute,
                R::Unsafe,
                Some("server_shutdown"),
            ),
            (
                server(1053),
                ErrorContext::CONNECT,
                C::Connection,
                P::Connect,
                R::Safe,
                Some("server_shutdown"),
            ),
            (
                io(io::ErrorKind::ConnectionRefused),
                ErrorContext::CONNECT,
                C::Connection,
                P::Connect,
                R::Safe,
                Some("refused"),
            ),
            (
                io(io::ErrorKind::TimedOut),
                ErrorContext::CONNECT,
                C::Timeout,
                P::Connect,
                R::Safe,
                Some("timed_out"),
            ),
            (
                io(io::ErrorKind::HostUnreachable),
                ErrorContext::CONNECT,
                C::Connection,
                P::Connect,
                R::Safe,
                Some("unreachable"),
            ),
            (
                io(io::ErrorKind::ConnectionReset),
                ErrorContext::EXECUTE,
                C::OutcomeUnknown,
                P::Execute,
                R::Unsafe,
                Some("reset"),
            ),
            (
                io(io::ErrorKind::UnexpectedEof),
                ErrorContext::RECEIVE,
                C::OutcomeUnknown,
                P::Receive,
                R::Unsafe,
                Some("reset"),
            ),
            (
                Error::Driver(DriverError::ConnectionClosed),
                ErrorContext::EXECUTE,
                C::OutcomeUnknown,
                P::Execute,
                R::Unsafe,
                Some("closed"),
            ),
            (
                Error::Driver(DriverError::ConnectionClosed),
                ErrorContext::CONNECT,
                C::Connection,
                P::Connect,
                R::Safe,
                Some("closed"),
            ),
            (
                Error::Driver(DriverError::PacketOutOfOrder),
                ErrorContext::EXECUTE,
                C::Protocol,
                P::Execute,
                R::Unknown,
                None,
            ),
            (
                Error::Driver(DriverError::NoClientSslFlagFromServer),
                ErrorContext::CONNECT,
                C::Tls,
                P::Connect,
                R::Safe,
                Some("server_without_tls"),
            ),
            (
                Error::Driver(DriverError::CleartextPluginDisabled),
                ErrorContext::CONNECT,
                C::Authentication,
                P::Authenticate,
                R::Safe,
                Some("auth_plugin"),
            ),
        ];
        for (i, (err, ctx, category, phase, retry, reason)) in cases.into_iter().enumerate() {
            let e = AppError::from_mysql(&err, ctx);
            assert_eq!(
                (e.category, e.phase, e.retry_safety, e.reason),
                (category, phase, retry, reason),
                "case {i}: {err:?} in {ctx:?}"
            );
        }
    }

    #[test]
    fn rustls_errors_inside_io_are_tls() {
        let cert = io::Error::new(
            io::ErrorKind::InvalidData,
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer),
        );
        let e = AppError::from_mysql(&Error::Io(IoError::Io(cert)), ErrorContext::CONNECT);
        assert_eq!(
            (e.category, e.phase, e.reason),
            (ErrorCategory::Tls, Phase::Connect, Some("certificate"))
        );
        let other = io::Error::new(
            io::ErrorKind::InvalidData,
            rustls::Error::HandshakeNotComplete,
        );
        let e = AppError::from_mysql(&Error::Io(IoError::Io(other)), ErrorContext::CONNECT);
        assert_eq!(e.reason, Some("handshake"));
        let plain = io::Error::new(io::ErrorKind::InvalidData, "not tls");
        let e = AppError::from_mysql(&Error::Io(IoError::Io(plain)), ErrorContext::CONNECT);
        assert_eq!(e.category, ErrorCategory::Connection);
    }

    #[test]
    fn server_errors_keep_codes_and_text_out_of_the_summary() {
        let e = AppError::from_mysql(&server(1045), ErrorContext::CONNECT);
        assert_eq!(e.mysql_code, Some(1045));
        assert_eq!(e.sql_state.as_deref(), Some("HY000"));
        assert_eq!(e.driver_message.as_deref(), Some("server text"));
        assert!(!e.summary.contains("server text"));
        assert!(
            e.suggestion.is_some(),
            "authentication has a grounded suggestion"
        );
        let sql = AppError::from_mysql(&server(1062), ErrorContext::EXECUTE);
        assert!(
            sql.suggestion.is_none(),
            "no speculative fixes for arbitrary SQL errors"
        );
    }

    #[test]
    fn serialises_to_the_ts_contract() {
        let e = AppError::from_mysql(&server(1205), ErrorContext::EXECUTE).with_query("q-7", 1200);
        let json = serde_json::to_value(&e).unwrap();
        assert_eq!(json["category"], "timeout");
        assert_eq!(json["phase"], "execute");
        assert_eq!(json["retrySafety"], "unknown");
        assert_eq!(json["mysqlCode"], 1205);
        assert_eq!(json["sqlState"], "HY000");
        assert_eq!(json["queryId"], "q-7");
        assert_eq!(json["elapsedMs"], 1200);
        assert_eq!(json["reason"], "lock_wait");
        let outcome =
            serde_json::to_value(AppError::new(ErrorCategory::OutcomeUnknown, Phase::Receive))
                .unwrap();
        assert_eq!(outcome["category"], "outcome_unknown");
        assert_eq!(outcome["retrySafety"], "unsafe");
        assert!(
            outcome.get("mysqlCode").is_none(),
            "absent fields are omitted"
        );
    }

    #[test]
    fn cancel_and_secret_errors_map_into_the_contract() {
        let e: AppError = CancelError::Permission {
            mysql_code: 1095,
            message: "m".into(),
        }
        .into();
        assert_eq!(
            (e.category, e.phase, e.mysql_code),
            (ErrorCategory::Permission, Phase::Cancel, Some(1095))
        );
        let e: AppError = SecretError::KeyringUnavailable {
            reason: "locked".into(),
        }
        .into();
        assert_eq!(
            (e.category, e.reason),
            (ErrorCategory::Storage, Some("keyring_unavailable"))
        );
        let e: AppError = rusqlite::Error::InvalidQuery.into();
        assert_eq!(
            (e.category, e.phase),
            (ErrorCategory::Storage, Phase::Persist)
        );
    }
}
