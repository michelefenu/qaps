//! OS credential store adapter (TECHNICAL_ARCHITECTURE §2/§8, D011).
//!
//! Passwords go to the platform store: Keychain (macOS), Credential Manager (Windows)
//! or the Secret Service (Linux, over D-Bus). When that store is missing, locked or
//! refuses access, nothing falls back silently: the caller gets
//! [`SecretError::KeyringUnavailable`] and may then *explicitly* keep the password for
//! this session only ([`Persistence::Session`]), in memory. Secrets never touch disk
//! outside the OS store and are never formatted into errors or logs.
//!
//! All calls may block (D-Bus round trips, an OS unlock prompt), so callers must run
//! them off the UI thread (e.g. `spawn_blocking`).

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};

use keyring_core::{CredentialStore, Error as KeyringError};
use zeroize::Zeroizing;

/// Service name under which Threshold SQL's entries are stored (the bundle identifier).
pub const SERVICE: &str = "it.associazioneproxy.thresholdsql";

const MAX_ACCOUNT_LEN: usize = 200;

/// A secret held in memory: zeroed on drop (every clone too), never printed.
#[derive(Clone)]
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(Zeroizing::new(value))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(<redacted>)")
    }
}

/// Where a password is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Persistence {
    /// The OS credential store.
    Keyring,
    /// Process memory only; gone when Threshold SQL exits. Only on explicit user choice.
    Session,
}

/// Secret-store failures. Reasons come from the platform and never contain the secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    /// No usable OS store: absent, locked, or access denied. Offer session-only.
    KeyringUnavailable { reason: String },
    /// The store answered but the operation failed.
    Keyring { reason: String },
    /// The account key is empty, too long or contains control characters.
    InvalidAccount,
}

/// Minimal operations on an OS store, so tests can simulate locked/absent stores.
pub trait KeyringBackend: Send + Sync {
    fn set(&self, account: &str, secret: &str) -> keyring_core::Result<()>;
    fn get(&self, account: &str) -> keyring_core::Result<String>;
    fn delete(&self, account: &str) -> keyring_core::Result<()>;
}

/// The platform credential store.
pub struct OsKeyring {
    store: Arc<CredentialStore>,
}

impl OsKeyring {
    pub fn open() -> keyring_core::Result<Self> {
        #[cfg(target_os = "macos")]
        let store: Arc<CredentialStore> = apple_native_keyring_store::keychain::Store::new()?;
        #[cfg(windows)]
        let store: Arc<CredentialStore> = windows_native_keyring_store::Store::new()?;
        #[cfg(all(unix, not(target_os = "macos")))]
        let store: Arc<CredentialStore> = zbus_secret_service_keyring_store::Store::new()?;
        Ok(Self { store })
    }

    fn entry(&self, account: &str) -> keyring_core::Result<keyring_core::Entry> {
        self.store.build(SERVICE, account, None)
    }
}

impl KeyringBackend for OsKeyring {
    fn set(&self, account: &str, secret: &str) -> keyring_core::Result<()> {
        self.entry(account)?.set_password(secret)
    }

    fn get(&self, account: &str) -> keyring_core::Result<String> {
        self.entry(account)?.get_password()
    }

    fn delete(&self, account: &str) -> keyring_core::Result<()> {
        self.entry(account)?.delete_credential()
    }
}

/// App-facing secret store: OS keyring plus the explicit session-only fallback.
pub struct SecretStore {
    keyring: Result<Box<dyn KeyringBackend>, String>,
    session: Mutex<HashMap<String, Secret>>,
}

impl SecretStore {
    /// Opens the platform store; if that fails, every keyring operation reports
    /// [`SecretError::KeyringUnavailable`] with the reason.
    pub fn open_os() -> Self {
        let keyring = OsKeyring::open()
            .map(|k| Box::new(k) as Box<dyn KeyringBackend>)
            .map_err(|e| unavailable_reason(&e));
        Self::with_keyring(keyring)
    }

    pub fn with_keyring(keyring: Result<Box<dyn KeyringBackend>, String>) -> Self {
        Self {
            keyring,
            session: Mutex::new(HashMap::new()),
        }
    }

    /// Whether the OS store could be opened. A store that opened may still be locked;
    /// that only shows up on use.
    pub fn keyring_status(&self) -> Result<(), SecretError> {
        self.backend().map(|_| ())
    }

