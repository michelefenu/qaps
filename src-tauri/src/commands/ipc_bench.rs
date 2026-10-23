//! IPC benchmark commands (feature `ipc-bench`, B05). Not part of release bundles.
//!
//! `THRESHOLD_IPC_BENCH="rows=500000&columns=10&credits=4"` opens the IPC bench page on start
//! (`THRESHOLD_GRID_BENCH="rows=50000"` the editor/grid lab, B06); the page runs once, prints
//! its report to stdout via `ipc_bench_report` and the app exits. `THRESHOLD_IPC_BENCH_OUT=<file>` also writes the report there (Windows release
//! builds have no console). While a stream runs, RSS of the backend and its WebView
//! processes is sampled. Autorun has a watchdog (`THRESHOLD_BENCH_TIMEOUT_SECS`, default 180):
//! if no report arrives in time it writes `{"error":"timeout","stages":[…]}` and exits
//! with status 2, so a hang in CI fails fast and shows how far it got.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::errors::AppError;
use crate::streaming::synthetic::{self, SyntheticSpec};
use crate::streaming::{ChannelSink, Outcome, StreamLimits, StreamMessage, StreamRegistry};

/// Autorun variables and the dev page each one opens.
const AUTORUN_PAGES: [(&str, &str); 4] = [
    ("THRESHOLD_IPC_BENCH", "/dev/ipc-bench"),
    ("THRESHOLD_GRID_BENCH", "/dev/editor-grid"),
    ("THRESHOLD_E2E", "/dev/e2e"),
    ("THRESHOLD_UI_TOUR", "/dev/tour"),
];
/// Folder where `dev/tour/run-tour.sh` acknowledges each screenshot (`<name>.done`).
const TOUR_DIR_ENV: &str = "THRESHOLD_TOUR_DIR";
const REPORT_FILE_ENV: &str = "THRESHOLD_IPC_BENCH_OUT";
const SAMPLE_EVERY: Duration = Duration::from_millis(100);
const TIMEOUT_ENV: &str = "THRESHOLD_BENCH_TIMEOUT_SECS";

/// Milestones of an autorun, for the watchdog's report.
static STAGES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static REPORTED: AtomicBool = AtomicBool::new(false);
static STARTED: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
/// Bench page (path + query) to open once the app's start page has loaded.
static PENDING_PAGE: Mutex<Option<String>> = Mutex::new(None);

/// Records a milestone (also on stderr).
pub fn stage(name: impl Into<String>) {
    let ms = STARTED.get_or_init(Instant::now).elapsed().as_millis();
    let line = format!("+{ms}ms {}", name.into());
    eprintln!("threshold bench: {line}");
    STAGES.lock().unwrap_or_else(|e| e.into_inner()).push(line);
}

/// Test inputs for the `/dev/e2e` page. Only `THRESHOLD_E2E_*` variables are exposed,
/// so credentials for the dev database never travel in a URL.
#[tauri::command]
pub fn ipc_bench_env(name: String) -> Option<String> {
    if !name.starts_with("THRESHOLD_E2E_") {
        return None;
    }
    std::env::var(name).ok()
}

/// Visual tour (B25): announces screenshot `name` on stderr (`shot:<name>`) and waits up
/// to 20 s until the driving script has taken it and created `<name>.done` in
/// `THRESHOLD_TOUR_DIR`. `false` when nobody acknowledged it.
#[tauri::command]
pub async fn tour_shot(name: String) -> bool {
    let Some(dir) = std::env::var_os(TOUR_DIR_ENV).map(std::path::PathBuf::from) else {
        return false;
    };
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return false;
    }
    let done = dir.join(format!("{name}.done"));
    stage(format!("shot:{name}"));
    for _ in 0..200 {
        if done.exists() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

/// B27 check: asks the main window to close, as its close button would.
#[tauri::command]
pub fn bench_close_window(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.close().is_ok())
}

