mod commands;
pub mod db;
pub mod errors;
pub mod export;
pub mod logging;
pub mod persistence;
pub mod secrets;
pub mod streaming;

use std::sync::Arc;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(streaming::StreamRegistry::default())
        .manage(db::connection_manager::Sessions::default())
        .manage(db::metadata::Explorer::default())
        .manage(commands::query::Queries::default())
        .manage(export::Exports::default())
        .manage(commands::quit::QuitGuard::default())
        // B27: the app menu's own Quit (macOS, see `install_quit_menu`).
        .on_menu_event(|app, event| {
            if event.id() == commands::quit::QUIT_MENU_ID && !commands::quit::hold(app) {
                app.exit(0);
            }
        })
        // B27: closing the window is held until the page has checked what would be lost.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && commands::quit::hold(window.app_handle())
            {
                api.prevent_close();
            }
        })
        // Used from Rust only (the save dialog for exports); the WebView has no
        // dialog permission (D024).
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Without a log directory the app still runs, just unlogged (D026).
            if let Some(guard) = app
                .path()
                .app_log_dir()
                .ok()
                .and_then(|d| logging::init(&d))
            {
                app.manage(guard);
            }
            tracing::info!(
                version = env!("CARGO_PKG_VERSION"),
                os = std::env::consts::OS,
                arch = std::env::consts::ARCH,
                "app started"
            );
            #[cfg(target_os = "macos")]
            commands::quit::install_quit_menu(app.handle())?;
            let data_dir = app.path().app_data_dir()?;
            let db = persistence::AppDb::open_in(&data_dir);
            // History age limits hold while the app was closed (D025); best effort.
            if let Ok(db) = db.get() {
                tauri::async_runtime::spawn(async move {
                    let _ = db.run(persistence::history::enforce).await;
                });
            }
            app.manage(db);
            // One store per process: session-only passwords live in it.
            app.manage(Arc::new(secrets::SecretStore::open_os()));
            #[cfg(feature = "ipc-bench")]
            commands::ipc_bench::setup(app)?;
            Ok(())
        });

    #[cfg(not(feature = "ipc-bench"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::app::app_version,
        commands::drafts::drafts_list,
        commands::drafts::draft_save,
        commands::drafts::draft_delete,
        commands::explorer::explorer_open,
        commands::explorer::explorer_close,
        commands::explorer::explorer_schemas,
        commands::explorer::explorer_tables,
        commands::explorer::explorer_columns,
        commands::explorer::explorer_table_details,
        commands::explorer::session_open,
        commands::explorer::session_close,
        commands::explorer::session_use_schema,
        commands::export::export_csv_begin,
        commands::export::export_write,
        commands::export::export_finish,
        commands::history::history_list,
        commands::history::history_delete,
        commands::history::history_clear,
        commands::history::history_policy_get,
        commands::history::history_policy_set,
        commands::profiles::profiles_list,
        commands::profiles::profile_create,
        commands::profiles::profile_update,
        commands::profiles::profile_delete,
        commands::profiles::profile_test,
        commands::query::query_start,
        commands::query::query_cancel,
        commands::query::query_list_running,
        commands::query::renderer_reset,
        commands::quit::quit_ack,
        commands::quit::app_quit,
        commands::settings::settings_get_all,
        commands::settings::settings_set,
        commands::smoke::smoke_requested,
        commands::smoke::smoke_report,
        commands::stream::stream_ack,
        commands::stream::stream_cancel,
    ]);

    #[cfg(feature = "ipc-bench")]
    let builder = builder
        .on_page_load(commands::ipc_bench::on_page_load)
        .invoke_handler(tauri::generate_handler![
            commands::app::app_version,
            commands::drafts::drafts_list,
            commands::drafts::draft_save,
            commands::drafts::draft_delete,
            commands::explorer::explorer_open,
            commands::explorer::explorer_close,
            commands::explorer::explorer_schemas,
            commands::explorer::explorer_tables,
            commands::explorer::explorer_columns,
            commands::explorer::explorer_table_details,
            commands::explorer::session_open,
            commands::explorer::session_close,
            commands::explorer::session_use_schema,
            commands::export::export_csv_begin,
            commands::export::export_csv_begin_at,
            commands::export::export_write,
            commands::export::export_finish,
            commands::history::history_list,
            commands::history::history_delete,
            commands::history::history_clear,
            commands::history::history_policy_get,
            commands::history::history_policy_set,
            commands::profiles::profiles_list,
            commands::profiles::profile_create,
            commands::profiles::profile_update,
            commands::profiles::profile_delete,
            commands::profiles::profile_test,
            commands::query::query_start,
            commands::query::query_cancel,
            commands::query::query_list_running,
            commands::query::renderer_reset,
            commands::quit::quit_ack,
            commands::quit::app_quit,
            commands::settings::settings_get_all,
            commands::settings::settings_set,
            commands::smoke::smoke_requested,
            commands::smoke::smoke_report,
            commands::stream::stream_ack,
            commands::stream::stream_cancel,
            commands::ipc_bench::ipc_bench_start,
            commands::ipc_bench::ipc_bench_memory,
            commands::ipc_bench::ipc_bench_report,
            commands::ipc_bench::ipc_bench_stage,
            commands::ipc_bench::ipc_bench_env,
            commands::ipc_bench::tour_shot,
            commands::ipc_bench::bench_close_window,
            commands::ipc_bench::bench_app_menu,
        ]);

    builder
        .build(tauri::generate_context!())
        .expect("error while building QAPS")
        .run(|app, event| match event {
            // B27: Cmd+Q / the app menu's Quit. Explicit exit codes (`app.exit(n)`) pass.
            tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } => {
                if commands::quit::hold(app) {
                    api.prevent_exit();
                }
            }
            tauri::RunEvent::ExitRequested { code: Some(_), .. } => {
                commands::quit::exiting(app);
            }
            tauri::RunEvent::Exit => {
                tracing::info!("app exiting");
                if let Some(guard) = app.try_state::<logging::LogGuard>() {
                    guard.flush();
                }
            }
            _ => {}
        });
}
