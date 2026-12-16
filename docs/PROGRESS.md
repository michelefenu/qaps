# Progress

**Current batch:** none: B00–B28 are done or wait only on manual checks
**Next step:** Owner actions: the manual checks (B18 keyboard-only and VoiceOver run, checklist in WORK_PLAN B18; B15 copy/save dialog by hand; B06 real-key shortcuts incl. `Mod+Shift+Enter`), the certificates for signing (D030), confirming the publisher and the name check. Then plan the next post-MVP batch with the owner.

Batch definitions and task checklists are in [WORK_PLAN.md](WORK_PLAN.md).

## Status
| Batch | Title | Milestone | Status | Commit |
|---|---|---|---|---|
| B00 | Repo setup | — | done | 8aac013 |
| B01 | Scaffold Tauri 2 + Angular | M0 | done | b7a9566 |
| B02 | CI skeleton (3-OS matrix) | M0 | done | b7277fe, b8ed877 |
| B03 | Driver + value codec spike | M0 | done | 00ee962 |
| B04 | Cancellation spike | M0 | done | 6f2901c |
| B05 | IPC batching + backpressure spike | M0 | done | f6954ea |
| B06 | Editor + grid in webviews spike | M0 | in-progress | 68ed053 |
| B07 | Keyring spike + M0 exit review | M0 | done | 8314312 |
| B08 | Design system + app layout | M1 | done | 570db99 |
| B08b | Rename to QAPS + brand palette/typography | M1 | in-progress | |
| B09 | Persistence + error contract | M1 | done | 713c84a |
| B10 | Connection profiles | M1 | done | 914c814 |
| B11 | Sessions + schema explorer | M1 | done | 23dcb55 |
| B12 | Query tabs + editor | M2 | done | 25acf13 |
| B13 | Query executor + state machine | M2 | done | 1e6a081 |
| B14 | Stop, timeouts, failure modes | M2 | done | d898a0d |
| B15 | Results grid + export | M2 | done | faa5900 |
| B16 | Query history | M3 | done | 69e0d24 |
| B17 | Messages, error details, diagnostics, logs | M3 | done | 38907c1 |
| B18 | Accessibility + polish | M3 | in-progress | |
| B19 | Integration test suite | M4 | done | d96e957, 75ded95 |
| B20 | Packaging + release | M4 | done | c8c7403 |
| B21 | Schema context per tab | post-MVP | done | 93e95ca |
| B22 | Schema-aware autocomplete | post-MVP | done | 7014eb9 |
| B23 | MariaDB compatibility tests | post-MVP | done | a60d151 |
| B24 | Multiple result sets | post-MVP | done | 4371606 |
| B25 | Visual tour of the real window | post-MVP | done | 4aae625 |
| B27 | Quit safely | post-MVP | done | dbb6a74 |
| B28 | Run to CSV file | post-MVP | done | c38bb5e |
| B26 | Open-transaction awareness | post-MVP | done | b03b22b |
| B29 | Table preview from the schema tree | post-MVP | done | 05f4954 |
| B30 | Activity bar | post-MVP | done | d878f03 |
| B31 | Query toolbar guidance | post-MVP | done | b6b55c8 |
| B32 | Table tab (Data \| Structure) | post-MVP | done | e990176 |

Statuses are `todo`, `in-progress`, `blocked` and `done`.

