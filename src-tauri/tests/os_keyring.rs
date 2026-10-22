//! B07: the real OS credential store. Opt-in, because it writes to the user's keychain
//! (and may prompt) and CI runners often have no unlocked store.
//!
//! - `THRESHOLD_TEST_KEYRING=1`: round trip against Keychain / Credential Manager / Secret Service.
//! - `THRESHOLD_TEST_NO_KEYRING=1`: the store must be reported unavailable (e.g. Linux without a
//!   D-Bus session), and the session-only fallback must work.

use std::time::{SystemTime, UNIX_EPOCH};

use threshold_lib::secrets::{Persistence, Secret, SecretError, SecretStore};

fn enabled(var: &str) -> bool {
    let on = std::env::var(var).is_ok_and(|v| v == "1");
    if !on {
        eprintln!("{var} not set; skipping");
    }
    on
}

fn unique_account() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("test/{}-{nanos}", std::process::id())
}

#[test]
fn os_keyring_round_trip() {
    if !enabled("THRESHOLD_TEST_KEYRING") {
        return;
    }
    let store = SecretStore::open_os();
    store
        .keyring_status()
        .expect("OS credential store available");
    let account = unique_account();
    let secret = "pässwörd 🪨 with spaces";

    store
        .save(&account, Secret::new(secret.into()), Persistence::Keyring)
        .expect("save");
    // A fresh store must see it: it lives in the OS store, not in this process.
    let fresh = SecretStore::open_os();
    assert_eq!(
        fresh
            .load(&account)
            .expect("load")
            .map(|s| s.expose().to_owned())
            .as_deref(),
        Some(secret)
    );

    store
        .save(&account, Secret::new("second".into()), Persistence::Keyring)
        .expect("overwrite");
    assert_eq!(
        fresh
            .load(&account)
            .unwrap()
            .map(|s| s.expose().to_owned())
            .as_deref(),
        Some("second")
    );

    store.delete(&account).expect("delete");
    assert!(fresh.load(&account).expect("load after delete").is_none());
}

#[test]
fn unavailable_store_is_reported_and_session_fallback_works() {
    if !enabled("THRESHOLD_TEST_NO_KEYRING") {
        return;
    }
    let store = SecretStore::open_os();
    let account = unique_account();
    let err = store
        .save(&account, Secret::new("pw".into()), Persistence::Keyring)
        .expect_err("no usable store expected");
    assert!(
        matches!(err, SecretError::KeyringUnavailable { .. }),
        "got {err:?}"
    );
    eprintln!("reported as: {err:?}");

    store
        .save(&account, Secret::new("pw".into()), Persistence::Session)
        .expect("session save");
    assert_eq!(
        store
            .load(&account)
            .unwrap()
            .map(|s| s.expose().to_owned())
            .as_deref(),
        Some("pw")
    );
}
