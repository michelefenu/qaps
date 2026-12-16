# QAPS — project brief

This folder holds the specs and the working notes behind QAPS. For what the app does, how to install it and how to build it, see the [main README](../README.md).

QAPS is a lightweight desktop SQL client for everyday database work. Connect, write queries, explore your schema and inspect results without the complexity of a full database IDE. The project was called *Cairn* until 2026-10-22 (D015) and briefly *Threshold SQL*; brand direction, palette and typography are in [BRAND.md](BRAND.md).

## Product principle

**The interface must describe reality, not merely display activity.** “Cancellation requested” is different from “query cancelled”; “connection lost during a write” is different from “write failed”. When the client cannot know the final database state, it must say so clearly.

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
| Telemetry | None |
| Automatic retry | None for SQL statements |
| Execution | One statement per run; multi-statement scripts and stored-routine `DELIMITER` support deferred |

## Documents

- [Product specification](PRODUCT_SPEC.md) — target user, problem, scope, non-goals and success criteria.
- [UX specification](UX_SPEC.md) — layout, interactions, error feedback, keyboard access and design system.
- [Technical architecture](TECHNICAL_ARCHITECTURE.md) — stack, boundaries, connection model, streaming, cancellation and security.
- [Roadmap and acceptance criteria](ROADMAP_AND_ACCEPTANCE.md) — implementation milestones and testable MVP exit criteria.
- [Work plan](WORK_PLAN.md) — session-sized implementation batches with checklists.
- [Progress](PROGRESS.md) — current batch, status and session log (start here to resume).
- [Decisions](DECISIONS.md) · [Benchmarks](BENCHMARKS.md) · [Brand](BRAND.md)

## Release process

1. Bump `version` in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Commit, then push a tag `v<version>` to GitHub.
3. CI builds and smoke-tests every package, then attaches them, with `SHA256SUMS.txt`, to a **draft** release for the tag. Write the notes and publish it.

Builds are unsigned until signing certificates exist (D030). Install smoke scripts: `dev/release/smoke-{linux,macos}.sh` and `smoke-windows.ps1` install a package, run the installed app with `QAPS_SMOKE_OUT=report.json` (it opens, checks itself, writes the report and exits), then uninstall it.

README screenshots: `dev/tour/readme-shots.sh` (macOS) loads the demo schema from `dev/demo/shop.sql` and captures the real app window into `docs/screenshots/`.

## References

Use the official Tauri prerequisites for your OS: Linux relies on WebKitGTK and native system dependencies, macOS on Xcode Command Line Tools (WKWebView), Windows on MSVC build tools and WebView2. Keep toolchain versions pinned by lockfiles and CI, and test the packaged app rather than only the browser development build.

- Tauri prerequisites: https://v2.tauri.app/start/prerequisites/
- Tauri Channels and frontend communication: https://v2.tauri.app/develop/calling-frontend/
- Angular Signals: https://angular.dev/guide/signals
- CodeMirror 6: https://codemirror.net/
- MySQL async driver: https://docs.rs/mysql_async/latest/mysql_async/
