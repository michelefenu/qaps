// Prevents an additional console window on Windows in release. Do not remove.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "linux")]
    without_dmabuf_renderer();
    threshold_lib::run();
}

/// WebKitGTK's DMABUF renderer cut grid scroll to ~35–40 fps on Linux (D041). Setting
/// the variable needs `unsafe` (forbidden here), so the process replaces itself with a
/// copy that has it set: same PID, arguments and environment otherwise. A value the user
/// set, `0` included (keeps DMABUF), is left alone; if `exec` fails, start as is.
#[cfg(target_os = "linux")]
fn without_dmabuf_renderer() {
    use std::os::unix::process::CommandExt;
    const VAR: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
    if std::env::var_os(VAR).is_some() {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let err = std::process::Command::new(exe)
            .args(std::env::args_os().skip(1))
            .env(VAR, "1")
            .exec();
        eprintln!("could not restart with {VAR}=1: {err}");
    }
}
