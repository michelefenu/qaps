# Work plan

Implementation is split into **session-sized batches**. Each batch has a goal, dependencies, a task checklist, deliverables and a **Verify** section. Tick tasks (`- [x]`) as they finish so work can resume mid-batch. Status lives in [PROGRESS.md](../PROGRESS.md); decisions go in [DECISIONS.md](DECISIONS.md); measurements in [BENCHMARKS.md](BENCHMARKS.md).

Milestones map to [ROADMAP_AND_ACCEPTANCE.md](ROADMAP_AND_ACCEPTANCE.md). Platforms: Linux, macOS, Windows (Linux primary dev/test target).

Rules for every batch:
- Don't start a batch until its dependencies are `done` (or the deviation is recorded in DECISIONS).
- If a task turns out bigger than expected, split it here (e.g. `B13a`/`B13b`) rather than leaving a batch half-done silently.
- A batch is `done` only when its Verify section passes; record any skipped check in PROGRESS as a blocker or known gap.

---

## B00 — Repo setup
**Depends on:** —
- [x] Move README and docs from `cairn-mvp/` to repo root; remove `cairn-mvp/`
- [x] Update docs for Linux + macOS + Windows scope
- [x] Create PROGRESS.md, docs/WORK_PLAN.md, docs/DECISIONS.md, docs/BENCHMARKS.md, CLAUDE.md
- [x] Add `.gitignore`
- [x] Initial commit

**Verify:** root contains README.md, CLAUDE.md, PROGRESS.md, docs/; `cairn-mvp/` gone; PROGRESS shows B01 as next.

---

# Milestone 0 — Technical spikes

## B01 — Scaffold Tauri 2 + Angular
**Depends on:** B00
- [x] Record pinned toolchain versions (Node, npm, Angular, Rust, Tauri CLI) in DECISIONS (D004)
- [x] Generate Angular app (standalone, SCSS, strict TS, no SSR) at repo root (`src/`)
- [x] Add Tauri 2 (`src-tauri/`), wire `beforeDevCommand`/`beforeBuildCommand`
- [x] Create folder layout from TECHNICAL_ARCHITECTURE §3 (empty modules with `mod` stubs / `.gitkeep`)
- [x] Strict CSP in `tauri.conf.json`; minimal `capabilities/` (no fs, no shell, no remote URLs) (D005)
- [x] One trivial typed command (`app_version`) called from Angular to prove IPC
- [x] Lint (ESLint) + Prettier + `rustfmt.toml`/clippy config
- [x] Commit lockfiles

**Verify:** `tauri dev` opens the window on macOS and shows the version from Rust; `ng build`, `ng lint`, `cargo clippy -- -D warnings`, `cargo test` pass.
**Result (2026-10-21):** passed on macOS 26.6.2. The window showed "Backend: cairn 0.1.0" (confirmed by the user). Lint, typecheck, format check, Vitest (2 tests), clippy `-D warnings` and cargo test (2 tests) all pass. The release `tauri build --bundles app` produced `QAPS.app` at 9.76 MiB.

## B02 — CI skeleton (3-OS matrix)
**Depends on:** B01
- [x] GitHub Actions workflow: matrix `ubuntu-22.04`, `macos-latest`, `windows-latest`
- [x] Frontend job: install, lint, typecheck, unit tests (headless)
- [x] Rust job: `fmt --check`, `clippy -D warnings`, `test`
- [x] Linux system deps install step (WebKitGTK 4.1, libsoup, etc. per Tauri docs)
- [x] Unsigned `tauri build` per OS, upload artefacts
- [x] Cache cargo and node modules

**Verify:** a push runs green on all three OSes and produces three artefacts.
**Result (2026-10-21):** passed. CI run 39625141217 on commit `b8ed877`: all 9 jobs green (frontend, Rust and bundle on ubuntu-22.04, macos-latest and windows-latest). Three artefacts were uploaded: `qaps-linux` 86.7 MB (deb, AppImage, rpm), `qaps-macos` 3.3 MB (aarch64 dmg) and `qaps-windows` 4.7 MB (msi, NSIS). The first run (39623372225) failed `format:check` on Windows because of CRLF checkouts; `.gitattributes` fixed it.

