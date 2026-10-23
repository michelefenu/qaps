//! Validated IPC commands exposed to the WebView.

pub mod app;
pub mod drafts;
pub mod explorer;
pub mod export;
pub mod history;
#[cfg(feature = "ipc-bench")]
pub mod ipc_bench;
pub mod profiles;
pub mod query;
pub mod quit;
pub mod settings;
pub mod smoke;
pub mod stream;
