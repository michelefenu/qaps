//! Schema explorer and query-session commands (B11).
//!
//! The explorer uses one metadata connection per profile (`db::metadata::Explorer`);
//! query tabs get their own sessions (`db::connection_manager::Sessions`), addressed by
//! app-generated ids that every later command must present.

use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use super::profiles::{account, blocking, resolve_password};
use crate::db::connection_manager::{self, ControlTarget, ServerFacts, Session, Sessions};
use crate::db::metadata::{self, ColumnMeta, Explorer, Listing, SchemaInfo, TableInfo};
use crate::errors::AppError;
use crate::persistence::AppDb;
use crate::persistence::profiles::{self, PasswordStorage, ProfileInput};
use crate::secrets::{Persistence, Secret, SecretStore};

/// Loads the profile and the password to use (typed, else saved).
async fn prepare(
    db: &AppDb,
    secrets: &Arc<SecretStore>,
    profile_id: &str,
    typed: Option<String>,
) -> Result<(ProfileInput, Option<Secret>), AppError> {
    let (db, secrets) = (db.get()?, Arc::clone(secrets));
    let id = profile_id.to_owned();
    blocking(move || {
        let profile = profiles::get(&db.lock(), &id)?.ok_or_else(|| {
            AppError::validation("profile", "This connection profile no longer exists")
        })?;
        let password = resolve_password(&secrets, Some(&id), typed.map(Secret::new))?;
        Ok((profile.fields, password))
    })
    .await
}

/// After a successful connect with a typed password, remember it as the profile asks.
async fn remember(
    secrets: &Arc<SecretStore>,
    profile_id: &str,
    storage: PasswordStorage,
    password: Secret,
) {
    let persistence = match storage {
        PasswordStorage::Keyring => Persistence::Keyring,
        PasswordStorage::Session => Persistence::Session,
        PasswordStorage::None => return,
    };
    let (secrets, key) = (Arc::clone(secrets), account(profile_id));
    // Best effort: the connection already works; a keyring failure only means the
    // password is asked again next time.
    let _ = blocking(move || Ok(secrets.save(&key, password, persistence)?)).await;
}

#[tauri::command]
pub async fn explorer_open(
    db: State<'_, AppDb>,
    secrets: State<'_, Arc<SecretStore>>,
    explorer: State<'_, Explorer>,
    profile_id: String,
    password: Option<String>,
) -> Result<ServerFacts, AppError> {
    let typed = password.is_some();
    let (profile, password) = prepare(&db, &secrets, &profile_id, password).await?;
    let facts = explorer
        .open(&profile_id, &profile, password.as_ref())
        .await?;
    tracing::info!(
        profile_id,
        connection_id = facts.connection_id,
        "explorer opened"
    );
    if typed && let Some(p) = password {
        remember(&secrets, &profile_id, profile.password_storage, p).await;
    }
    Ok(facts)
}

#[tauri::command]
pub async fn explorer_close(
    explorer: State<'_, Explorer>,
    profile_id: String,
) -> Result<bool, AppError> {
    Ok(explorer.close(&profile_id).await)
}

#[tauri::command]
pub async fn explorer_schemas(
    explorer: State<'_, Explorer>,
    profile_id: String,
) -> Result<Listing<SchemaInfo>, AppError> {
    explorer
        .read(&profile_id, |c| Box::pin(metadata::schemas(c)))
        .await
}

#[tauri::command]
pub async fn explorer_tables(
    explorer: State<'_, Explorer>,
    profile_id: String,
    schema: String,
) -> Result<Listing<TableInfo>, AppError> {
    explorer
        .read(&profile_id, move |c| {
            Box::pin(async move { metadata::tables(c, &schema).await })
        })
        .await
}

#[tauri::command]
pub async fn explorer_columns(
    explorer: State<'_, Explorer>,
    profile_id: String,
    schema: String,
    table: String,
) -> Result<Listing<ColumnMeta>, AppError> {
    explorer
        .read(&profile_id, move |c| {
            Box::pin(async move { metadata::columns(c, &schema, &table).await })
        })
        .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub profile_id: String,
    #[serde(flatten)]
    pub facts: ServerFacts,
}

/// Opens a dedicated query session for a tab.
#[tauri::command]
pub async fn session_open(
    db: State<'_, AppDb>,
    secrets: State<'_, Arc<SecretStore>>,
    sessions: State<'_, Sessions>,
    profile_id: String,
    password: Option<String>,
) -> Result<SessionInfo, AppError> {
    let typed = password.is_some();
    let (profile, password) = prepare(&db, &secrets, &profile_id, password).await?;
    let (conn, facts, _) = connection_manager::connect(&profile, password.as_ref()).await?;
    let control = ControlTarget::new(profile.clone(), password.clone());
    let session = sessions.insert(Session::new(&profile_id, conn, facts).with_control(control));
    tracing::info!(
        session_id = %session.id,
        profile_id,
        connection_id = session.facts.connection_id,
        "session opened"
    );
    if typed && let Some(p) = password {
        remember(&secrets, &profile_id, profile.password_storage, p).await;
    }
    Ok(SessionInfo {
        session_id: session.id.clone(),
        profile_id,
        facts: session.facts.clone(),
    })
}

#[tauri::command]
pub async fn session_close(
    sessions: State<'_, Sessions>,
    session_id: String,
) -> Result<bool, AppError> {
    let closed = sessions.close(&session_id).await;
    tracing::info!(session_id, closed, "session closed");
    Ok(closed)
}