## B03 — Driver + value codec spike
**Depends on:** B01
- [x] `dev/docker-compose.yml` with MySQL 8.x; seed SQL with mixed-type table (DECIMAL(65,30), BIGINT UNSIGNED max, DATETIME(6), TIME(6), NULL vs '', JSON, BLOB, long TEXT, utf8mb4)
- [x] `db/value_codec.rs`: tagged value enum (`Null`, `Int`, `BigIntStr`, `Decimal`, `Text`, `DateTime{raw,precision}`, `Json`, `Binary{len,preview}` …) + serde serialisation
- [x] Streaming query via `mysql_async` (no `collect`/`query()` into Vec); dynamic column metadata extraction
- [x] Unit tests for codec; integration test (feature-gated / env var) against compose DB
- [x] Note any driver limitations in DECISIONS

**Verify:** integration test streams the seed table and asserts exact round-trip of each special value.
**Result (2026-10-21):** passed locally (macOS 26.6.2, MySQL 8.4 in Colima via `dev/docker-compose.yml`). 13 unit tests (11 for the codec) and 3 integration tests pass: the text protocol round-trips all 20 columns × 3 rows exactly, the binary protocol gives identical values, and multiple result sets plus a rowless statement stream correctly. Clippy `-D warnings` and fmt are clean. CI runs the integration tests on the Linux Rust job (see PROGRESS for the run).

## B04 — Cancellation spike
**Depends on:** B03
- [x] `db/cancellation.rs`: separate control connection, `KILL QUERY <id>`
- [x] Model `requested` vs `confirmed` vs `unconfirmed` (5 s grace)
- [x] Test: `SELECT SLEEP(30)` cancelled, target session reports interruption, session still usable (or discarded if desynced)
- [x] Test: control user lacking privilege → `unconfirmed`/permission error, not silent
- [x] Record cancel latency in BENCHMARKS

**Verify:** tests pass; cancel confirmed < 5 s locally.
**Result (2026-10-21):** passed locally (macOS 26.6.2, MySQL 8.4 in Colima). There are 3 unit tests (confirmed, unconfirmed after the grace period, KILL error classification) and 4 integration tests: SLEEP(30) is cancelled and the session stays usable; a cross join reports 1317 and the session stays usable; a low-privilege control user gets `Permission` 1095 and the query keeps running; an unknown target gives `TargetGone` 1094. 3 runs out of 3 were green, with Stop → confirmed at 2–4 ms (BENCHMARKS). The Linux CI job runs them against the compose DB.

## B05 — IPC batching + backpressure spike
**Depends on:** B03, B01
- [x] Tauri `Channel` streaming of batches (≤100 rows or ~64 KiB, whichever first)
- [x] Credit/ack scheme: frontend acks batches; backend pauses when in-flight credits are exhausted
- [x] Synthetic generator (no DB) for 50k/500k rows of mixed width
- [x] Measure throughput + memory on WebKitGTK, WKWebView, WebView2; record in BENCHMARKS (M5 desktop plus the three CI runners, D013)
- [x] Decide batch size / credit defaults → DECISIONS

**Verify:** 500k-row stream completes on each OS without unbounded memory growth; numbers recorded.
**Result (2026-10-21):** macOS passes. The 500k-row stream completes in ~1.6 s at ~316k rows/s, and 2M rows show no growth (backend flat at 102 MiB; WebView Q2 252 / Q4 263 MiB). There are 6 streaming unit tests plus 1 for the generator in Rust, and 3 Vitest tests for ack ordering. **Update 2026-10-22:** the 500k-row stream completes with bounded memory on the Linux (41k rows/s), Windows (17k rows/s) and macOS (173k rows/s) CI runners (D013).

## B06 — Editor + grid in webviews spike
**Depends on:** B05
- [x] CodeMirror 6 + `@codemirror/lang-sql` component (highlighting, selection, bracket match, keyword completion)
- [x] AG Grid Community fed from the B05 stream, virtualised, 50k rows
- [ ] Check Ctrl/Cmd+Enter, Ctrl/Cmd+S, Ctrl/Cmd+L, Esc on each OS; list conflicts in DECISIONS (CodeMirror conflicts listed in D010; the real-key check on each OS is pending)
- [x] Lazy-load editor/grid bundles; record bundle sizes
- [x] Record scroll smoothness / render time in BENCHMARKS (macOS; Linux/Windows via the manual workflow)

**Verify:** on all three OSes editor input works and 50k rows scroll smoothly.
**Result (2026-10-21):** macOS, automated part passes. 50k rows show first rows in 29–40 ms and are fully loaded in 0.56 s. Smooth scroll has 0 jank frames out of 300 (p99 ≤ 19 ms); fling p99 is 31–34 ms. Typing in a 5,000-line document has p99 18–19 ms. Completion becomes active and the synthetic Run/Save/Esc reach the keymap. Vitest: 10 tests. **Update 2026-10-22:** the automated part also runs on the Linux, Windows and macOS CI runners: 50k rows load, scroll and type, completion works and synthetic shortcuts arrive (D013). **Pending:** the real-key shortcut and typing check on each OS.