/// B27 check: the labels of the app menu (macOS: first submenu), to prove Quit is ours.
#[tauri::command]
pub fn bench_app_menu(app: AppHandle) -> Vec<String> {
    use tauri::menu::MenuItemKind;
    let Some(menu) = app.menu() else {
        return Vec::new();
    };
    let Ok(items) = menu.items() else {
        return Vec::new();
    };
    let Some(MenuItemKind::Submenu(first)) = items.into_iter().next() else {
        return Vec::new();
    };
    first
        .items()
        .unwrap_or_default()
        .iter()
        .filter_map(|item| match item {
            MenuItemKind::MenuItem(i) => i.text().ok().map(|t| format!("custom:{t}")),
            MenuItemKind::Predefined(i) => i.text().ok().map(|t| format!("predefined:{t}")),
            _ => None,
        })
        .collect()
}

/// Page milestones from the WebView.
#[tauri::command]
pub fn ipc_bench_stage(name: String) {
    stage(format!("page: {name}"));
}

/// Builder hook: records page loads and, after the start page finished loading,
/// redirects to the pending bench page. Navigating from `setup` is not portable: on
/// Windows the WebView2 URL is still `about:blank` there.
pub fn on_page_load<R: tauri::Runtime>(
    webview: &tauri::Webview<R>,
    payload: &tauri::webview::PageLoadPayload<'_>,
) {
    stage(format!("page load {:?} {}", payload.event(), payload.url()));
    if payload.event() != tauri::webview::PageLoadEvent::Finished {
        return;
    }
    let pending = PENDING_PAGE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    if let Some(target) = pending {
        // A relative URL keeps the app's own scheme and host on every platform.
        let script = format!(
            "location.replace({})",
            serde_json::Value::from(target.as_str())
        );
        stage(format!("redirect {target}"));
        if let Err(err) = webview.eval(script) {
            stage(format!("redirect failed: {err}"));
        }
    }
}

/// Memory samplers of running or finished bench streams.
#[derive(Default)]
pub struct BenchSamplers(Mutex<HashMap<u64, JoinHandle<MemorySummary>>>);

/// RSS in MiB. `*_q2` / `*_q4` average the second and last quarter of the run:
/// a last quarter far above the second means memory grows with rows streamed.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySummary {
    samples: usize,
    webview_processes: usize,
    backend_peak: f64,
    backend_q2: f64,
    backend_q4: f64,
    webview_peak: f64,
    webview_q2: f64,
    webview_q4: f64,
}

/// Starts a synthetic stream on `on_event` and returns its id.
#[tauri::command]
pub fn ipc_bench_start(
    registry: State<'_, StreamRegistry>,
    samplers: State<'_, BenchSamplers>,
    app: AppHandle,
    spec: SyntheticSpec,
    limits: StreamLimits,
    on_event: Channel<StreamMessage>,
) -> u64 {
    let (spec, limits) = (spec.sanitized(), limits.sanitized().uncapped());
    let (stream_id, gate) = registry.register(limits.credits);
    let running = std::sync::Arc::new(AtomicBool::new(true));

    let sampler = tauri::async_runtime::spawn_blocking({
        let running = std::sync::Arc::clone(&running);
        move || sample_memory(&running)
    });
    samplers
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(stream_id, sampler);

    tauri::async_runtime::spawn(async move {
        if let Ok(mut sink) = ChannelSink::start(stream_id, None, on_event, gate, limits) {
            let _summary = match synthetic::run(spec, &mut sink).await {
                Ok(()) => sink.end(Outcome::Succeeded, None, None),
                Err(_) => sink.end(
                    Outcome::Failed,
                    Some(AppError::internal("stream closed")),
                    None,
                ),
            };
        }
        running.store(false, Ordering::Relaxed);
        app.state::<StreamRegistry>().remove(stream_id);
    });
    stream_id
}

/// Waits for the stream's sampler and returns its summary (once per stream).
#[tauri::command]
pub async fn ipc_bench_memory(
    samplers: State<'_, BenchSamplers>,
    stream_id: u64,
) -> Result<MemorySummary, String> {
    let handle = samplers
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&stream_id);
    match handle {
        Some(handle) => handle.await.map_err(|e| e.to_string()),
        None => Err(format!("no sampler for stream {stream_id}")),
    }
}

/// Prints the page's measurement to stdout; exits when started via the env variable.
#[tauri::command]
pub fn ipc_bench_report(app: AppHandle, report: serde_json::Value) {
    REPORTED.store(true, Ordering::Relaxed);
    stage("report");
    write_report(&report);
    if AUTORUN_PAGES
        .iter()
        .any(|(env, _)| std::env::var_os(env).is_some())
    {
        app.exit(0);
    }
}