## Blockers / open questions
- B32: running a generated ALTER from a table tab and seeing Structure refresh was not checked in the Tauri window with a real profile (only the browser preview with a mocked backend, and the Rust test for the metadata).
- B18 (deferred by the owner, do it later): the keyboard-only usability run (WORK_PLAN B18 checklist) and a VoiceOver check need a person. The terminal can't send keystrokes (macOS Accessibility permission), though it can now take window screenshots.
- B15: copy (`navigator.clipboard`) and the native save dialog were exercised only in unit tests and through the dev-only export path, not by hand in the app window. This needs a person, like the B06 real-key check.
- GitHub repo is now `michelefenu/qaps` (renamed from `treshold-sql` on 2026-12-16, D051; GitHub redirects the old names). The local folder `~/GIT/cairn` stays (Claude Code's project memory is tied to the folder path).
- B06 frame-timing runs need an unlocked, awake screen (run them under `caffeinate -d`): WKWebView stops `requestAnimationFrame` while the screen is locked. The lab reports this instead of hanging.
- B06 real-key shortcut and typing check hasn't been done on any OS. It needs a person at the keyboard; see D010.
- B07: a locked macOS keychain and a locked Windows profile are manual checks (not automated).
- Windows runner IPC throughput is low (~17k rows/s); profile WebView2 on real hardware in B13/B15 (D013).
- M0 isn't formally exited until the real-key shortcut check is done on each OS (D013).
- Is the name "QAPS" free to use? GitHub, domains and trademarks must be checked before any public release (BRAND §10).
- macOS notarisation and Windows code signing need the owner's certificates (D030: unsigned previews until then). The publisher "Associazione Proxy" needs the owner's confirmation.

## Session log
### 2026-12-16 — First public release (D051)
- The repository goes public as `qaps`, with `v0.1.0` as its first release; no feature changes.
- MIT license; a new user-facing README with four screenshots of the real window (tour `readme` set on a demo `shop` schema, throwaway HOME); project brief and PROGRESS moved to `docs/`; the "Threshold SQL" logo concepts removed; tag pushes build a draft release with every package and SHA256SUMS.
- Verified: frontend 220/220, lint, typecheck and format clean; clippy clean. The first `v0.1.0` CI run failed the dmg install smoke: `bundle.licenseFile` had made the dmg ask for an EULA. Removed it (D051), the local dmg smoke passed, and the re-tagged run passed every job on all three OSes, all six install smokes included.
- Release `v0.1.0` published: https://github.com/michelefenu/qaps/releases/tag/v0.1.0 (deb, rpm, AppImage, universal dmg, msi, NSIS, SHA256SUMS.txt; the deb checked against its checksum after download). Repo renamed to `michelefenu/qaps`, with a description and topics, and made public.
- CI: Docker Hub refused the runners' image pulls; the images now come through `mirror.gcr.io` (D051). The `v0.1.0` tag and its release packages come from that commit's CI run.

### 2026-10-25 — B32 (D047)
- Owner asked for a review of the uncommitted table-editing work. In Chrome (browser preview with a mocked backend) the columns drew over the results, the query toolbar stayed on the table tab, data needed an extra click, Edit produced `DEFAULT new` unquoted and dropped column comments, and table tabs were duplicated and leaked into reload recovery as empty SQL tabs.
- With the owner: a separate table tab (Data | Structure, no query toolbar), structure read-only, and every change opens as ALTER in a SQL tab (Edit from the `SHOW CREATE TABLE` line). Frontend redone; backend kept, plus a clippy fix (an unused `ORDINAL_POSITION` column) and an integration test.
- Verified: frontend 201/201, lint/typecheck/format clean; Rust clippy/fmt clean, 89 unit, `mysql_explorer` 5/5 on MySQL and MariaDB; Chrome light and dark. Not checked in the Tauri window with a real ALTER.

### 2026-10-23 — Sidebar connect button (D046)
- Owner: no connecting by clicking a profile; an explicit connect/disconnect icon and a green dot for live connections. Done; Enter still connects for keyboard users. Frontend 193/193; checked in the browser preview.

### 2026-10-23 — Icons
- Owner: icons barely readable and Edit connection unclear. Now Lucide (ISC) behind the same `Icon` API, 16 px inline and 20 px on the activity bar, with a pencil for Edit connection (D045). Frontend 192/192; checked in the browser preview.

### 2026-10-23 — B31
- Owner report: it wasn't clear that Run was disabled for lack of a connection, and the Schema dropdown was sometimes empty. Causes: a tooltip on a disabled button; schemas loaded only when the native select opened; silent failures (connecting, password not saved). Fix and owner choices in D044.
- Verified: frontend 192/192 (5 new tests), lint clean; browser preview checked with no profiles. Not checked in the Tauri window with a real profile (the original WebKitGTK case): add it to the Linux manual checklist.

### 2026-10-23 — B30
- Owner request: a fixed left activity bar (VS Code style) with Connections/History, Shortcuts and Settings; the header buttons and the sidebar's tab strip are gone (D043).
- Verified: frontend 187/187 (2 runs), lint and format clean; checked in the browser preview in both themes. Not checked in the Tauri window (tour screenshots are macOS-only).
- Also recorded D042 (signal stores, no NgRx) and the Linux grid performance pass (D041) earlier today.

### 2026-10-23 — Grid performance pass (D041)
- Owner asked whether the grid uses every optimisation. Audit, then the first Linux/WebKitGTK measurement: smooth scroll was ~29–36 ms/frame. The WebKit DMABUF renderer was the main cause; Linux now starts with it off (re-`exec`, no `unsafe`; `=0` opts out). Also `rowBuffer` 5, OnPush on the last five components, and a once-per-frame row counter in the run state.
- Result with checkboxes: smooth 29 → 16 ms median (60 fps), fling and jumps 51/60 → 35 ms. Frontend 183/183 (3 runs), Rust clippy/fmt clean, smoke 9/9 exit 0 (2 when the report can't be written), `/dev/e2e` 64 of 65 (history guard skip).
- Open for the owner: whether to keep the row checkboxes (~10 ms per full redraw on WebKitGTK).

### 2026-10-23 — B29
- Owner request: double-click (or Enter) on a table or view in the schema tree opens its first 1,000 rows in a new tab, on that connection and schema, through the normal run path (protected confirmation, history). Space and arrows still expand (D040).
- Verified through specs only: frontend 182/182 (3 new). Not tried by hand in the window; add it to the Linux manual checklist.

### 2026-10-23 — B20 closed
- Pushed B28 on the owner's request. CI run 39932889443 is green on all 15 jobs: frontend, Rust (MySQL and MariaDB, `mysql_query` 17/17 on each with the two B28 tests), bundles, and the first `Install smoke` run: msi, NSIS, dmg, deb, AppImage and rpm each installed, 9/9 smoke self-checks, removed. Windows is now tested.
- B20 is done. Signing stays open as an owner action (D030); builds are unsigned previews.
- `gh` is now installed and logged in on the Linux machine too.

### 2026-10-23 — B28
- Run to CSV file: the save dialog first, then one run whose every row Rust writes into the file, past the result cap and without the grid. Progress and Stop as for any run; the file is moved into place only on success, otherwise removed, and Messages says which. Protected confirmation and history apply as usual (D039). `Mod+Shift+Enter` added to the shortcut list and UX_SPEC §6.
- Verify passed on Linux: `/dev/e2e` 64 of 65 in the release app (the history guard skip: the owner has 6 entries). 1M rows to file in 1.1–1.3 s with the exact computed size and 4 ms worst lag; Stop leaves no file; the run-to-file CSV of `codec_values` is byte-identical to the loaded-rows export. Rust 89 unit tests, `mysql_query` 17/17 (2 new), clippy and fmt clean; frontend 179/179.
- The local MySQL volume predated `04_procedures.sql` (the CALL e2e step failed); loaded it into the running DB. MariaDB wasn't run locally (no image); CI covers it.
- Not checked by hand in the window: the toolbar button, the native save dialog and the real `Mod+Shift+Enter` key.

### 2026-10-23 — B25 review + B27
- First visual review of the real window (14 tour screenshots) found and fixed: workspace wider than the window with a long editor line (the grid's implicit auto column), header and status bar ignoring the tab's own connection, clipped sidebar badges, "in 0 s", icon spacing, leftover tour profiles (D036). Re-ran the tour; all fixes confirmed in the window.
- B27: quitting is held until the page checks for unsaved tabs, running statements and open transactions (dialog with Save drafts and quit). ⌘Q is our own menu item on macOS, a hung page can't block quitting (2 s), explicit exit codes pass, and log lines are flushed at exit (D038).
- Verified: frontend 175/175; tour 14/14 with the three B27 checks passing in the real app; smoke exit codes 0 and 2 preserved.

### 2026-10-23 — B26
- The tab now knows when its session holds an open transaction (the server's status flag, reported after every statement). The toolbar shows a "Transaction open" badge, closing the tab or switching connection asks before rolling back, and a lost connection mid-transaction says so (D037).
- Verify passed: Rust 89 unit tests and every MySQL suite (`mysql_query` 15/15 on MySQL and MariaDB), frontend 171/171 (3 runs), `/dev/e2e` 59 of 60 on both servers (the guard skip).
- Also made the shell specs wait on state instead of fixed delays (they were flaky under load).

### 2026-10-23 — B25 (tooling)
- Added the `/dev/tour` visual tour and `dev/tour/run-tour.sh`, which screenshots the real app window in 13 states (D036). The tour ran end to end (all steps acknowledged, cleanup done), but the screen was locked, so no screenshots yet. The script now detects that.

### 2026-10-22 — B24
- Each result set now gets its own grid, with an ARIA "Result 1 · 2" switcher; copy and export act on the shown set, and OK-only sets add nothing. Added a seed procedure `two_sets()` (D035).
- Verify: shell spec (two sets, switcher, keyboard, export) and `/dev/e2e` 58 of 59 on both MySQL and MariaDB with the new CALL step (the guard skip as before). Frontend 170/170. Not checked by eye in the window: the terminal can't click.

### 2026-10-22 — First-rows timing resolved
- Rebuilt the B06 commit next to HEAD: 34–39 ms vs 36–41 ms to first rows, the same. The B15 "regression" was an occluded window throttling frames (BENCHMARKS). Blocker removed.

### 2026-10-22 — Dependency hygiene
- Cleared the long-open `npm audit` blocker: `@angular/build`/`cli` 22.2.4 and an npm override pinning Vite 8.3.5. Audit now reports 0 vulnerabilities, and build, tests, dev server and the release smoke run all pass (D034).

### 2026-10-22 — B23
- Added MariaDB 11.4 LTS to the dev compose file and CI. Every server suite (connect, codec, cancel, query, explorer, logs, network) passes on it with no product change, and the app e2e passes 57 of 58 on both MySQL and MariaDB (the guard skip). Differences are recorded and documented (D033). MariaDB 11.4 is now advertised in the README support matrix.
- Tests now generate rows with portable cross joins instead of MySQL-only recursive CTE hints.
- The CI MariaDB job hasn't run yet (unpushed).

### 2026-10-22 — B22
- Added schema-aware completion: tables, referenced and aliased columns, and schemas, from the metadata connection, async so it never blocks typing (D032).
- e2e fixes: keep the window in front (occluded-window timer throttling had faked a 1 s UI lag), 3% slack for the VM clock in the `SLEEP` checks, and history cleanup moved last. Earlier runs had left e2e entries in the owner's History; they're removed now and the owner's 4 entries are untouched.
- Verify passed: `/dev/e2e` 57 of 58 (the retention step correctly skips because of the owner's own entries), including "completion lists real tables and an alias's columns" (20 columns of `codec_values`). Frontend 169/169.

### 2026-10-22 — B21
- The toolbar's Schema select now works: it lists schemas from the metadata connection, switches the tab's session with a quoted `USE` (or opens the next session in it), and follows a typed `USE` via a new `schemaChanged` stream message. The status bar shows the schema, and drafts store it (schema v4) (D031).
- Verify passed: `/dev/e2e` 56 of 57 (the one miss is the history guard refusing to wipe the owner's 5 entries, as before), with the new schema steps all green. Rust 88 unit tests plus `mysql_query` 14/14; frontend 164/164. The real window shows the select.

### 2026-10-22 — B20 (part 1)
- Added package metadata and per-OS settings (universal macOS `.dmg`, embedded WebView2 bootstrapper, per-user NSIS), a smoke mode built into every build (`QAPS_SMOKE_OUT`, 9 self-checks; it caught a reverted D027), install/smoke/uninstall scripts for each OS and a CI `Install smoke` matrix. Also README install notes, support matrix and known limitations, and the acceptance walk: 29 of 30 ticked with evidence (D030).
- Verified locally: universal `.dmg` on macOS 26; `.deb`, AppImage and `.rpm` built in an arm64 Ubuntu 22.04 container and each installed, smoke-tested and removed in fresh Ubuntu 22.04 / Fedora 41 containers.
- Not done: the CI smoke jobs (unpushed), so Windows is untested, and signing (needs the owner's certificates). The publisher "Associazione Proxy" needs the owner's confirmation.

### 2026-10-22 — B19
- Added toxiproxy to the dev compose file and to CI, with `tests/mysql_network.rs`: reset mid-statement, reset while streaming, a silent link against the deadline, and a slow connect. Added MySQL cases for permission denied, Stop on `SLEEP(30)` in under 5 s, 300k rows with bounded in-flight batches, and Verify CA. Added frontend specs mapping IPC errors for all 26 methods (D029).
- The silent-link test found a real hang: a deadline whose KILL can't reach the server waited forever. Fixed: an unreachable server means waiting the grace period, then abandoning the statement (`timed_out`/`outcome_unknown`, session discarded, Reconnect offered).
- Verify (local): the full Rust suite with MySQL and toxiproxy passed 3 times in a row (86 unit tests plus every integration binary); frontend 160/160.
- Pushed on the owner's request (B08–B19, 23 commits). CI run 39795687788 failed in Frontend on all OSes: Angular's Vitest default `isolate: false` let another spec's module mock and globals leak into `ipc-errors.spec`. Fixed with `"isolate": true` and a bridge stub (D029). CI run 39806529151 is green on all 9 jobs; on Linux `mysql_network` ran 4/4 and `mysql_query` 13/13 against the compose MySQL and toxiproxy, and all three bundles built.

### 2026-10-22 — B18
- Added shortcuts (`Mod+.` Stop, `Mod+T`, `Mod+B`, `Mod+/` list), single live regions that announce each state once, state icons next to labels, loading skeletons, a contrast pass (90 pairs, which found and fixed a matched-bracket failure), and renderer-reload recovery: unsaved text via `sessionStorage`, plus `renderer_reset`, which closes the old page's idle sessions and lists running statements as still running, with Stop (D028).
- Verify so far: `/dev/e2e` 52 of 53 in the release app, including the new reload checks. The one miss is the history retention step, which correctly refused to wipe SQL because the owner now has 4 history entries of their own (covered by the Rust tests). Rust 85 unit tests and clippy clean; frontend 108/108; `contrast.py` passes. Screenshots of the real window look right.
- Pending: the keyboard-only run of the PRODUCT_SPEC tasks (checklist in WORK_PLAN B18) and a VoiceOver check, both needing a person.

### 2026-10-22 — Fix: unstyled app window (D027)
- The user reported the real window rendering as unstyled stacked HTML. Cause: Tauri's CSP nonces in `style-src` disable `'unsafe-inline'`, which blocked Angular's runtime component `<style>` elements. Fixed with `dangerousDisableAssetCspModification: ["style-src"]`. A new e2e CSP probe failed before the fix and passes after it (`/dev/e2e` 52/52 in both the release build and `tauri dev`).
- Every earlier "checked visually" note applied to the browser preview only. The Tauri window still needs a by-eye pass (B18).

### 2026-10-22 — B17
- Added structured JSON logs (daily rotation, 7 files, this crate only) with ids, transitions, durations, counters and error codes. Never SQL, secrets, hosts, users, paths or server messages (D026).
- The Messages panel is now a per-tab log (capped at 100, clearable). Errors have collapsible details, and Copy diagnostics opens a previewed, redacted report with opt-ins for host/user and the server message. Added Test connection to connect failures, next to Reconnect.
- Verify passed: `/dev/e2e` 51/51 in the release app, with a typed session password and a diagnostics check on a real 1146 error that quotes the SQL. Afterwards I grepped the real log (`~/Library/Logs/it.associazioneproxy.qaps/qaps.2026-10-22.log`, 74 lines): no password, user name, host, `SELECT`/`SLEEP`/`KILL`, table names or e2e markers. Rust: 85 unit tests plus `mysql_logs` 1/1 and `mysql_query` 10/10. Frontend 104/104.
- The new panel and dialog were checked through component specs only, not by eye in the app window.

### 2026-10-22 — B16
- Added query history, recorded by Rust when each statement ends (schema v3), with count and age bounds, an optional "keep SQL text" setting, delete and clear. The sidebar's History panel supports search, paging, and Open in new tab, which never runs anything (D025).
- Enabled `secure_delete` and a WAL checkpoint after wipes, so removed SQL is gone from the file, not just the table.
- Verify passed: Rust 83 unit tests, including 9 history tests and a raw-file scan that fails without `secure_delete`. `/dev/e2e` 50/50 in the release app: every outcome is recorded, retention off wipes existing SQL and records new entries without it, and the e2e entries are removed and the policy restored afterwards. A byte scan of the real app database and WAL found no e2e SQL. Frontend 100/100.
- The History panel and the Settings section were checked through component specs only, not by eye in the app window.

### 2026-10-22 — B15
- Added the result cap in Rust: 100k rows / 32 MiB by default, set in Settings. Past it, the rest is drained and dropped before IPC, with `truncated` and `discarding` messages and `ended.rowsDiscarded`. The grid shows a banner that stays until the next run (D024).
- Added copy (cell, row, selected rows; Ctrl/Cmd+C) as raw-value TSV, and loaded-row CSV export. Rust shows the save dialog and owns the file (partial file, rename on commit), so the WebView gets no new permission. Added `tauri-plugin-dialog`.
- An OK-only result set no longer clears the grid, a notice names the shown result set when there are several, and each run resets its grid. Found and fixed missing AG Grid `CellStyleModule`/`TooltipModule`: NULL/empty styling and type tooltips were silently off since B06.
- Verify passed: `/dev/e2e` 45/45 in the release app. A cap of 1,000 out of 2,500 rows → 1,000 kept, 1,500 drained, session usable. A CSV written through the real export commands is byte-exact for DECIMAL(65,30), BIGINT UNSIGNED max, BIGINT min, NULL vs empty string, DATETIME(6) and TIME(6). Rust: 74 unit tests plus `mysql_query` 10/10; frontend 94/94. The 50k-row grid scrolls with p99 18–19 ms and 0–1 jank frames.
- M2 exit: large results stay responsive and the retained rows are bounded by the cap. Every terminal state is distinct (B14), and cleanup after cancel and protocol errors is covered by the B13/B14 tests. RSS was not measured under the cap.

### 2026-10-22 — B14
- A discarded session now needs an explicit **Reconnect** (toolbar and Messages action). Run is refused until then. Reconnect keeps the editor, the outcome message and the received rows, and runs nothing. No Retry action exists anywhere (D023).
- **Protected profiles** confirm every run in a dialog showing the environment, profile, `user@host:port` and the exact SQL. `query_start` refuses an unconfirmed protected run (`confirmation_required`).
- Verify passed: `/dev/e2e` 42/42 in the release app (Stop confirmed in 6 ms, deadline confirmed in 7 ms, a connection killed mid-statement → `outcome_unknown` in 506 ms with the session refusing reuse, protected refusal and confirmed run). `tests/mysql_query.rs` 9/9, including the new lost-write/no-retry test, and the frontend 86/86, including shell specs for Reconnect/no-retry and the protected dialog.
- Not done: no screenshot of the Tauri window (the terminal still can't capture it). The UI states were checked through the shell specs, not by eye.

### 2026-10-22 — B13
- Added `query_start`/`query_cancel` with a per-session busy check, a Rust single-statement guard, the extended stream protocol (one terminal `ended` with outcome, counters and cancel summary), and the executor. The deadline and Stop share the KILL QUERY → confirm → drain path, and `Session::exclusive` lets the executor discard a broken session (D022).
- Frontend: the UX §3 reducer, `QueryRunsStore` (signals, live clock), a per-tab results grid, the Run↔Stop toggle, status bar, Messages and Query info.
- Verify passed: `/dev/e2e` 36/36 in the release app (worst lag 5 ms during a statement, Stop confirmed in 6 ms, deadline in 7 ms), and `tests/mysql_query.rs` 8/8. Real runs found stale affected-row counts on SELECT and a frozen row counter; both fixed.
- Pulled from B14 into B13: the Stop/deadline backend and session discarding. B14 keeps the UI verification, Reconnect, protected-profile confirmation and the no-retry assertions.

### 2026-10-22 — B12
- Added the `drafts` table (schema v2) with its commands, the `QueryTabsStore` (tab ↔ profile binding, one session per tab opened on first Run, dirty tracking, Ctrl/Cmd+S saves, drafts restored at startup), per-tab editor state, a Connection select in the toolbar, and the single-statement validator with actionable messages (D021).
- Verify passed: 11 validator tests; the shell test rejects a two-statement run without any IPC; `/dev/e2e` 27/27 in the real app. Chrome found an open completion popup coming back on tab switch; fixed.
- Run currently stops at "Statement accepted" after opening the session. B13 adds execution.

### 2026-10-22 — B11
- Added `Session`/`Sessions` (serialised, unusable on failure, validated ids), the per-profile metadata `Explorer` with bounded `information_schema` reads, and the explorer/session commands. Added the `ExplorerStore` and the ARIA `SchemaTree` with lazy loading, refresh, states and a password prompt. The header now shows the environment label and the status bar the server facts (D020).
- M1 is complete except the protected-run confirmation, which comes with B13. New seed `03_views.sql` (recreate the DB when updating).

### 2026-10-22 — B10
- Added the profile commands (keyring/session password handling with rollback, move and delete order), the connection test with an exact TLS policy and timeout, and the `describeError` wording. Added the profile dialog, the sidebar list and the confirm dialog (D019).
- Real runs found two classification gaps: rustls errors wrapped in `io::Error`, and DNS failures as `Uncategorized`. Both are fixed. The end-to-end page also found full `Profile` objects being sent as input; fixed with `toProfileInput`.
- Added seed user `qaps_e2e` (recreate the DB: `docker compose -f dev/docker-compose.yml down -v && … up -d --wait`). The e2e run is `QAPS_E2E=1 QAPS_E2E_HOST=127.0.0.1 QAPS_E2E_PORT=33306 QAPS_E2E_USER=qaps_e2e QAPS_E2E_PASSWORD=… src-tauri/target/release/qaps` (build with `--features ipc-bench`).

### 2026-10-22 — B09
- Added `persistence/`: SQLite (bundled) in the app-data dir, a migration runner on `user_version`, schema v1 (profiles without secrets, settings, history placeholder), the profile store with validation and the settings store. Added `errors/`: `AppError` with `validation`, `reason` and the `outcome_unknown` rules, mapped from mysql_async, cancel, keyring and SQLite errors (D018).
- Frontend: the `AppError` mirror, `SettingsIpc` and `PreferencesStore`. Theme and layout now persist in SQLite, with no theme flash at startup.
- Verify passed. The dev run created `~/Library/Application Support/it.associazioneproxy.qaps/qaps.sqlite3`; delete it to start fresh.

### 2026-10-22 — B08b (rename)
- The project is renamed from Cairn to QAPS (D015). The full identifier rename covers crate `qaps`/`qaps_lib`, bundle id `it.associazioneproxy.qaps`, `QAPS_*` env vars, the `qaps_test` DB with users `qaps`/`qaps_low` (recreate with `docker compose -f dev/docker-compose.yml down -v && … up -d --wait`), `qaps.*` storage keys and `qaps-*` CI artefacts.
- Brand doc saved as `docs/BRAND.md`. The tagline is "A simple SQL client." All three platforms stay.
- Palette changed to the brand colours (dark exact, light derived), and Inter plus JetBrains Mono are bundled with ligatures off. Contrast passes, and both themes were checked in Chrome.
- Switched to the owner's **Nur** theme as the colour scheme (D016): Laguna accent, Corallo for errors and Production, hues kept and lightness AA-adjusted.
- Logo: concept B "Broken jamb" chosen after three rounds of concepts. Assets come from `dev/design/build_logo.py`, plus the Tauri icon set, favicon and header mark (D017).
- Open: the name availability check.

### 2026-10-22 — B08
- Added design tokens with light/dark/system themes and a WCAG contrast check (`dev/design/contrast.py`), the `shared/ui` components (button, icon button, input, select, tab strip, env badge, icons, splitter, CDK dialog) and the workspace shell from UX_SPEC §2 with F6 region cycling. CodeMirror and AG Grid are themed from the tokens (D014).
- Checked visually in Chrome through `npm start` with the browser extension (light/dark, dialog, Tab order, F6). The Tauri window still can't be screenshotted from the terminal.
- The theme and layout preferences use `localStorage` until B09's preferences store exists.

### 2026-10-22 — CI and cross-platform runs
- Pushed B04–B07. CI run 39734905094 is green on all 9 jobs, with the first Linux CI run of the B04 tests and the keyring round trip on all three OSes, Windows included.
- Ran the manual `IPC bench` workflow. Fixed a silent Windows hang (`about:blank` URL during setup), inflated Linux RSS (threads counted as processes), and added a watchdog plus an `os` input. Windows reruns 39742776682/39742782389 are green, and CI run 39742770595 is green.
- B05 and B07 are done. B06 waits only on the real-key check. Numbers are in BENCHMARKS (D013).

### 2026-10-22 — B07
- Added `secrets/`: `SecretStore` over `keyring-core` with Keychain, Credential Manager and Secret Service stores, explicit session-only fallback, zeroized and redacted secrets (D011).
- macOS Keychain round trip passes. Linux was checked in a Debian container with `dev/linux/keyring-check.sh` (Colima shares only `$HOME`, so the script lives in the repo). Unavailable, unlocked and locked all behave as designed; a locked keyring triggers an unlock prompt.
- Added a CI `OS keyring tests` step. Wrote the M0 exit review (D012): no design blockers; Linux/Windows runs and real-key checks are still pending.
- The B06 real-key check from the previous session is still to do.

### 2026-10-21 — B06
- Added the CodeMirror 6 `SqlEditor`, the AG Grid `ResultsGrid` (frame-coupled flush plus a 250 ms fallback), `cellText`/`cellClasses`, and the `/dev/editor-grid` lab, which autoruns via `QAPS_GRID_BENCH`. `auto=0` opens the lab for manual use.
- Found and fixed a throughput cap of one batch per frame in `RowStreamConsumer`. Default credits went from 4 to 16 (D010).
- Found that a locked screen stops rAF and so stalled the stream (risking `net_write_timeout`). Fixed with the fallback flush; the lab now detects missing frames.
- Measured on macOS (BENCHMARKS: grid, editor, bundle). Manual real-key checks and Linux/Windows are pending.

### 2026-10-21 — B05
- B03 CI run 39630347350 passed all 9 jobs. The 3 MySQL integration tests ran on Linux.
- Per user feedback, commits stay local and are pushed only on request.
- Added `streaming/` (batcher, credit gate, registry, channel sink), the `stream_ack`/`stream_cancel` commands, an async `RowSink`, a `truncated` cell for text/JSON over 8 KiB, the Angular `RowStreamConsumer`, and the bench page at `/dev/ipc-bench`. The synthetic generator, memory sampler and autorun sit behind the `ipc-bench` cargo feature (D009).
- Measured on macOS (BENCHMARKS). The defaults stay at 100 rows / 64 KiB / 4 credits.
- To run the bench: `npx tauri build --features ipc-bench --no-bundle && QAPS_IPC_BENCH="rows=500000" src-tauri/target/release/qaps`.
- Left for the next session: get Linux/Windows numbers from the manual workflow, then start B06.

### 2026-10-21 — B04
- Added `db/cancellation.rs`: `request_cancel` over a short-lived control connection, `confirm` with a 5 s grace period, and typed `CancelError` (D008). Added the low-privilege user `qaps_low` in `dev/seed/02_users.sql`. After a seed change, recreate the DB with `docker compose -f dev/docker-compose.yml down -v && … up -d --wait`.
- Finding: a killed `SLEEP` or `BENCHMARK` ends *normally*, so the cancelled state must come from the cancel timeline (D008).
- Verify passed locally, with Stop → confirmed at 2–4 ms (BENCHMARKS).
- Left for the next session: start B05. It needs the Tauri app running in all three webviews; Linux and Windows measurements need access to those machines.

### 2026-10-21 — B03
- Installed Colima, Docker CLI and Compose with Homebrew (`colima start --cpu 2 --memory 4`). The compose plugin is symlinked into `~/.docker/cli-plugins`.
- Added `dev/docker-compose.yml` (MySQL 8.4 on `127.0.0.1:33306`, UTC) and the `dev/seed/01_codec_values.sql` fixture. Added `db/value_codec.rs` (`CellValue`, `ColumnInfo`) and the streaming core in `db/query_executor.rs` (`RowSink`, `stream_text_query`, `stream_result`). `db` is now `pub`, so the integration tests in `src-tauri/tests/` can reach it (D007).
- Verify passed locally. The integration tests need `QAPS_TEST_MYSQL_URL=mysql://qaps:qaps@127.0.0.1:33306/qaps_test`; without it they skip. CI starts the compose DB on the Linux Rust job.
- Left for the next session: start B04. The compose DB doubles as its target; B04 will need a second, low-privilege user for the permission test.

### 2026-10-21 — B02
- Added `.github/workflows/ci.yml`: frontend, Rust and bundle jobs on a 3-OS matrix (D006). Pushed `main` to `origin` for the first time.
- The first run failed `format:check` on Windows because files were checked out with CRLF. Added `.gitattributes` (`eol=lf`). Run 39625141217 then passed all 9 jobs and uploaded the three artefacts.
- Installed `gh` 2.102.1 (Homebrew) and logged in, so CI can now be checked from the terminal (`gh run list`, `gh run watch`).
- Follow-ups: Rust on Windows took about 11 minutes even on the second run, so check whether `rust-cache` is being hit there. `actions/upload-artifact@v4` gives a Node 20 deprecation warning, so bump it to v5.
- Left for the next session: start B03.

### 2026-10-21 — B01
- Installed Rust 1.99.1 with rustup (`~/.cargo/bin`). Generated Angular 22 and added Tauri 2.12. Layout, CSP, capabilities and the `app_version` IPC command are in place (D004, D005).
- Verify passed (details in WORK_PLAN B01). The dev window was checked by hand because the terminal has no macOS screen-recording permission, so screenshots aren't possible.
- Dev commands: `npm start` (browser only), `npx tauri dev`, `npm test`, `npm run lint`, `npm run typecheck`, `cargo clippy --all-targets -- -D warnings` (in `src-tauri/`).
- Left for the next session: B02 needs a GitHub remote before CI can actually run.

### 2026-10-21 — B00
- Moved the README and docs from `cairn-mvp/` to the repo root and updated the docs for the Linux + macOS + Windows scope.
- Created the work plan, progress, decisions, benchmarks and CLAUDE.md files.
- Left for the next session: start B01.
