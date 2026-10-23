//! Quitting safely (B27, D038). Closing the window or quitting the app (Cmd+Q, the app
//! menu) is held until the page has checked for unsaved drafts, running statements and
//! open transactions. The page acknowledges at once (`quit_ack`) and later ends the app
//! with `app_quit`; if it doesn't acknowledge within `ACK_TIMEOUT` (hung or crashed), the
//! app quits anyway, so a broken page can never trap the user. Exits with an explicit
//! code (`app.exit(n)`: autoruns, smoke runs, `app_quit` itself) are never held.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

/// Event asking the page whether it is safe to quit.
pub const QUIT_REQUESTED: &str = "quit-requested";
pub const ACK_TIMEOUT: Duration = Duration::from_secs(2);

/// Quit state (Tauri state).
#[derive(Default)]
pub struct QuitGuard {
    /// The page agreed (or timed out): let the next exit through.
    confirmed: AtomicBool,
    /// Bumped on each request; an ack names the request it answers.
    request: AtomicU64,
    acked: AtomicU64,
    /// A request is with the page; further ones are ignored until it answers.
    pending: AtomicBool,
}

impl QuitGuard {
    pub fn confirmed(&self) -> bool {
        self.confirmed.load(Ordering::SeqCst)
    }
}

pub const QUIT_MENU_ID: &str = "threshold-quit";

/// macOS: the default menu's predefined Quit calls `terminate:` directly, which ends
/// the app without an `ExitRequested` to hold. It's replaced by our own "Quit Threshold
/// SQL" (Cmd+Q) that goes through [`hold`]. The OS's own quit (logout, shutdown) still
/// ends the app: blocking that would be worse.
#[cfg(target_os = "macos")]
pub fn install_quit_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        for item in app_menu.items()? {
            if let MenuItemKind::Predefined(p) = &item
                && p.text()?.starts_with("Quit")
            {
                app_menu.remove(p)?;
            }
        }
        app_menu.append(&MenuItem::with_id(
            app,
            QUIT_MENU_ID,
            "Quit Threshold SQL",
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

/// Holds a close or exit and asks the page. Returns `true` when it was held.
pub fn hold(app: &AppHandle) -> bool {
    let guard = app.state::<QuitGuard>();
    if guard.confirmed() {
        return false;
    }
    if guard.pending.swap(true, Ordering::SeqCst) {
        // Already asking (e.g. Cmd+Q pressed twice): keep the window and the question.
        return true;
    }
    let id = guard.request.fetch_add(1, Ordering::SeqCst) + 1;
    tracing::info!(request = id, "quit requested");
    if app.emit(QUIT_REQUESTED, id).is_err() {
        quit_now(app);
        return true;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ACK_TIMEOUT).await;
        let guard = app.state::<QuitGuard>();
        if guard.acked.load(Ordering::SeqCst) < id {
            tracing::warn!(
                request = id,
                "page did not answer the quit request; quitting"
            );
            quit_now(&app);
        }
    });
    true
}

/// An exit with an explicit code began (`app.exit(n)`: autoruns, smoke runs): the
/// window closes it triggers must pass, or `app_quit` would replace the code with 0.
pub fn exiting(app: &AppHandle) {
    app.state::<QuitGuard>()
        .confirmed
        .store(true, Ordering::SeqCst);
}

fn quit_now(app: &AppHandle) {
    app.state::<QuitGuard>()
        .confirmed
        .store(true, Ordering::SeqCst);
    app.exit(0);
}

/// The page received quit request `id` and is checking.
#[tauri::command]
pub fn quit_ack(guard: tauri::State<'_, QuitGuard>, id: u64) {
    guard.acked.fetch_max(id, Ordering::SeqCst);
}

/// The page decided: quit (`true`) or stay (`false`, the user cancelled).
#[tauri::command]
pub fn app_quit(app: AppHandle, guard: tauri::State<'_, QuitGuard>, quit: bool) {
    guard.pending.store(false, Ordering::SeqCst);
    if quit {
        tracing::info!("quitting");
        quit_now(&app);
    }
}