    /// Stores `secret` for `account`. With [`Persistence::Keyring`] a failure is returned
    /// as is; the secret is *not* kept anywhere else.
    pub fn save(
        &self,
        account: &str,
        secret: Secret,
        persistence: Persistence,
    ) -> Result<(), SecretError> {
        validate(account)?;
        match persistence {
            Persistence::Keyring => {
                self.backend()?
                    .set(account, secret.expose())
                    .map_err(map_error)?;
                self.sessions().remove(account);
            }
            Persistence::Session => {
                self.sessions().insert(account.to_owned(), secret);
            }
        }
        Ok(())
    }

    /// Returns the secret for `account`: the session copy first, then the OS store.
    /// `Ok(None)` means no secret is saved anywhere.
    pub fn load(&self, account: &str) -> Result<Option<Secret>, SecretError> {
        validate(account)?;
        if let Some(secret) = self.sessions().get(account) {
            return Ok(Some(Secret::new(secret.expose().to_owned())));
        }
        match self.backend()?.get(account) {
            Ok(value) => Ok(Some(Secret::new(value))),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(err) => Err(map_error(err)),
        }
    }

    /// Removes the secret from the session and the OS store. Deleting something that
    /// does not exist succeeds; an unreachable store is an error, since an entry may
    /// still be there.
    pub fn delete(&self, account: &str) -> Result<(), SecretError> {
        validate(account)?;
        self.sessions().remove(account);
        match self.backend()?.delete(account) {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(err) => Err(map_error(err)),
        }
    }

