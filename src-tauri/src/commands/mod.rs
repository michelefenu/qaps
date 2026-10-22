//! Validated IPC commands exposed to the WebView.

pub mod app;
pub mod drafts;
pub mod explorer;
#[cfg(feature = "ipc-bench")]
pub mod ipc_bench;
pub mod profiles;
pub mod query;
pub mod settings;
pub mod stream;
