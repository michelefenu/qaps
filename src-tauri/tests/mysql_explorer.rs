//! B11: schema explorer and query sessions against the compose MySQL.
//! Needs `THRESHOLD_TEST_MYSQL_URL`; skipped when unset.

use std::time::{Duration, Instant};

use mysql_async::prelude::Queryable;
use mysql_async::{Conn, Opts};
use threshold_lib::db::connection_manager::{self, Session, Sessions};
use threshold_lib::db::metadata::{self, Explorer, TableKind};
use threshold_lib::errors::{ErrorCategory, ErrorContext};
use threshold_lib::persistence::profiles::{Environment, PasswordStorage, ProfileInput, TlsMode};
use threshold_lib::secrets::Secret;

fn target() -> Option<(Opts, ProfileInput, Secret)> {
    let Ok(url) = std::env::var("THRESHOLD_TEST_MYSQL_URL") else {
        eprintln!("THRESHOLD_TEST_MYSQL_URL not set; skipping MySQL integration test");
        return None;
    };
    let o = Opts::from_url(&url).expect("valid THRESHOLD_TEST_MYSQL_URL");
    let profile = ProfileInput {
        name: "explorer".into(),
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
    Some((o, profile, pw))
}

async fn open_session(profile: &ProfileInput, pw: &Secret) -> Session {
    let (conn, facts, _) = connection_manager::connect(profile, Some(pw))
        .await
        .expect("connect");
    Session::new("p1", conn, facts)
}

#[tokio::test]
async fn explorer_lists_schemas_tables_views_and_columns() {
    let Some((_, profile, pw)) = target() else {
        return;
    };
    let explorer = Explorer::default();
    let facts = explorer
        .open("p1", &profile, Some(&pw))
        .await
        .expect("open explorer");
    assert!(facts.tls_cipher.is_some());

    let schemas = explorer
        .read("p1", |c| Box::pin(metadata::schemas(c)))
        .await
        .unwrap();
    assert!(!schemas.truncated);
    let names: Vec<_> = schemas
        .items
        .iter()
        .map(|s| (s.name.as_str(), s.system))
        .collect();
    assert!(names.contains(&("threshold_test", false)), "{names:?}");
    assert!(names.contains(&("information_schema", true)), "{names:?}");

    let tables = explorer
        .read("p1", |c| {
            Box::pin(async move { metadata::tables(c, "threshold_test").await })
        })
        .await
        .unwrap();
    let kinds: Vec<_> = tables
        .items
        .iter()
        .map(|t| (t.name.as_str(), t.kind))
        .collect();
    assert_eq!(
        kinds,
        [
            ("codec_ids", TableKind::View),
            ("codec_values", TableKind::Table)
        ]
    );
    assert_eq!(tables.items[1].engine.as_deref(), Some("InnoDB"));

    let columns = explorer
        .read("p1", |c| {
            Box::pin(async move { metadata::columns(c, "threshold_test", "codec_values").await })
        })
        .await
        .unwrap();
    let first: Vec<_> = columns
        .items
        .iter()
        .take(4)
        .map(|c| {
            (
                c.name.as_str(),
                // MariaDB keeps integer display widths (`int(11)`, `bigint(20)`); MySQL
                // 8 dropped them. The explorer shows whatever the server says (D033).
                strip_int_width(&c.column_type),
                c.nullable,
                c.key.as_str(),
            )
        })
        .collect();
    assert_eq!(
        first,
        [
            ("id", "int".to_owned(), false, "PRI"),
            ("dec_max", "decimal(65,30)".to_owned(), true, ""),
            ("dec2", "decimal(10,2)".to_owned(), true, ""),
            ("ubig", "bigint unsigned".to_owned(), true, ""),
        ]
    );
    assert_eq!(columns.items.len(), 20);
    // No defaults are declared in the seed. MariaDB reports the implicit default of a
    // nullable column as the expression `NULL` (a string); MySQL reports SQL NULL (D033).
    assert!(
        columns
            .items
            .iter()
            .all(|c| c.default.is_none() || (c.nullable && c.default.as_deref() == Some("NULL"))),
        "no defaults declared in the seed"
    );

    let missing = explorer
        .read("p1", |c| {
            Box::pin(async move { metadata::columns(c, "threshold_test", "nope").await })
        })
        .await
        .unwrap();
    assert!(missing.items.is_empty(), "unknown table lists no columns");
    assert!(explorer.close("p1").await);
    let err = explorer
        .read("p1", |c| Box::pin(metadata::schemas(c)))
        .await
        .unwrap_err();
    assert_eq!(err.reason, Some("not_connected"));
}

#[tokio::test]
async fn explorer_stays_responsive_while_a_query_session_is_busy() {
    let Some((_, profile, pw)) = target() else {
        return;
    };
    let session = std::sync::Arc::new(open_session(&profile, &pw).await);
    let explorer = Explorer::default();
    explorer.open("p1", &profile, Some(&pw)).await.unwrap();

    let busy = {
        let s = std::sync::Arc::clone(&session);
        tokio::spawn(async move {
            s.run(ErrorContext::EXECUTE, None, |c| {
                Box::pin(c.query_drop("SELECT SLEEP(3)"))
            })
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;

    // The explorer has its own connection: a refresh is not blocked by the query.
    let started = Instant::now();
    let schemas = explorer
        .read("p1", |c| Box::pin(metadata::schemas(c)))
        .await
        .unwrap();
    let refresh = started.elapsed();
    assert!(!schemas.items.is_empty());
    assert!(
        refresh < Duration::from_secs(1),
        "explorer refresh took {refresh:?} while the session was busy"
    );

    // A second operation on the same session waits for the first (serialised).
    let started = Instant::now();
    let one: Option<i64> = session
        .run(ErrorContext::EXECUTE, None, |c| {
            Box::pin(c.query_first("SELECT 1"))
        })
        .await
        .unwrap();
    assert_eq!(one, Some(1));
    assert!(
        started.elapsed() >= Duration::from_millis(2_000),
        "ran only after SLEEP finished: {:?}",
        started.elapsed()
    );
    busy.await.unwrap().unwrap();
    eprintln!("explorer refresh during busy session: {refresh:?}");
}

#[tokio::test]
async fn sql_errors_keep_the_session_but_a_dead_connection_does_not() {
    let Some((opts, profile, pw)) = target() else {
        return;
    };
    let session = open_session(&profile, &pw).await;

    let err = session
        .run(ErrorContext::EXECUTE, None, |c| {
            Box::pin(c.query_drop("SELECT * FROM no_such_table"))
        })
        .await
        .unwrap_err();
    assert_eq!(
        (err.category, err.mysql_code),
        (ErrorCategory::Sql, Some(1146))
    );
    assert!(
        session.is_usable().await,
        "a server-side SQL error leaves the session usable"
    );

    // Kill the whole connection from outside (not just the query).
    let mut control = Conn::new(opts).await.unwrap();
    control
        .query_drop(format!("KILL {}", session.facts.connection_id))
        .await
        .unwrap();
    control.disconnect().await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let err = session
        .run(ErrorContext::EXECUTE, None, |c| {
            Box::pin(c.query_drop("SELECT 1"))
        })
        .await
        .unwrap_err();
    assert!(
        matches!(
            err.category,
            ErrorCategory::OutcomeUnknown | ErrorCategory::Connection
        ),
        "{err:?}"
    );
    assert!(
        !session.is_usable().await,
        "a dead connection makes the session unusable"
    );
    let again = session
        .run(ErrorContext::EXECUTE, None, |c| {
            Box::pin(c.query_drop("SELECT 1"))
        })
        .await
        .unwrap_err();
    assert_eq!(
        again.reason,
        Some("session_unusable"),
        "no silent reconnect"
    );
}

#[tokio::test]
async fn sessions_reject_stale_and_mismatched_ids() {
    let Some((_, profile, pw)) = target() else {
        return;
    };
    let sessions = Sessions::default();
    let s = sessions.insert(open_session(&profile, &pw).await);
    assert!(sessions.get(&s.id, Some("p1")).is_ok());
    assert_eq!(
        sessions
            .get(&s.id, Some("other-profile"))
            .unwrap_err()
            .reason,
        Some("session")
    );
    assert_eq!(
        sessions.get("not-a-session", None).unwrap_err().reason,
        Some("session")
    );
    assert!(sessions.close(&s.id).await);
    assert_eq!(
        sessions.get(&s.id, None).unwrap_err().reason,
        Some("session"),
        "closed ids never come back"
    );
    assert!(!sessions.close(&s.id).await);
}

/// `int(11)` → `int`, `bigint(20) unsigned` → `bigint unsigned`; other types unchanged.
fn strip_int_width(column_type: &str) -> String {
    let lower = column_type.to_ascii_lowercase();
    for int in ["tinyint", "smallint", "mediumint", "bigint", "int"] {
        if let Some(rest) = lower.strip_prefix(&format!("{int}("))
            && let Some(close) = rest.find(')')
        {
            return format!("{int}{}", &rest[close + 1..]);
        }
    }
    lower
}