    fn backend(&self) -> Result<&dyn KeyringBackend, SecretError> {
        self.keyring
            .as_deref()
            .map_err(|reason| SecretError::KeyringUnavailable {
                reason: reason.clone(),
            })
    }

    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, Secret>> {
        // A poisoned map still holds consistent entries.
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn validate(account: &str) -> Result<(), SecretError> {
    if account.is_empty()
        || account.len() > MAX_ACCOUNT_LEN
        || account.chars().any(char::is_control)
    {
        return Err(SecretError::InvalidAccount);
    }
    Ok(())
}

fn unavailable_reason(err: &KeyringError) -> String {
    match err {
        KeyringError::NoStorageAccess(e) | KeyringError::PlatformFailure(e) => e.to_string(),
        KeyringError::NoDefaultStore => "no credential store on this system".into(),
        _ => "credential store could not be opened".into(),
    }
}

/// Maps store errors without ever formatting stored data (`BadEncoding` and
/// `BadDataFormat` carry the raw secret bytes).
fn map_error(err: KeyringError) -> SecretError {
    let keyring = |reason: String| SecretError::Keyring { reason };
    match err {
        KeyringError::NoStorageAccess(e) => SecretError::KeyringUnavailable {
            reason: e.to_string(),
        },
        KeyringError::NoDefaultStore => SecretError::KeyringUnavailable {
            reason: "no credential store on this system".into(),
        },
        KeyringError::PlatformFailure(e) => keyring(e.to_string()),
        KeyringError::NoEntry => keyring("no saved secret".into()),
        KeyringError::BadEncoding(_) => keyring("saved secret is not valid UTF-8".into()),
        KeyringError::BadDataFormat(_, e) => {
            keyring(format!("saved secret has an unexpected format: {e}"))
        }
        KeyringError::TooLong(attribute, limit) => {
            keyring(format!("{attribute} exceeds the store limit of {limit}"))
        }
        KeyringError::Ambiguous(_) => keyring("several saved secrets match".into()),
        _ => keyring("unexpected credential store error".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// In-memory stand-in for an OS store that can be switched to "locked".
    #[derive(Default)]
    struct FakeKeyring {
        entries: Mutex<HashMap<String, String>>,
        locked: std::sync::atomic::AtomicBool,
    }

    impl FakeKeyring {
        fn check(&self) -> keyring_core::Result<()> {
            if self.locked.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(KeyringError::NoStorageAccess("collection is locked".into()));
            }
            Ok(())
        }
    }

    impl KeyringBackend for Arc<FakeKeyring> {
        fn set(&self, account: &str, secret: &str) -> keyring_core::Result<()> {
            self.check()?;
            self.entries
                .lock()
                .unwrap()
                .insert(account.into(), secret.into());
            Ok(())
        }
        fn get(&self, account: &str) -> keyring_core::Result<String> {
            self.check()?;
            self.entries
                .lock()
                .unwrap()
                .get(account)
                .cloned()
                .ok_or(KeyringError::NoEntry)
        }
        fn delete(&self, account: &str) -> keyring_core::Result<()> {
            self.check()?;
            self.entries
                .lock()
                .unwrap()
                .remove(account)
                .map(|_| ())
                .ok_or(KeyringError::NoEntry)
        }
    }

    fn store() -> (SecretStore, Arc<FakeKeyring>) {
        let fake = Arc::new(FakeKeyring::default());
        (
            SecretStore::with_keyring(Ok(Box::new(Arc::clone(&fake)))),
            fake,
        )
    }

    fn secret(s: &str) -> Secret {
        Secret::new(s.into())
    }

    fn load(store: &SecretStore, account: &str) -> Option<String> {
        store.load(account).unwrap().map(|s| s.expose().to_owned())
    }

    #[test]
    fn keyring_round_trip() {
        let (store, fake) = store();
        store
            .save("profile/1", secret("pw1"), Persistence::Keyring)
            .unwrap();
        assert_eq!(
            fake.entries
                .lock()
                .unwrap()
                .get("profile/1")
                .map(String::as_str),
            Some("pw1")
        );
        assert_eq!(load(&store, "profile/1").as_deref(), Some("pw1"));
        store
            .save("profile/1", secret("pw2"), Persistence::Keyring)
            .unwrap();
        assert_eq!(load(&store, "profile/1").as_deref(), Some("pw2"));
        store.delete("profile/1").unwrap();
        assert_eq!(load(&store, "profile/1"), None);
        store
            .delete("profile/1")
            .expect("deleting a missing entry succeeds");
    }

    #[test]
    fn locked_keyring_is_reported_and_never_falls_back_silently() {
        let (store, fake) = store();
        fake.locked
            .store(true, std::sync::atomic::Ordering::Relaxed);
        let err = store
            .save("profile/1", secret("pw"), Persistence::Keyring)
            .unwrap_err();
        assert!(
            matches!(err, SecretError::KeyringUnavailable { .. }),
            "{err:?}"
        );
        assert!(
            store.sessions().is_empty(),
            "nothing kept after a failed keyring save"
        );
        assert!(matches!(
            store.load("profile/1"),
            Err(SecretError::KeyringUnavailable { .. })
        ));
        assert!(matches!(
            store.delete("profile/1"),
            Err(SecretError::KeyringUnavailable { .. })
        ));
    }

    #[test]
    fn session_only_is_explicit_in_memory_and_takes_precedence() {
        let (store, fake) = store();
        fake.locked
            .store(true, std::sync::atomic::Ordering::Relaxed);
        store
            .save("profile/1", secret("session-pw"), Persistence::Session)
            .unwrap();
        assert!(
            fake.entries.lock().unwrap().is_empty(),
            "session secrets never reach the store"
        );
        assert_eq!(load(&store, "profile/1").as_deref(), Some("session-pw"));

        // Once the store works again, saving there replaces the session copy.
        fake.locked
            .store(false, std::sync::atomic::Ordering::Relaxed);
        store
            .save("profile/1", secret("kept"), Persistence::Keyring)
            .unwrap();
        assert!(store.sessions().is_empty());
        assert_eq!(load(&store, "profile/1").as_deref(), Some("kept"));
    }

    #[test]
    fn missing_store_is_unavailable_but_session_still_works() {
        let store = SecretStore::with_keyring(Err("no D-Bus session".into()));
        assert_eq!(
            store.keyring_status(),
            Err(SecretError::KeyringUnavailable {
                reason: "no D-Bus session".into()
            })
        );
        store
            .save("profile/1", secret("pw"), Persistence::Session)
            .unwrap();
        assert_eq!(load(&store, "profile/1").as_deref(), Some("pw"));
        assert!(matches!(
            store.load("profile/2"),
            Err(SecretError::KeyringUnavailable { .. })
        ));
    }

    #[test]
    fn secrets_never_appear_in_debug_output_or_errors() {
        assert_eq!(format!("{:?}", secret("hunter2")), "Secret(<redacted>)");
        let err = map_error(KeyringError::BadEncoding(b"hunter2\xff".to_vec()));
        assert!(!format!("{err:?}").contains("hunter2"));
        let err = map_error(KeyringError::BadDataFormat(
            b"hunter2".to_vec(),
            "bad".into(),
        ));
        assert!(!format!("{err:?}").contains("hunter2"));
    }

    #[test]
    fn account_keys_are_validated() {
        let (store, _) = store();
        for bad in ["", "a\nb", &"x".repeat(MAX_ACCOUNT_LEN + 1)] {
            assert_eq!(store.load(bad).unwrap_err(), SecretError::InvalidAccount);
        }
    }
}