## B07 — Keyring spike + M0 exit review
**Depends on:** B01
- [x] `secrets/` adapter over a Rust keyring crate (Secret Service / Keychain / Credential Manager)
- [x] Session-only in-memory fallback when no unlocked store; never plaintext on disk
- [x] Tests (manual matrix where CI can't): store, read, delete, locked/unavailable store
- [x] **M0 exit review:** list any unresolved blocker; write summary entry in DECISIONS

**Verify:** credential round-trip works on each OS; fallback path exercised; M0 exit entry written.
**Result (2026-10-22):** 6 unit tests cover the round trip, a locked store with no silent fallback, explicit session-only, a missing store, redaction and key validation. The macOS Keychain round trip passes. Linux (bookworm container) passes the no-D-Bus (unavailable), unlocked gnome-keyring (round trip) and locked gnome-keyring (prompt dismissed → unavailable) scenarios. The M0 exit entry is written (D012). **Update 2026-10-22:** the Windows Credential Manager and macOS runner round trips pass in CI run 39734905094 (D013).

---

# Milestone 1 — Shell and connections

## B08 — Design system + app layout
**Depends on:** B06
- [x] SCSS tokens: 4/8 px spacing, graphite/slate surfaces, amber/copper accent, environment colours (Local/Dev/Staging/Production)
- [x] Light/Dark/System theme switching; reduced-motion respected
- [x] Angular CDK for overlays/focus; base components (button, icon button, input, select, tabs, badge, dialog)
- [x] Layout: resizable/collapsible sidebar, header with environment label, tab strip, editor/results split, status bar
- [x] Visible focus styles; accessible names

**Verify:** layout matches UX_SPEC §2 in both themes; keyboard Tab cycles visibly through regions.
**Result (2026-10-22):** passed in Chrome through `npm start`: screenshots in light and dark, a live theme switch from the Settings dialog, a recorded Tab order with a visible focus ring on every stop, and F6 visiting all five regions. 23 Vitest tests (13 new: theme, layout prefs, tab strip, splitter, env badge, shell landmarks/sidebar/tabs/F6). The contrast check passes in both themes. Lint, typecheck and clippy are clean, and the Tauri build loads and routes (`QAPS_IPC_BENCH` smoke test). Native-webview visual checks are part of the pending real-key session (D013).

## B08b — Rename to QAPS + brand palette and typography
**Depends on:** B08
- [x] Rename Cairn → QAPS everywhere: product name, window title, docs, crate/package/Angular project names, bundle id, keyring service, env vars, test DB/users, storage keys, CI artefacts (D015)
- [x] New tagline without platform: "A simple SQL client."; brand doc saved as `docs/BRAND.md`
- [x] Tokens re-themed to the brand palette (dark exact, light derived); contrast re-checked
- [x] Bundle Inter and JetBrains Mono (OFL) locally; no ligatures in code
- [x] Adopt the owner's Nur theme as the colour scheme (Dark/Light), Laguna accent, AA-adjusted (D016)
- [x] Logo/app icon: concepts in three rounds; owner chose B "Broken jamb"; final assets, Tauri icon set, favicon and header mark (D017)
- [ ] Name availability check (GitHub, domains, trademarks) and GitHub repository rename: owner's action

**Verify:** no `cairn` left except historical references; all checks and tests pass under the new names; both themes reviewed.
**Result (2026-10-22):** `git grep -i cairn` matches only the historical `cairn-mvp/` folder references, the B01 quote and the D015 note. Lint, typecheck, Prettier, 23 Vitest, clippy (both feature sets), and 29 unit + 7 MySQL + 2 OS keyring Rust tests pass under the new names, against the recreated `qaps_test` DB and the `it.associazioneproxy.qaps` Keychain service. Contrast passes in both themes. Dark and light were reviewed in Chrome. The palette was then switched to Nur (D016): contrast passes, and Nur Dark/Light were reviewed in Chrome. Logo done (D017): the macOS `.app` bundles with the new `icon.icns`, and the header mark and favicon were checked in Chrome. The name check is still open.

## B09 — Persistence + error contract
**Depends on:** B07
- [x] `persistence/`: rusqlite DB in app-data dir, migration runner, schema v1 (profiles, settings, history placeholder)
- [x] Profile store CRUD (no secrets columns)
- [x] `errors/`: `AppError` (category, phase, mysqlCode, sqlState, driverMessage, retrySafety, queryId, elapsedMs, suggestion) + mapping from `mysql_async` errors
- [x] TS mirror of `AppError` + typed IPC client in `core/`
- [x] Unit tests: migrations, CRUD, error classification table
- [x] Settings store + `settings_*` commands; theme/layout preferences moved from `localStorage` to SQLite (D014 follow-up)

**Verify:** tests pass; inspecting the SQLite file shows no secret fields.
**Result (2026-10-22):** passed. 45 Rust unit tests (16 new: classification table, TS contract shape, cancel/secret/storage mapping, migrations including refusing a newer schema, profile CRUD and validation, rejection of a smuggled `password` field, settings, no secret-like columns) and 29 Vitest tests (6 new). Clippy is clean with and without the bench feature. The release app created `qaps.sqlite3` at schema v1 and wrote `ui.theme` through `settings_set`. `sqlite3 .schema` shows no secret column; the only match is the `password_storage` enum.

## B10 — Connection profiles
**Depends on:** B08, B09
- [x] Commands: create/update/delete/list profile, test connection
- [x] Profile dialog: label, host, port, user, password, default schema, TLS policy, environment, protected flag, timeouts
- [x] Test connection reports phase (connect / TLS / authenticate) + elapsed; 10 s default timeout
- [x] TLS: default VerifyIdentity for remote; weaker modes need explicit choice + warning; never auto-downgrade
- [x] Password to keyring (or session-only); delete keyring entry only after profile delete succeeds
- [x] Failed test preserves form values

**Verify:** success, wrong password, refused, unreachable/timeout, TLS failure each show distinct messages; password absent from DB and logs.
**Result (2026-10-22):** passed. Real MySQL 8.4 classifies distinctly in Rust (`tests/mysql_connect.rs`, 6 tests) and in the running app (`/dev/e2e`, 15/15 steps). `describeError` gives each case a distinct title (unit-tested). The test password appears 0 times in the SQLite DB, WAL and SHM files. The app writes no logs yet; logs are re-checked in B17. Tests: 53 Rust unit (8 new), 37 Vitest (8 new). The dialog was checked in Chrome in both themes.

## B11 — Sessions + schema explorer
**Depends on:** B10
- [x] `connection_manager.rs`: per-tab session, app-generated session IDs validated on every command, unusable-on-failure
- [x] Separate metadata connection so explorer never runs on a busy query session
- [x] `metadata.rs`: schemas, tables, views, columns (information_schema)
- [x] Schema tree UI: lazy expand, refresh, loading/error/empty states, environment badges
- [x] Persistent Production label in header

**Verify:** M1 exit criteria in ROADMAP pass; tree refresh works while a query session is busy.
**Result (2026-10-22):** passed. The explorer refresh took 3.3 ms while a session ran `SLEEP(3)` (`tests/mysql_explorer.rs`, 4 tests), and the `/dev/e2e` run passes 23/23 steps in the real app. The M1 exit criteria (distinct feedback for success, invalid password, unreachable, TLS failure and timeout; no passwords in the state DB) pass through B10. Logs are checked in B17, and protected-profile run confirmation comes with B13. Tests: 53 Rust unit, 19 Rust integration (MySQL + keyring), 44 Vitest (7 new).

---

# Milestone 2 — Query execution and results

## B12 — Query tabs + editor
**Depends on:** B11
- [x] Tabs bound to a connection/session; draft text kept per tab (saved locally on Ctrl/Cmd+S)
- [x] Editor integration from B06 with theme
- [x] Run selection, else whole editor
- [x] Single-statement validator (respects quotes, backticks, comments, `--`/`#`/`/* */`); multi-statement → actionable MVP-limit message
- [x] Unit tests for the validator

**Verify:** validator tests pass; multi-statement script is rejected without executing anything.
**Result (2026-10-22):** passed. The validator has 11 tests (quotes, escapes, backticks, all comment forms, `5--1`, executable/hint comments, unterminated tokens, `DELIMITER`, CRLF). A shell test types a two-statement script, clicks Run and checks the message names line 3 and that `session_open` was never called; a single statement then opens exactly one session. The `/dev/e2e` run in the real app passes 27/27 steps (4 new draft steps, with the v1→v2 migration on the existing dev DB). Checked in Chrome: the rejection message, the unsaved dot, and text kept across tab switches. Statement execution itself is B13. Tests: 58 Rust unit (3 new), 19 Rust integration, 63 Vitest (19 new).

## B13 — Query executor + state machine
**Depends on:** B12, B04, B05
- [x] `query_executor.rs`: `start_query` with Channel; started → metadata → batches → terminal event
- [x] Rust-side counters and monotonic elapsed time
- [x] Execution deadline (default 60 s, per profile, `Never` allowed)
- [x] Angular query-state store with Signals covering every UX §3 state; Run↔Stop toggle; status bar bindings
- [x] Affected rows + warnings for non-result statements
- [x] Tests: Rust state transitions; frontend state-store transitions

**Verify:** editor stays responsive during `SELECT SLEEP(20)`; state labels progress correctly; terminal event only after server result.
**Result (2026-10-22):** passed. In the release app (`/dev/e2e`, 36/36 steps) a CodeMirror view took 152 edits during `SELECT SLEEP(3)` with a worst event-loop lag of 5 ms. The phases went `running → receiving → succeeded`, and `ended` arrived 3,006 ms after Run for a 3,002 ms statement. Stop on `SLEEP(20)` went `running → cancellation_requested → cancelled` (confirmed in 6 ms), the 4 s deadline gave `timed_out` (confirmed) at 4,012 ms, an SQL error kept the session, and the backend refused a two-statement string. A 3 s sleep stands in for the 20 s one: the responsiveness measure doesn't depend on the duration, and the Stop step does run `SLEEP(20)`. `tests/mysql_query.rs` (8 tests) covers streaming, DML counts, warnings, errors, deadline, Stop, Stop with a stalled renderer, a KILL that can't be delivered, and an unconfirmed cancel discarding the session. Real runs found two bugs, both fixed: a SELECT reported the previous INSERT's affected rows (the OK packet was read from the wrong place), and the frontend row counter never moved. The Run/Stop toggle and status bar are covered by shell tests (DOM); the Tauri window can't be screenshotted from the terminal, and the browser preview has no backend. Tests: 67 Rust unit (14 new), 27 Rust integration (8 new), 82 Vitest (19 new).

## B14 — Stop, timeouts, failure modes
**Depends on:** B13
*Note (D022):* B13 already built the shared Stop/deadline path in Rust (KILL QUERY, confirmation, drain, `cancel` summary on `ended`), the Stop button, `outcome_unknown` on a lost connection and session discarding. B14 still owns verifying each item below in the UI, the Reconnect action, protected-profile confirmation and the no-retry assertions.
- [x] Stop → `cancellation_requested` → `cancelled` / unconfirmed (separate certainty field)
- [x] Deadline → `timed_out` + cancellation outcome
- [x] Connection loss mid-statement → `outcome_unknown` (unless proven); no Retry button
- [x] Desynced session discarded; Reconnect action preserves editor + received rows
- [x] Protected profile: confirmation dialog before every execution (profile/env + SQL preview)
- [x] No automatic retries anywhere (assert in tests)

**Verify:** each terminal state reachable and visibly distinct; protected confirmation always shown.

## B15 — Results grid + export
**Depends on:** B13
- [x] AG Grid fed by batches (transaction append, no full rebuild)
- [x] Display formatting separate from raw tagged values
- [x] Row/memory cap with drain-and-discard + durable truncation banner
- [x] Copy cell / row / selected rows (raw values)
- [x] CSV export of loaded rows, labelled as such, via save dialog (scoped capability)
- [x] Results / Messages / Query info tabs

**Verify:** M2 exit criteria pass; 50k rows scroll; cap banner appears; CSV exact for DECIMAL/BIGINT/NULL.

---

# Milestone 3 — History, diagnostics, polish

## B16 — Query history
**Depends on:** B15
- [x] Store executions (profile, time, duration, outcome, SQL text unless disabled)
- [x] Bounded retention (count/age setting), clear all, delete entry
- [x] Setting: don't retain SQL text
- [x] History panel: search, re-open into editor (never auto-run)
- [x] Rust retention tests

**Verify:** disabling SQL retention leaves no SQL in the DB; retention bound enforced.

## B17 — Messages, error details, diagnostics, logs
**Depends on:** B15
- [x] Messages panel keeps all errors/warnings for the tab
- [x] Error view: summary + collapsible details (phase, elapsed, codes, driver message)
- [x] Copy diagnostics: redacted (host/user opt-in), no SQL or credentials by default, explains contents
- [x] Structured rotating logs (query IDs, transitions, durations, categories); no SQL/credentials
- [x] Recovery actions wired (Reconnect, Test connection)

**Verify:** grep logs + diagnostics after a password-bearing session → no secrets or SQL.

## B18 — Accessibility + polish
**Depends on:** B16, B17
- [x] Full keyboard path through all P0 flows; documented shortcuts
- [x] Live-region announcements for state changes (not per batch)
- [x] Empty states, loading skeletons, reduced motion
- [x] Contrast check both themes; text+icon for states and environments
- [x] Renderer reload: restore drafts; never claim an unfinished query finished

**Verify:** usability tasks from PRODUCT_SPEC §6 completed keyboard-only on one OS, smoke-checked on others.

*Manual keyboard run (needs a person: the terminal can't send keystrokes, D028).* With the mouse untouched, in `npx tauri dev` against the compose DB:
1. `F6` to the sidebar → New connection (Tab to it, Enter) → fill the form, Test, Save. Every field is reachable with Tab, the focus ring is visible, and Escape closes the dialog.
2. In the schema tree, use the arrows to expand the connection → `qaps_test` → Tables → `codec_values` → columns.
3. `Mod+T` → choose the connection in the toolbar's Connection select → type `SELECT * FROM codec_values` → `Mod+Enter`. Results appear; `F6` to the results; arrows move cells; `Mod+C` copies a cell.
4. Type `SELECT SLEEP(30)` → `Mod+Enter` → `Mod+.`. The state goes Stopping… → "Query cancelled by MySQL". Escape does nothing to the query.
5. `F6` to the results → arrow to Messages → Details opens with Enter/Space → Copy diagnostics… → Tab through its options → Escape.
6. `F6` to the sidebar → arrow to History → Tab to "Open in new tab" → Enter. A new tab holds the SQL and nothing runs.
7. `Mod+/` lists the shortcuts; `Mod+B` hides and shows the sidebar.
8. With VoiceOver on (Cmd+F5): a run announces "Running…" and then its outcome once, with no counting while rows arrive.

---

# Milestone 4 — Release hardening

## B19 — Integration test suite
**Depends on:** B18
- [x] MySQL 8 service container in Linux CI
- [x] Cases: success, SQL error, permission denied, SLEEP cancel, large result, TLS (self-signed + verify failure), disconnection via toxiproxy
- [x] Frontend tests for IPC error mapping
- [x] Coverage of ROADMAP "Testing baseline" checklist

**Verify:** suite green and repeatable in CI.

## B20 — Packaging + release
**Depends on:** B19, B02
- [x] Linux: .deb, .AppImage, .rpm; document runtime deps
- [x] macOS: .dmg; decide signing/notarisation (DECISIONS)
- [x] Windows: .msi/NSIS; decide code signing; WebView2 bootstrapper
- [x] Install/uninstall smoke test on each OS (macOS + Linux locally; CI run 39932889443: msi, NSIS, dmg, deb, AppImage, rpm each installed, 9/9 self-checks, removed)
- [x] Support matrix + known limitations in README
- [x] Walk the full MVP acceptance checklist in ROADMAP and tick it

**Verify:** artefacts install and run on each OS; acceptance checklist complete or gaps documented.
- Passed 2026-10-23: CI run 39932889443 green on all 15 jobs, the 6 `Install smoke` jobs included (Windows for the first time). Acceptance walk 29 of 30 with the gap documented. Builds stay unsigned previews until the owner has certificates (D030).

---

# Post-MVP (started while B20 waits on owner actions)

## B21 — Schema context per tab
**Depends on:** B13
- [x] Toolbar Schema select lists the profile's schemas (explorer metadata); choosing one switches the tab's session (`USE`, quoted identifier) without running the editor text
- [x] New sessions start in the tab's schema (else the profile default)
- [x] A user `USE x` statement updates the selector (backend reports the session's schema after it)
- [x] Status bar shows the active schema
- [x] Tests: Rust (identifier quoting, USE + DATABASE()), frontend (select, restore, after-USE update)

**Verify:** e2e switches schema and runs an unqualified query against it; selector follows a typed `USE`.

## B22 — Schema-aware autocomplete
**Depends on:** B21
- [x] CodeMirror SQL completion fed from the explorer's tables and columns for the tab's schema (lazy, bounded)
- [x] Refreshes on schema change or explorer refresh; never blocks typing
- [x] Tests and an e2e check

**Verify:** completion lists `codec_values` and its columns after choosing `qaps_test`.

## B23 — MariaDB compatibility tests
**Depends on:** B19
- [x] MariaDB LTS container in dev compose and CI
- [x] Run the MySQL integration suites against it; record differences (KILL, codes, types) in DECISIONS
- [x] Fix or document gaps; decide whether to advertise MariaDB

**Verify:** suites green on MariaDB or each gap documented in the support matrix.

## B24 — Multiple result sets
**Depends on:** B15
- [x] Each result set with columns keeps its own grid (the row cap still counts across the query)
- [x] A "Result 1 · 2 · 3" switcher (ARIA tabs) above the grid; the newest set is shown while streaming
- [x] Copy and CSV export act on the shown set; Query info lists every set
- [x] Tests (sink routing, switcher) and an e2e with a multi-result statement

**Verify:** a statement returning two result sets shows both, each exportable, in the real app.

## B25 — Visual tour of the real window
**Depends on:** B24
- [x] Dev-only `/dev/tour` page (`QAPS_UI_TOUR`, `ipc-bench` builds) that hosts the real shell and walks 13 states: workspace, results, schema tree, error details, diagnostics, truncation, result sets, running, cancelled, history, protected confirmation, settings, light theme
- [x] `dev/tour/run-tour.sh` screenshots the app window at each state (handshake through `tour_shot`), with hard time limits, and refuses a locked screen
- [x] The tour cleans up its profile and history and restores the theme and limits
- [x] One run on an unlocked screen, then review the screenshots and fix what they show

**Verify:** 13 screenshots of the real window, reviewed; visual bugs fixed or listed.

## B26 — Open-transaction awareness
**Depends on:** B13, B14
- [x] Backend reports the session's transaction state after each statement (`SERVER_STATUS_IN_TRANS` from the OK packet; a no-op `DO 0` after a failed statement)
- [x] Toolbar badge "Transaction open" (text + icon) while the tab's session holds one
- [x] Closing the tab, switching its connection or Reconnect asks first when a transaction is open (uncommitted work is rolled back)
- [x] Tests (Rust: BEGIN/COMMIT/ROLLBACK, failure inside a transaction; frontend: badge, confirmations) and e2e

**Verify:** BEGIN shows the badge, COMMIT clears it, closing an open-transaction tab asks first; on MySQL and MariaDB.

## B27 — Quit safely
**Depends on:** B26
- [x] Window close and the app's Quit are held in Rust and the page is asked (`quit-requested` / `quit_ack` / `app_quit`); the app quits anyway after 2 s if the page doesn't answer
- [x] Dialog listing unsaved tabs, running statements and open transactions: Cancel · Quit (without saving) · Save drafts and quit
- [x] macOS: our own "Quit QAPS" (⌘Q) replaces the predefined one, which bypassed any hold
- [x] Explicit exits (`app.exit(n)`: autoruns, smoke) are never held and keep their exit code
- [x] Tests: dialog specs; tour checks in the real app (menu, held close, Cancel); smoke exit codes 0 and 2

**Verify:** closing with an unsaved tab asks first and Cancel keeps the app; a smoke failure still exits non-zero.

## B28 — Run to CSV file (full results)
**Depends on:** B15, B19
- [x] "Run to CSV file…" (toolbar + shortcut): pick the file first (save dialog in Rust), then the statement runs once and Rust streams every row into the file, without the result cap or the grid
- [x] Same CSV rules as the loaded-rows export (D024), byte for byte (shared test vectors)
- [x] Progress (rows written) and Stop; the file is moved into place only when the statement succeeded, otherwise the partial file is removed and the message says so
- [x] Protected-profile confirmation and history apply as for any run; nothing is re-run
- [x] Tests: Rust CSV writer vectors, MySQL test (large result to file, cancel removes it), frontend specs, e2e

**Verify:** a 1M-row SELECT writes 1M rows with exact values while the UI stays responsive; Stop leaves no file.
- Passed 2026-10-23 (Linux, release app, `/dev/e2e` 64 of 65, the miss being the usual history guard skip): 1,000,000 rows to file in 1.1–1.3 s, 70,888,907 bytes as computed, worst event-loop lag 4 ms while typing; spot-checked first/last lines and NULL vs `""`. Stop on `SELECT SLEEP(20)` → cancelled, no file. The codec run-to-file CSV is byte-identical to the loaded-rows export (`cmp`). MySQL only locally; MariaDB runs in CI.


## B29 — Table preview from the schema tree
**Depends on:** B11, B13
- [x] Double-click (or Enter) on a table or view in the schema tree opens a new query tab on its connection and schema with `SELECT * FROM \`schema\`.\`table\` LIMIT 1000` and runs it; the user's other tabs are untouched
- [x] Same run path as Run: statement check, protected-profile confirmation, history; names quoted with doubled backticks
- [x] Keyboard: Enter on a table previews, Space and Right/Left still expand; shortcut list and UX_SPEC §6
- [x] Tests: tree spec (Enter, Space, double-click, quoting), shell spec (new tab, session in the table's schema, the run)

**Verify:** a double-click on a table shows its first 1,000 rows in a new tab, and the tab you were editing keeps its text.
- Passed 2026-10-23 through specs only (frontend 182/182). Not tried by hand in the window: the terminal can't double-click.

## B32 — Table tab (Data | Structure)
**Depends on:** B29, B31
- [x] Review of the first table-workspace attempt (uncommitted): layout overlapped the results, query toolbar left on a table tab, extra click for data, `DEFAULT new` unquoted and column comments dropped on Edit, tabs duplicated and kept in reload recovery. Frontend redone; backend `table_details` kept (D047)
- [x] Table tab: its own bar (`schema.table · engine`, Data | Structure, Open in SQL editor, Refresh/Stop), no query toolbar or editor; one tab per table; first 1,000 rows on open; table icon in the tab strip; not a draft and not in reload recovery; closed when its profile is deleted
- [x] Structure: columns, indexes, foreign keys and a collapsible `CREATE TABLE` with Copy, on one scrolling page; reloaded when the tab is shown again. Views: columns only, no actions
- [x] Add/Edit/Drop open the ALTER in a new SQL tab on the same connection and schema; Edit uses the column's line from `SHOW CREATE TABLE`
- [x] Tests: `table-tab` spec (SQL helpers, Edit keeps the comment, views), store (dedupe, mode), shell (open runs the preview, no toolbar, reopen selects); Rust `table_details` integration test (composite PK/FK, unique, comment) on MySQL and MariaDB

**Verify:** double-click a table shows its rows with no query toolbar; Structure fits and scrolls on its own; Edit opens a correct MODIFY in a SQL tab; double-click again re-selects the tab.
- Passed 2026-10-25: frontend 201/201, lint, typecheck and format clean; Rust clippy/fmt clean, 89 unit, `mysql_explorer` 5/5 on MySQL 8.4 and MariaDB. Browser preview in Chrome with a mocked backend (light and dark): rows full height, Structure, Edit `note` → `MODIFY COLUMN … COMMENT 'internal'` on Local dev/app, re-open selects the same tab, view read-only. Not checked in the Tauri window with a real ALTER.

## B31 — Query toolbar guidance
**Depends on:** B21, B30
- [x] Schemas load when the tab gets a connection (not on select focus); no double load while one is in flight
- [x] Schema list states in the toolbar: "Loading schemas…", a retry button on failure (asks for a rejected password), "Default (x)" / "Server default"
- [x] Run without a connection stays enabled and leads to the connection select; "Choose a connection…" with an outline (a hint only when there are no profiles)
- [x] Connection and schema grouped after a separator; transaction badge after them
- [x] New tabs default to the active profile, else the current tab's, else the only one
- [x] Tests: shell specs (eager load, connecting wait, retry with password, Run guidance), tab store default profile

**Verify:** a new tab without a connection says what to do and Run leads to the select; picking a connection fills Schema before it is opened.
- Passed 2026-10-23: frontend 192/192 (3 runs), lint clean. Browser preview (Chrome): hint, outline, Run focuses and opens the connection select. Not checked in the Tauri window, which needs the WebKitGTK schema-popup case with a real profile.

## B30 — Activity bar
**Depends on:** B08, B18
- [x] Fixed left bar: Connections and History (replacing the sidebar's tab strip), Keyboard shortcuts and Settings at the bottom; the header keeps only the brand and the connection badge
- [x] Clicking the shown view hides the sidebar, another view shows it; `Mod+B` unchanged
- [x] Vertical toolbar semantics (one tab stop, arrows/Home/End, `aria-pressed`, `aria-controls`), its own F6 region; active view marked by an edge bar, not colour alone
- [x] Tests: activity bar spec, shell specs (collapse, switch, landmarks, F6), tour selectors

**Verify:** the sidebar collapses and switches from the bar with mouse and keyboard; nothing is left in the header but the brand and the badge.
- Passed 2026-10-23: frontend 187/187 (2 runs). Checked in the browser preview (Chrome, light and dark): bar 40 px, views top and actions bottom, collapse, then History opens on History. Not checked in the Tauri window.
