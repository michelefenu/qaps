mod commands;
pub mod db;
mod errors;
mod persistence;
pub mod secrets;
pub mod streaming;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(streaming::StreamRegistry::default());

    #[cfg(not(feature = "ipc-bench"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::app::app_version,
        commands::stream::stream_ack,
        commands::stream::stream_cancel,
    ]);

    #[cfg(feature = "ipc-bench")]
    let builder =
        builder
            .setup(commands::ipc_bench::setup)
            .invoke_handler(tauri::generate_handler![
                commands::app::app_version,
                commands::stream::stream_ack,
                commands::stream::stream_cancel,
                commands::ipc_bench::ipc_bench_start,
                commands::ipc_bench::ipc_bench_memory,
                commands::ipc_bench::ipc_bench_report,
            ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running Cairn");
}
