//! Validated IPC commands exposed to the WebView.

pub mod app;
#[cfg(feature = "ipc-bench")]
pub mod ipc_bench;
pub mod settings;
pub mod stream;
