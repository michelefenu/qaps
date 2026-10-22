# Threshold SQL — MVP project brief

> **Name:** Threshold SQL (provisional until the availability check below)  
> **Tagline:** A fast, reliable SQL client.  
> **Status:** MVP feature-complete (M1–M3), release hardening in progress (M4). Preview builds are unsigned. See [PROGRESS](PROGRESS.md).

Threshold SQL is a cross-platform (Linux, macOS, Windows) desktop SQL client for MySQL 8 and MariaDB 11.4, built around three priorities: **responsive UX, dependable query execution, and honest feedback**. It should feel quick without hiding what's happening, and it should never present an uncertain database outcome as a confirmed success or failure.

Brand direction, palette and typography: [docs/BRAND.md](docs/BRAND.md). The project was called *Cairn* until 2026-10-22 (D015).

The name is provisional: GitHub, domains, app stores and trademarks must be checked before it is used publicly.

## Install (preview builds)

Builds come from CI (`Bundle` jobs) and are **unsigned** until signing certificates exist (D030).

| OS | Package | Notes |
|---|---|---|
| Ubuntu/Debian | `.deb` | `sudo apt install ./Threshold\ SQL_<version>_amd64.deb` pulls in WebKitGTK 4.1 and GTK 3 |
| Fedora/RHEL | `.rpm` | `sudo dnf install ./Threshold\ SQL-<version>-1.x86_64.rpm` |
| Other Linux | `.AppImage` | `chmod +x`, then run. Needs WebKitGTK 4.1 and GTK 3 on the system, and FUSE 2 (or set `APPIMAGE_EXTRACT_AND_RUN=1`) |
| macOS 11+ | `.dmg` (universal) | Unsigned: the first time, Control-click the app → Open (or `xattr -dr com.apple.quarantine "/Applications/Threshold SQL.app"`) |
| Windows 10/11 | `.msi` (per machine) or `-setup.exe` (NSIS, per user) | SmartScreen warns about the unknown publisher (More info → Run anyway). The WebView2 bootstrapper is embedded; Windows 11 already has WebView2 |

**Runtime dependencies:**
- Linux: WebKitGTK 4.1 and GTK 3 (declared by the `.deb`/`.rpm`). A Secret Service provider (GNOME Keyring or KWallet) to remember passwords; without one, passwords are kept for the session only.
- macOS: none beyond the OS (WKWebView, Keychain).
- Windows: WebView2 Runtime (installed by the bootstrapper if missing) and Credential Manager.

**Install smoke test:** `dev/release/smoke-{linux,macos}.sh` and `smoke-windows.ps1` install a package, run the installed app with `THRESHOLD_SMOKE_OUT=report.json` (it opens, checks itself, writes the report and exits), then uninstall it. CI runs them for every package (`Install smoke` jobs).

## Support matrix

| | Supported in this MVP | Tested |
|---|---|---|
| Server | MySQL 8.0 and 8.4 | 8.4 in CI and local integration tests |
| MariaDB | 11.4 LTS (earlier versions untested) | 11.4 locally: the same server suites as MySQL, network failures included, and the app e2e. The CI job is added but hasn't run yet |
| Linux | Ubuntu 22.04+, Debian 12+, Fedora 40+ (x86_64) | Install smoke: Ubuntu 22.04 (deb, AppImage) and Fedora 41 (rpm), locally in arm64 containers; CI on x86_64 |
| macOS | 11 Big Sur or later; one universal `.dmg` (Apple silicon and Intel) | Install smoke on macOS 26 (Apple silicon); CI on the latest macOS runner |
| Windows | 10 (with WebView2) and 11, x64 | CI on the latest Windows runner (MSI and NSIS) |
| TLS | Verify identity (default), Verify CA, Required, Disabled (explicit) | All four in integration tests |
| Credentials | System keychain, session only, or none | macOS Keychain, Linux Secret Service, Windows Credential Manager in CI |

## Known limitations

- **One statement per run.** Scripts, `DELIMITER` and multi-statement batches are rejected before anything runs (D021). A statement with several result sets (e.g. `CALL`) shows each in its own grid, with a Result 1 · 2 · … switcher.
- **Results are capped** (default 100,000 rows / 32 MiB, configurable). Past the cap the rest is read and discarded. Copy and CSV export cover the loaded rows only, and text over 8 KiB and binary values are previews.
- **Autocomplete** covers keywords and the tab schema's tables and columns, including aliases. It doesn't parse SQL: suggestions come from a light scan of FROM/JOIN. The toolbar's Schema select switches the tab's session, and a typed `USE` moves it too.
- **No editing of result data**, no visual table designer, no import.
- **Cancellation uses `KILL QUERY`** on a separate connection: an account that can't kill its own threads, or a network that drops, shows "cancellation could not be confirmed / delivered" instead of pretending it worked (D022, D029).
- **MariaDB differences** (D033): `JSON` columns arrive as text, exactly as stored rather than normalised. Column types show display widths (`int(11)`). A nullable column's implicit default shows as `NULL`. Recursive CTEs stop after 1000 iterations unless `max_recursive_iterations` is raised; that's a server setting.
- **Unsigned builds:** Gatekeeper and SmartScreen warn on first launch.
- **Accessibility:** the keyboard-only and VoiceOver run of the PRODUCT_SPEC tasks is still pending (B18).
- **Name:** "Threshold SQL" is provisional until the availability check below.

