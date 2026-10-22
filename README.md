# Threshold SQL — MVP project brief

> **Name:** Threshold SQL (provisional until the availability check below)  
> **Tagline:** A fast, reliable SQL client.  
> **Status:** M0 technical spikes done; M1 application shell in progress (see [PROGRESS](PROGRESS.md)).

Threshold SQL is a cross-platform (Linux, macOS, Windows) desktop SQL client, starting with MySQL and MariaDB, built around three priorities: **responsive UX, dependable query execution, and honest feedback**. It should feel quick without hiding what's happening, and it should never present an uncertain database outcome as a confirmed success or failure.

Brand direction, palette and typography: [docs/BRAND.md](docs/BRAND.md). The project was called *Cairn* until 2026-10-22 (D015).

The name is provisional: GitHub, domains, app stores and trademarks must be checked before it is used publicly.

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
| First database target | MySQL 8.x; MariaDB support only advertised after compatibility tests |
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

## Initial developer setup

Use the official Tauri prerequisites for your OS: Linux relies on WebKitGTK and native system dependencies, macOS on Xcode Command Line Tools (WKWebView), Windows on MSVC build tools and WebView2. Keep toolchain versions pinned by lockfiles and CI, and test the packaged app rather than only the browser development build.

- Tauri prerequisites: https://v2.tauri.app/start/prerequisites/
- Tauri Channels and frontend communication: https://v2.tauri.app/develop/calling-frontend/
- Angular Signals: https://angular.dev/guide/signals
- CodeMirror 6: https://codemirror.net/
- MySQL async driver: https://docs.rs/mysql_async/latest/mysql_async/

## Research note on the name

Quarry is intentionally excluded: https://www.quarrydb.app/ is an existing SQLite client/builder and describes a Tauri 2 + Angular + Rust stack. Threshold SQL is only a working name, not a trademark-clearance conclusion.
