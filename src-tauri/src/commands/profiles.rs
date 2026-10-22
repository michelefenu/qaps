//! Connection profile commands (B10): CRUD over `persistence::profiles` plus the
//! password in `secrets/`, and connection tests.
//!
//! Passwords arrive from the WebView only as command arguments, are wrapped in
//! `Secret` immediately and go to the keyring (or session memory). They are never
//! written to SQLite, returned to the WebView or put into errors.

use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::db::connection_manager::{self, Sessions, TestConnectionResult};
use crate::db::metadata::Explorer;
use crate::errors::AppError;
use crate::persistence::profiles::{self, PasswordStorage, Profile, ProfileInput};
use crate::persistence::{AppDb, Db};
use crate::secrets::{Persistence, Secret, SecretStore};

/// Keyring account for a profile's password.
pub fn account(profile_id: &str) -> String {
    format!("profile/{profile_id}")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOutcome {
    /// The profile row existed and is gone.
    pub deleted: bool,
    /// A saved password could not be removed; the profile is deleted regardless.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_error: Option<AppError>,
}

fn store_password(
    secrets: &SecretStore,
    profile_id: &str,
    storage: PasswordStorage,
    password: Secret,
) -> Result<(), AppError> {
    let key = account(profile_id);
    match storage {
        PasswordStorage::Keyring => Ok(secrets.save(&key, password, Persistence::Keyring)?),
        PasswordStorage::Session => Ok(secrets.save(&key, password, Persistence::Session)?),
        PasswordStorage::None => Err(AppError::validation(
            "password",
            "Choose where to keep the password",
        )),
    }
}

/// Creates the profile and stores its password. If the password cannot be stored
/// (e.g. keyring locked) the profile row is removed again, so nothing half-saved
/// remains and the UI can offer session-only storage.
pub fn create(
    db: &Db,
    secrets: &SecretStore,
    input: ProfileInput,
    password: Option<Secret>,
) -> Result<Profile, AppError> {
    let storage = input.password_storage;
    let profile = profiles::create(&db.lock(), input)?;
    if let Some(password) = password
        && let Err(err) = store_password(secrets, &profile.id, storage, password)
    {
        profiles::delete(&db.lock(), &profile.id)?;
        return Err(err);
    }
    Ok(profile)
}

/// Updates the profile. `password: None` keeps the current secret; if the storage
/// choice changed it is moved (keyring ↔ session) or forgotten (`none`).
pub fn update(
    db: &Db,
    secrets: &SecretStore,
    id: &str,
    input: ProfileInput,
    password: Option<Secret>,
) -> Result<Profile, AppError> {
    let previous = profiles::get(&db.lock(), id)?
        .ok_or_else(|| AppError::validation("id", "This connection profile no longer exists"))?;
    let new_storage = input.password_storage;
    let old_storage = previous.fields.password_storage;
    let password = match password {
        Some(p) => Some(p),
        // Moving between stores: carry the existing secret over.
        None if new_storage != old_storage && new_storage != PasswordStorage::None => {
            secrets.load(&account(id)).ok().flatten()
        }
        None => None,
    };
    let profile = profiles::update(&db.lock(), id, input)?;
    if new_storage == PasswordStorage::None || (new_storage != old_storage && password.is_none()) {
        // Best effort: nothing left to keep under the old storage.
        let _ = secrets.delete(&account(id));
    }
    if let Some(password) = password {
        if new_storage != old_storage {
            let _ = secrets.delete(&account(id));
        }
        store_password(secrets, id, new_storage, password)?;
    }
    Ok(profile)
}

/// Deletes the profile, then its password (only after the row is gone, UX_SPEC §7).
pub fn delete(db: &Db, secrets: &SecretStore, id: &str) -> Result<DeleteOutcome, AppError> {
    let deleted = profiles::delete(&db.lock(), id)?;
    let secret_error = secrets.delete(&account(id)).err().map(AppError::from);
    Ok(DeleteOutcome {
        deleted,
        secret_error,
    })
}

/// Password for a connection: the one typed in the form, else the saved one.
pub(crate) fn resolve_password(
    secrets: &SecretStore,
    profile_id: Option<&str>,
    password: Option<Secret>,
) -> Result<Option<Secret>, AppError> {
    match (password, profile_id) {
        (Some(p), _) => Ok(Some(p)),
        (None, Some(id)) => Ok(secrets.load(&account(id))?),
        (None, None) => Ok(None),
    }
}

#[tauri::command]
pub async fn profiles_list(db: State<'_, AppDb>) -> Result<Vec<Profile>, AppError> {
    db.get()?.run(|conn| profiles::list(conn)).await
}

#[tauri::command]
pub async fn profile_create(
    db: State<'_, AppDb>,
    secrets: State<'_, Arc<SecretStore>>,
    input: ProfileInput,
    password: Option<String>,
) -> Result<Profile, AppError> {
    let (db, secrets) = (db.get()?, Arc::clone(&secrets));
    let result = blocking(move || create(&db, &secrets, input, password.map(Secret::new))).await;
    match &result {
        Ok(p) => tracing::info!(profile_id = %p.id, "profile created"),
        Err(e) => crate::logging::error("profile_create", e),
    }
    result
}

/// Updates a profile. Its explorer connection is closed so the next one uses the new
/// settings; open query sessions keep the settings they were opened with.
#[tauri::command]
pub async fn profile_update(
    db: State<'_, AppDb>,
    secrets: State<'_, Arc<SecretStore>>,
    explorer: State<'_, Explorer>,
    id: String,
    input: ProfileInput,
    password: Option<String>,
) -> Result<Profile, AppError> {
    let (db, secrets) = (db.get()?, Arc::clone(&secrets));
    let key = id.clone();
    let profile = blocking(move || update(&db, &secrets, &key, input, password.map(Secret::new)))
        .await
        .inspect_err(|e| crate::logging::error("profile_update", e))?;
    explorer.close(&id).await;
    tracing::info!(profile_id = %id, "profile updated");
    Ok(profile)
}

/// Deletes a profile and closes its explorer connection and query sessions.
#[tauri::command]
pub async fn profile_delete(
    db: State<'_, AppDb>,
    secrets: State<'_, Arc<SecretStore>>,
    explorer: State<'_, Explorer>,
    sessions: State<'_, Sessions>,
    id: String,
) -> Result<DeleteOutcome, AppError> {
    let (db, secrets) = (db.get()?, Arc::clone(&secrets));
    let key = id.clone();
    let outcome = blocking(move || delete(&db, &secrets, &key))
        .await
        .inspect_err(|e| crate::logging::error("profile_delete", e))?;
    explorer.close(&id).await;
    for session in sessions.ids_for_profile(&id) {
        sessions.close(&session).await;
    }
    tracing::info!(
        profile_id = %id,
        deleted = outcome.deleted,
        secret_error = outcome.secret_error.is_some(),
        "profile deleted"
    );
    Ok(outcome)
}

/// Tests the (possibly unsaved) form values. Without a typed password, the saved
/// password of `profile_id` is used.
#[tauri::command]
pub async fn profile_test(
    secrets: State<'_, Arc<SecretStore>>,
    input: ProfileInput,
    password: Option<String>,
    profile_id: Option<String>,
) -> Result<TestConnectionResult, AppError> {
    let input = profiles::validate(input)?;
    let secrets = Arc::clone(&secrets);
    let password = blocking(move || {
        resolve_password(&secrets, profile_id.as_deref(), password.map(Secret::new))
    })
    .await
    .inspect_err(|e| crate::logging::error("profile_test", e))?;
    tracing::info!("connection test");
    connection_manager::test_connection(&input, password.as_ref()).await
}

/// Keyring and SQLite calls may block (D-Bus round trips, an unlock prompt).
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::internal(format!("background task failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::errors::ErrorCategory;
    use crate::persistence::profiles::{Environment, TlsMode};
    use crate::secrets::KeyringBackend;

    #[derive(Default)]
    struct FakeKeyring {
        entries: Mutex<HashMap<String, String>>,
        locked: AtomicBool,
    }

    impl KeyringBackend for Arc<FakeKeyring> {
        fn set(&self, account: &str, secret: &str) -> keyring_core::Result<()> {
            if self.locked.load(Ordering::Relaxed) {
                return Err(keyring_core::Error::NoStorageAccess("locked".into()));
            }
            self.entries
                .lock()
                .unwrap()
                .insert(account.into(), secret.into());
            Ok(())
        }
        fn get(&self, account: &str) -> keyring_core::Result<String> {
            self.entries
                .lock()
                .unwrap()
                .get(account)
                .cloned()
                .ok_or(keyring_core::Error::NoEntry)
        }
        fn delete(&self, account: &str) -> keyring_core::Result<()> {
            self.entries
                .lock()
                .unwrap()
                .remove(account)
                .map(|_| ())
                .ok_or(keyring_core::Error::NoEntry)
        }
    }

    fn setup() -> (Db, SecretStore, Arc<FakeKeyring>) {
        let fake = Arc::new(FakeKeyring::default());
        let secrets = SecretStore::with_keyring(Ok(Box::new(Arc::clone(&fake))));
        (Db::open_in_memory().unwrap(), secrets, fake)
    }

    fn input(name: &str, storage: PasswordStorage) -> ProfileInput {
        ProfileInput {
            name: name.into(),
            environment: Environment::Development,
            host: "db.example".into(),
            port: 3306,
            username: "app".into(),
            default_schema: None,
            tls_mode: TlsMode::VerifyIdentity,
            protected: false,
            password_storage: storage,
            connect_timeout_ms: 10_000,
            query_timeout_ms: Some(60_000),
        }
    }

    fn pw(s: &str) -> Option<Secret> {
        Some(Secret::new(s.into()))
    }

    fn saved(secrets: &SecretStore, id: &str) -> Option<String> {
        secrets
            .load(&account(id))
            .unwrap()
            .map(|s| s.expose().to_owned())
    }

    #[test]
    fn create_stores_the_password_in_the_keyring_only() {
        let (db, secrets, fake) = setup();
        let p = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Keyring),
            pw("hunter2"),
        )
        .unwrap();
        assert_eq!(
            fake.entries
                .lock()
                .unwrap()
                .get(&account(&p.id))
                .map(String::as_str),
            Some("hunter2")
        );
        let json = serde_json::to_string(&profiles::list(&db.lock()).unwrap()).unwrap();
        assert!(!json.contains("hunter2"));
    }

    #[test]
    fn locked_keyring_rolls_back_the_new_profile() {
        let (db, secrets, fake) = setup();
        fake.locked.store(true, Ordering::Relaxed);
        let err = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Keyring),
            pw("pw"),
        )
        .unwrap_err();
        assert_eq!(
            (err.category, err.reason),
            (ErrorCategory::Storage, Some("keyring_unavailable"))
        );
        assert!(
            profiles::list(&db.lock()).unwrap().is_empty(),
            "nothing half-saved"
        );
        // The UI then offers session-only storage:
        let p = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Session),
            pw("pw"),
        )
        .unwrap();
        assert_eq!(saved(&secrets, &p.id).as_deref(), Some("pw"));
        assert!(fake.entries.lock().unwrap().is_empty());
    }

    #[test]
    fn update_keeps_replaces_moves_and_forgets_the_password() {
        let (db, secrets, fake) = setup();
        let p = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Keyring),
            pw("one"),
        )
        .unwrap();
        update(
            &db,
            &secrets,
            &p.id,
            input("dev 2", PasswordStorage::Keyring),
            None,
        )
        .unwrap();
        assert_eq!(
            saved(&secrets, &p.id).as_deref(),
            Some("one"),
            "None keeps it"
        );
        update(
            &db,
            &secrets,
            &p.id,
            input("dev 2", PasswordStorage::Keyring),
            pw("two"),
        )
        .unwrap();
        assert_eq!(saved(&secrets, &p.id).as_deref(), Some("two"));
        update(
            &db,
            &secrets,
            &p.id,
            input("dev 2", PasswordStorage::Session),
            None,
        )
        .unwrap();
        assert!(
            fake.entries.lock().unwrap().is_empty(),
            "moved out of the keyring"
        );
        assert_eq!(
            saved(&secrets, &p.id).as_deref(),
            Some("two"),
            "now session-only"
        );
        update(
            &db,
            &secrets,
            &p.id,
            input("dev 2", PasswordStorage::None),
            None,
        )
        .unwrap();
        assert_eq!(saved(&secrets, &p.id), None);
    }

    #[test]
    fn delete_removes_the_row_then_the_secret() {
        let (db, secrets, fake) = setup();
        let p = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Keyring),
            pw("pw"),
        )
        .unwrap();
        let out = delete(&db, &secrets, &p.id).unwrap();
        assert_eq!(
            out,
            DeleteOutcome {
                deleted: true,
                secret_error: None
            }
        );
        assert!(fake.entries.lock().unwrap().is_empty());
        assert!(!delete(&db, &secrets, &p.id).unwrap().deleted);
    }

    #[test]
    fn delete_reports_a_secret_that_could_not_be_removed() {
        let db = Db::open_in_memory().unwrap();
        let secrets = SecretStore::with_keyring(Err("no store".into()));
        let p = create(&db, &secrets, input("dev", PasswordStorage::None), None).unwrap();
        let out = delete(&db, &secrets, &p.id).unwrap();
        assert!(out.deleted);
        assert_eq!(
            out.secret_error.map(|e| e.reason),
            Some(Some("keyring_unavailable"))
        );
    }

    #[test]
    fn password_with_storage_none_is_rejected() {
        let (db, secrets, _) = setup();
        let err = create(&db, &secrets, input("dev", PasswordStorage::None), pw("pw")).unwrap_err();
        assert_eq!(err.reason, Some("password"));
        assert!(profiles::list(&db.lock()).unwrap().is_empty());
    }

    #[test]
    fn tests_use_the_typed_password_else_the_saved_one() {
        let (db, secrets, _) = setup();
        let p = create(
            &db,
            &secrets,
            input("dev", PasswordStorage::Keyring),
            pw("saved"),
        )
        .unwrap();
        let typed = resolve_password(&secrets, Some(&p.id), pw("typed")).unwrap();
        assert_eq!(typed.unwrap().expose(), "typed");
        let stored = resolve_password(&secrets, Some(&p.id), None).unwrap();
        assert_eq!(stored.unwrap().expose(), "saved");
        assert!(resolve_password(&secrets, None, None).unwrap().is_none());
    }
}