## Development

- Prerequisites: the Tauri prerequisites for your OS, Node 24, and Rust via `rustup` (the version is pinned in `src-tauri/rust-toolchain.toml`; keep a default toolchain installed too, since the Tauri CLI also calls `rustc` from the repository root).
- Local database: `docker compose -f dev/docker-compose.yml up -d --wait` starts MySQL 8.4 on `127.0.0.1:33306`, MariaDB 11.4 on `127.0.0.1:33308` (both user `threshold` / password `threshold`, schema `threshold_test`) and toxiproxy.
- Run: `npx tauri dev`. Tests: `npm test`; `cd src-tauri && cargo test`, with `THRESHOLD_TEST_MYSQL_URL=mysql://threshold:threshold@127.0.0.1:33306/threshold_test THRESHOLD_TEST_TOXIPROXY=127.0.0.1:8474` for the MySQL suites.
- Shortcuts: [UX_SPEC §6](docs/UX_SPEC.md), or `⌘/` / `Ctrl+/` in the app.

## Decisions at a glance

| Area | Decision |
|---|---|
| Product | MySQL desktop client for Linux, macOS and Windows; Linux is the primary dev/test target |
| Desktop shell | Tauri 2 |
| UI | Angular, TypeScript, standalone components |
| UI state | Angular Signals for view state; RxJS at async/event boundaries |
| SQL editor | CodeMirror 6; schema-aware autocomplete added incrementally |
| Results grid | AG Grid Community, virtualised rows/columns; avoid Enterprise-only features |
| Database backend | Rust stable + Tokio + `mysql_async` |
| Local state | SQLite via `rusqlite` for settings metadata/history; no passwords in this DB |
| Secrets | OS credential store through a Rust keyring integration; session-only fallback if unavailable |
| Query transport | Tauri IPC commands for operations; Tauri Channels for result batches; bounded in-flight batches |
| First database target | MySQL 8.x; MariaDB 11.4 LTS since its compatibility tests (D033) |
| Data model | Preserve exact numeric/time values; never silently coerce high-precision values into JavaScript numbers |
| Telemetry | None in MVP |
| Automatic retry | None for SQL statements |
| Execution | One statement per run; multi-statement scripts and stored-routine `DELIMITER` support deferred |

## Documents

- [Product specification](docs/PRODUCT_SPEC.md) — target user, problem, scope, non-goals and success criteria.
- [UX specification](docs/UX_SPEC.md) — layout, interactions, error feedback, keyboard access and design system.
- [Technical architecture](docs/TECHNICAL_ARCHITECTURE.md) — stack, boundaries, connection model, streaming, cancellation and security.
- [Roadmap and acceptance criteria](docs/ROADMAP_AND_ACCEPTANCE.md) — implementation milestones and testable MVP exit criteria.
- [Work plan](docs/WORK_PLAN.md) — session-sized implementation batches with checklists.
- [Progress](PROGRESS.md) — current batch, status and session log (start here to resume).
- [Decisions](docs/DECISIONS.md) · [Benchmarks](docs/BENCHMARKS.md)

## Product principle

**The interface must describe reality, not merely display activity.** “Cancellation requested” is different from “query cancelled”; “connection lost during a write” is different from “write failed”. When the client cannot know the final database state, it must say so clearly.

## References

Use the official Tauri prerequisites for your OS: Linux relies on WebKitGTK and native system dependencies, macOS on Xcode Command Line Tools (WKWebView), Windows on MSVC build tools and WebView2. Keep toolchain versions pinned by lockfiles and CI, and test the packaged app rather than only the browser development build.

- Tauri prerequisites: https://v2.tauri.app/start/prerequisites/
- Tauri Channels and frontend communication: https://v2.tauri.app/develop/calling-frontend/
- Angular Signals: https://angular.dev/guide/signals
- CodeMirror 6: https://codemirror.net/
- MySQL async driver: https://docs.rs/mysql_async/latest/mysql_async/

## Research note on the name

Quarry is intentionally excluded: https://www.quarrydb.app/ is an existing SQLite client/builder and describes a Tauri 2 + Angular + Rust stack. Threshold SQL is only a working name, not a trademark-clearance conclusion.
