//! B10: connection test outcomes against the compose MySQL (dev/docker-compose.yml).
//! Needs `THRESHOLD_TEST_MYSQL_URL`; skipped when unset. Each failure must classify
//! distinctly so the UI can show distinct messages.

use mysql_async::Opts;
use threshold_lib::db::connection_manager::test_connection;
use threshold_lib::errors::{ErrorCategory, Phase};
use threshold_lib::persistence::profiles::{Environment, PasswordStorage, ProfileInput, TlsMode};
use threshold_lib::secrets::Secret;

/// Host, port, user, password and schema from the test URL.
fn target() -> Option<(String, u16, String, String, Option<String>)> {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return None;
    };
    let o = Opts::from_url(&url).expect("valid THRESHOLD_TEST_MYSQL_URL");
    Some((
        o.ip_or_hostname().to_owned(),
        o.tcp_port(),
        o.user().unwrap_or_default().to_owned(),
        o.pass().unwrap_or_default().to_owned(),
        o.db_name().map(str::to_owned),
    ))
}

fn profile(
    host: &str,
    port: u16,
    user: &str,
    schema: Option<String>,
    tls: TlsMode,
) -> ProfileInput {
    ProfileInput {
        name: "test".into(),
        environment: Environment::Local,
        host: host.into(),
        port,
        username: user.into(),
        default_schema: schema,
        tls_mode: tls,
        protected: false,
        password_storage: PasswordStorage::None,
        connect_timeout_ms: 3_000,
        query_timeout_ms: None,
    }
}

#[tokio::test]
async fn success_reports_server_facts_and_tls_state() {
    let Some((host, port, user, pass, schema)) = target() else {
        return;
    };
    let pw = Secret::new(pass);

    let encrypted = test_connection(
        &profile(&host, port, &user, schema.clone(), TlsMode::Required),
        Some(&pw),
    )
    .await
    .expect("TLS required (self-signed accepted) connects");
    let version = &encrypted.facts.server_version;
    assert!(
        version.starts_with("8.") || version.contains("MariaDB"),
        "{version}"
    );
    assert!(
        encrypted
            .facts
            .current_user
            .starts_with(&format!("{user}@"))
    );
    assert!(encrypted.facts.tls_cipher.is_some(), "session is encrypted");
    eprintln!("required: {encrypted:?}");

    let plain = test_connection(
        &profile(&host, port, &user, schema, TlsMode::Disabled),
        Some(&pw),
    )
    .await
    .expect("explicitly disabled TLS connects");
    assert_eq!(plain.facts.tls_cipher, None, "no TLS when disabled");
}

#[tokio::test]
async fn wrong_password_is_an_authentication_error() {
    let Some((host, port, user, _, schema)) = target() else {
        return;
    };
    let err = test_connection(
        &profile(&host, port, &user, schema, TlsMode::Required),
        Some(&Secret::new("wrong".into())),
    )
    .await
    .unwrap_err();
    assert_eq!(
        (err.category, err.phase, err.mysql_code),
        (
            ErrorCategory::Authentication,
            Phase::Authenticate,
            Some(1045)
        )
    );
    assert!(
        !format!("{err:?}").contains("wrong\""),
        "password never in the error"
    );
    assert!(err.elapsed_ms.is_some());
}

#[tokio::test]
async fn self_signed_certificate_fails_identity_verification_without_downgrade() {
    let Some((host, port, user, pass, schema)) = target() else {
        return;
    };
    let err = test_connection(
        &profile(&host, port, &user, schema, TlsMode::VerifyIdentity),
        Some(&Secret::new(pass)),
    )
    .await
    .unwrap_err();
    assert_eq!(
        (err.category, err.phase),
        (ErrorCategory::Tls, Phase::Connect),
        "{err:?}"
    );
    eprintln!("verify_identity: {:?}", err.driver_message);

    // Verify CA fails too: the container's CA is not trusted (B19).
    let (host, port, user, pass, schema) = target().unwrap();
    let err = test_connection(
        &profile(&host, port, &user, schema, TlsMode::VerifyCa),
        Some(&Secret::new(pass)),
    )
    .await
    .unwrap_err();
    assert_eq!(
        (err.category, err.phase),
        (ErrorCategory::Tls, Phase::Connect),
        "{err:?}"
    );
}

#[tokio::test]
async fn refused_port_is_a_connection_error() {
    let Some((host, _, user, _, _)) = target() else {
        return;
    };
    let err = test_connection(&profile(&host, 1, &user, None, TlsMode::Disabled), None)
        .await
        .unwrap_err();
    assert_eq!(
        (err.category, err.reason),
        (ErrorCategory::Connection, Some("refused")),
        "{err:?}"
    );
}

#[tokio::test]
async fn unknown_host_is_a_connection_error() {
    if target().is_none() {
        return;
    }
    let err = test_connection(
        &profile("no-such-host.invalid", 3306, "u", None, TlsMode::Disabled),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(err.category, ErrorCategory::Connection, "{err:?}");
    eprintln!("dns: {:?} {:?}", err.reason, err.driver_message);
}

#[tokio::test]
async fn unroutable_host_times_out_at_the_connect_limit() {
    if target().is_none() {
        return;
    }
    let mut p = profile("10.255.255.1", 3306, "u", None, TlsMode::Disabled);
    p.connect_timeout_ms = 1_500;
    let started = std::time::Instant::now();
    let err = test_connection(&p, None).await.unwrap_err();
    let took = started.elapsed();
    // Either our deadline fires or the OS reports no route; both are not "refused".
    assert!(
        matches!(
            err.category,
            ErrorCategory::Timeout | ErrorCategory::Connection
        ) && err.reason != Some("refused"),
        "{err:?}"
    );
    assert!(
        took.as_millis() < 3_000,
        "bounded by the connect timeout, took {took:?}"
    );
    eprintln!(
        "unroutable: {:?} {:?} after {took:?}",
        err.category, err.reason
    );
}