fn write_report(report: &serde_json::Value) {
    println!("THRESHOLD_IPC_BENCH {report}");
    if let Some(path) = std::env::var_os(REPORT_FILE_ENV)
        && let Err(err) = std::fs::write(&path, format!("{report}\n"))
    {
        eprintln!("cannot write {}: {err}", path.to_string_lossy());
    }
}

/// Setup hook: navigate to a bench page when its autorun variable is set.
pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(BenchSamplers::default());
    let autorun = AUTORUN_PAGES
        .iter()
        .find_map(|(env, path)| std::env::var(env).ok().map(|query| (*path, query)));
    let Some((path, query)) = autorun else {
        return Ok(());
    };
    stage("setup");
    start_watchdog();
    // Timing checks need a visible window: WebKit throttles timers to ~1 s in a window
    // hidden behind others (seen in the B22 e2e run). Keep autoruns in front.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
    }
    // `auto=0` in the variable wins: the first value of a query key is used.
    *PENDING_PAGE.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(format!("{path}?{query}&auto=1"));
    Ok(())
}

fn start_watchdog() {
    let secs = std::env::var(TIMEOUT_ENV)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(180);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        if !REPORTED.load(Ordering::Relaxed) {
            stage(format!("watchdog: no report after {secs}s"));
            let stages = STAGES.lock().unwrap_or_else(|e| e.into_inner()).clone();
            write_report(&serde_json::json!({ "error": "timeout", "stages": stages }));
            std::process::exit(2);
        }
    });
}

fn sample_memory(running: &AtomicBool) -> MemorySummary {
    let me = Pid::from_u32(std::process::id());
    let mut system = System::new();
    let mut backend = Vec::new();
    let mut webview = Vec::new();
    let mut webview_processes = 0;
    while running.load(Ordering::Relaxed) {
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_memory(),
        );
        let Some(own) = system.process(me) else { break };
        let started = own.start_time();
        let web: Vec<u64> = system
            .processes()
            .values()
            // sysinfo lists Linux threads as processes; count each process once.
            .filter(|p| p.thread_kind().is_none())
            .filter(|p| is_webview_process(&system, p, me, started))
            .map(|p| p.memory())
            .collect();
        webview_processes = webview_processes.max(web.len());
        backend.push(own.memory());
        webview.push(web.iter().sum());
        std::thread::sleep(SAMPLE_EVERY);
    }
    let (backend_peak, backend_q2, backend_q4) = quarters(&backend);
    let (webview_peak, webview_q2, webview_q4) = quarters(&webview);
    MemorySummary {
        samples: backend.len(),
        webview_processes,
        backend_peak,
        backend_q2,
        backend_q4,
        webview_peak,
        webview_q2,
        webview_q4,
    }
}

/// Windows (WebView2) and Linux (WebKitGTK) web processes descend from the app.
/// On macOS WKWebView content runs in an XPC service owned by launchd, so a
/// `WebContent` process started after the app is attributed to it (approximate).
fn is_webview_process(system: &System, p: &sysinfo::Process, me: Pid, started: u64) -> bool {
    if p.pid() == me {
        return false;
    }
    if cfg!(target_os = "macos") {
        return p.name().to_string_lossy().contains("WebContent") && p.start_time() >= started;
    }
    let mut parent = p.parent();
    while let Some(pid) = parent {
        if pid == me {
            return true;
        }
        parent = system.process(pid).and_then(|q| q.parent());
    }
    false
}

fn quarters(samples: &[u64]) -> (f64, f64, f64) {
    let mib = |b: f64| (b / 1024.0 / 1024.0 * 10.0).round() / 10.0;
    let avg = |s: &[u64]| {
        if s.is_empty() {
            0.0
        } else {
            s.iter().sum::<u64>() as f64 / s.len() as f64
        }
    };
    let n = samples.len();
    let peak = samples.iter().copied().max().unwrap_or(0) as f64;
    (
        mib(peak),
        mib(avg(&samples[n / 4..n / 2])),
        mib(avg(&samples[n * 3 / 4..])),
    )
}
