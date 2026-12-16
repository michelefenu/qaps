# Decision log

Newest last. Format: date · ID · decision · reason · consequences. The baseline stack decisions are in [project brief](README.md#decisions-at-a-glance) and [TECHNICAL_ARCHITECTURE](TECHNICAL_ARCHITECTURE.md); this log records changes and spike outcomes.

## 2026-10-21 · D001 · Cross-platform MVP
- **Decision:** Target Linux, macOS and Windows in the MVP. Linux stays the primary dev/test target.
- **Reason:** Product owner's request.
- **Consequences:** CI uses a 3-OS matrix. The webview spikes cover WebKitGTK, WKWebView and WebView2. The keyring adapter covers Secret Service, Keychain and Credential Manager. Packaging produces deb/AppImage/rpm, dmg and msi/NSIS. Signing and notarisation need a decision in B20. Docs updated to match.

## 2026-10-21 · D002 · Repo layout
- **Decision:** The app lives at the repo root (`src/`, `src-tauri/`, `docs/`), and the original `cairn-mvp/` folder was removed.
- **Reason:** Product owner's request; the layout follows TECHNICAL_ARCHITECTURE §3.

## 2026-10-21 · D003 · Work organisation
- **Decision:** Work is split into session-sized batches (B00–B20) in [WORK_PLAN](WORK_PLAN.md), with status tracked in [PROGRESS](PROGRESS.md). Each finished batch gets one commit.

## 2026-10-21 · D004 · Toolchain versions (B01)
- **Decision:** These versions are pinned. Exact versions are fixed by `package-lock.json`, `src-tauri/Cargo.lock` and `src-tauri/rust-toolchain.toml`.
  - Node 24.16.0 (`engines` ≥ 24.16.0) and npm 11.13.0 (`packageManager`). We use npm, not pnpm.
  - Angular 22.2.3, with standalone components, zoneless (the default), SCSS, no SSR and the Vitest test runner. TypeScript 6.0.3 with `strict: true` set explicitly.
  - angular-eslint 22.6.0, ESLint 10.13, typescript-eslint 8.71 and Prettier 3.8.
  - Rust 1.99.1, pinned in `rust-toolchain.toml`. Edition 2024, and the MSRV field is 1.90.
  - Tauri 2.12.5 (crate), with `@tauri-apps/cli` and `@tauri-apps/api` pinned exactly at 2.12.4.
- **Reason:** These were the stable releases when the project started. The README asks for pinned toolchains.
- **Consequences:** Upgrades are deliberate and each one gets a new D-entry. CI (B02) reads the Rust version from `rust-toolchain.toml`.

## 2026-10-21 · D005 · App shell security baseline (B01)
- **Decision:**
  - The bundle identifier is `it.associazioneproxy.qaps`. It can be changed until the first public release.
  - The production CSP is `default-src 'self'`, with `connect-src` limited to `ipc:`/`http://ipc.localhost`, `object-src 'none'`, and no remote origins. `devCsp` adds only `ws://localhost:4200` for the dev server.
  - `style-src` allows `'unsafe-inline'` because Angular component styles and CodeMirror inject `<style>` elements. Revisit this in B06 or B08.
  - `freezePrototype` is turned on.
  - Capabilities are only `core:app:default` and `core:event:default`. App commands are exposed through `invoke_handler`.
  - The `tauri-plugin-log` dependency from the template was removed. Logging is designed in B17.
  - `unsafe_code = "forbid"` is set for the crate.
- **Consequences:** Any new plugin permission or CSP relaxation needs a D-entry.

## 2026-10-21 · D006 · CI layout (B02)
- **Decision:** One GitHub Actions workflow, `.github/workflows/ci.yml`, runs on pushes to `main`, on pull requests and by hand. It has three jobs, each on `ubuntu-22.04`, `macos-latest` and `windows-latest`:
  - `frontend`: `npm ci`, lint, typecheck, Prettier check, Vitest (jsdom, headless).
  - `rust`: `cargo fmt --check`, `clippy --all-targets --locked -D warnings`, `cargo test --locked`. It builds the frontend first because `tauri::generate_context!` needs `frontendDist` to exist.
  - `build`: runs after the other two and does an unsigned `tauri build --ci`. It uploads `qaps-linux` (deb, AppImage, rpm), `qaps-macos` (dmg) and `qaps-windows` (msi, NSIS) with 14-day retention.
- Node comes from `actions/setup-node` with the npm cache. Rust comes from `rustup toolchain install`, which reads `src-tauri/rust-toolchain.toml`. `Swatinem/rust-cache` caches `src-tauri/target`, with separate keys for check and bundle builds.
- The Linux job installs the Tauri 2 prerequisites: WebKitGTK 4.1, libsoup 3, GTK 3, ayatana-appindicator, librsvg, libxdo, OpenSSL.
- Workflow permissions are `contents: read`. A newer push to the same ref cancels the run in progress.
- **Reason:** It covers the B02 checklist with the fewest moving parts. Each OS fails on its own (`fail-fast: false`), so one platform's breakage doesn't hide another's.
- **Consequences:** Signing and notarisation stay out of CI until B20. `macos-latest` is arm64, so the CI dmg is aarch64 only.
- **Amendment (first CI run):** Windows checked files out with CRLF and `format:check` failed. `.gitattributes` now sets `* text=auto eol=lf`, and icons are marked binary.

## 2026-10-21 · D007 · Driver and value codec (B03)
- **Decision:**
  - `mysql_async` 0.37.1 is built with `default-features = false` and `default-rustls-ring`, which gives rustls with the *ring* provider, TLS 1.2+, webpki roots and pure-Rust zlib. `aws-lc-rs` was avoided because it needs CMake and NASM on Windows. Whether to use the OS trust store or a custom CA is decided in B10.
  - Values decode into the tagged `CellValue` enum (`db/value_codec.rs`), serialised as `{"t": tag, "v": payload}`. The variants are `null`, `int` (within ±2^53−1), `bigIntStr`, `decimal`, `float`, `text`, `date`, `dateTime{raw,precision}`, `time{raw,precision}`, `bit` (a string of n binary digits), `json` (the server's text) and `binary{len,preview}`. A binary preview is hex of the first 32 bytes. YEAR becomes `int`; ENUM and SET become `text`; GEOMETRY and VECTOR become `binary`. Bytes that aren't valid UTF-8 in a text column become `binary`, so nothing is lost.
  - Column metadata (`ColumnInfo`) has the name, table, schema, `dbType`, kind, unsigned, nullable, decimals (scale or fsp) and length.
  - Streaming (`db/query_executor.rs`) uses `QueryResult::stream::<Row>()` with `TryStreamExt::try_next` and hands each decoded row to a `RowSink`. It handles multiple result sets and statements that return no rows. Nothing collects a result set.
- **Driver notes and limitations:**
  - `QueryResult::next()` is `#[doc(hidden)]`; the supported streaming path is `stream()`, and it needs the protocol type to be `Unpin`.
  - In the text protocol every value arrives as server text, so the codec keeps it unchanged. In the binary protocol (prepared statements) temporal and float values arrive typed and the codec re-renders them. Temporal values match the server's text exactly, with fsp taken from the column. Floats use Rust's shortest round-trip form, so text can differ from the server's formatting at extreme magnitudes (for example, the server prints `1e15` and we print `1000000000000000`). The parsed value is always identical.
  - `mysql_async` enables `CLIENT_MULTI_STATEMENTS` by default, so `query_iter` accepts several statements. That's what an SQL editor needs, but B13/B14 must account for it, for example when reporting partial success.
- **Open for later batches:** `RowSink` is synchronous; B05 makes it async to support credits and backpressure. Long TEXT values are currently sent in full, so bounding large cells within the ~64 KiB batch budget is B05. Binary cells carry only a preview, so getting the full value for copy and export is B15.
- **Reason:** It is exact by construction, because the server's own text is the source of truth, and the frontend never needs a lossy JS `number` or `Date`.

## 2026-10-21 · D008 · Cancellation model (B04)
- **Decision:**
  - `db/cancellation.rs` handles each Stop with a new short-lived control connection. It sends `KILL QUERY <id>`, then disconnects. It never retries. The control connection selects no default schema, so the profile's database and its permissions can't block a cancel.
  - Cancellation is modelled as two separate facts. `request_cancel` returns a `CancelRequest` once the server has *accepted* the KILL. `confirm(request, running, grace)` reports `Confirmed{output, latency}` only when the target session's own statement ends within the grace period (default 5 s). Otherwise it reports `Unconfirmed{waited}`, the caller must discard that session, and the running future is dropped.
  - KILL failures are typed rather than swallowed: `Permission` (1095), `TargetGone` (1094), `Server`, `Connection`, or `Timeout` (default control timeout 10 s). B09 maps these onto the app error contract.
- **Findings:**
  - A killed statement doesn't always fail. A killed `SLEEP()` returns `1`, and a killed `BENCHMARK()` returns `0`, which is the same as a completed one. Large scans and joins fail with `ER_QUERY_INTERRUPTED` (1317), which `is_interrupted` detects. So the UI's "cancelled" state must come from the cancel timeline (requested, then confirmed), not from the shape of the statement's result. A statement that ends normally after a confirmed cancel is still reported as stopped by the user.
  - After an interrupted statement the session stays usable (`SELECT 1` succeeds), so B14 keeps confirmed sessions and only resets unconfirmed ones.
  - A user can kill their own threads without extra privileges. Killing another user's thread needs `CONNECTION_ADMIN`, so using the session's own credentials for the control connection is the normal case.
  - Locally on loopback, Stop → confirmed took about 2–4 ms (BENCHMARKS).
- **Risk for B13/B14:** `KILL QUERY` targets a *connection*, not a statement. If the statement finishes and the session starts another one before the KILL arrives, the new statement could be killed. B13 must serialise each session (no new statement while a cancel is in flight) and treat a cancel arriving after `succeeded` as a no-op in the UI.

## 2026-10-21 · D009 · IPC row batching and backpressure (B05)
- **Decision:**
  - New module `src-tauri/src/streaming/` (an addition to the TECHNICAL_ARCHITECTURE §3 layout). It holds `Batcher`, `CreditGate`, `StreamRegistry` (Tauri state) and `ChannelSink`, which implements `RowSink`. Commands live in `commands/stream.rs`: `stream_ack(streamId, seq)` and `stream_cancel(streamId)`. The frontend client is `core/ipc/row-stream.ts` (`RowStreamConsumer`, `RowStreamIpc`) and its types are in `core/ipc/cell-value.ts`.
  - The channel protocol is, in order: `started{streamId}`, then for each result set `columns`, `batch{seq, rows}`*, `resultEnd`, and finally `finished{rows,batches,bytes,elapsedMs}` or `failed`. Rows are serialised once per row (`RawValue`), so the batch byte size is exact.
  - **Defaults:** batches hold at most **100 rows** and close once they reach **64 KiB**. A row is never added to a non-empty batch if it would push the batch past 64 KiB, so only a single oversized row can exceed it. Each stream gets **4 credits**, i.e. at most 4 unacked batches in flight. Text and JSON cells over **8 KiB** become `truncated{bytes, preview}` in the IPC layer; the codec itself stays lossless.
  - Acks for unknown or repeated `seq` values are ignored, so the WebView can't inflate its credits. `stream_cancel` closes the gate, which ends a producer waiting for credits. WebView values are clamped (`StreamLimits::sanitized`).
  - `RowSink` is now async (native async fn in traits). `stream_result` returns `StreamError::{Mysql, SinkClosed}`, and on `SinkClosed` the caller must cancel the statement (B13/B14).
  - The bench tooling sits behind the `ipc-bench` cargo feature: the synthetic generator, `ipc_bench_*` commands, a `sysinfo` RSS sampler, `QAPS_IPC_BENCH` autorun and `QAPS_IPC_BENCH_OUT`. Release bundles don't enable it. The Angular page lives at the lazy route `/dev/ipc-bench`. CI clippy and tests now use `--all-features`. `.github/workflows/ipc-bench.yml` is manual (`workflow_dispatch`) and covers all three OSes.
- **Reason (macOS, BENCHMARKS):**
  - The defaults reach ~316k rows/s (141 MiB/s), so 50k rows arrive in ~0.18 s. IPC won't be the bottleneck next to grid rendering (B06).
  - More credits than 2 add nothing on loopback, and 1 credit costs 35%. 4 leaves headroom for a renderer with uneven frame times, and WebView memory grows slightly with each extra credit.
  - Bigger batches are faster (250 rows / 256 KiB gives 511k rows/s), but the WebView peaks higher and each batch is a larger per-frame chunk. The spec's 100 rows / 64 KiB stay until the B06 grid measurement shows the per-frame cost. That's an open tuning point.
  - Memory is bounded. Backend RSS is flat (~102 MiB) from 50k to 2M rows, and the WebView's Q2 and Q4 averages stay close. With a slow consumer, throughput drops to 1 batch per ack and memory stays flat.
- **Open:**
  - Linux (WebKitGTK) and Windows (WebView2) numbers still have to come from the manual workflow.
  - A time-based flush, so a slow DB query that trickles rows doesn't sit in a part-filled batch, belongs with the real executor (B13).
  - A stream whose WebView stops acking (reload, crash) waits forever; B13/B14 tie the stream to the tab lifecycle and cancel it.

## 2026-10-21 · D010 · Editor, grid and shortcuts (B06)
- **Decision:**
  - The editor is CodeMirror 6, composed by hand rather than with the `codemirror` meta package. It uses `@codemirror/view` 6.43.15, `state` 6.7.6, `commands` 6.11.1, `language` 6.13.1, `autocomplete` 6.20.4 and `lang-sql` 6.10.0 (MySQL dialect, upper-case keywords). Extensions: line numbers, history, bracket matching, close brackets, indent on input, default highlighting, keyword autocompletion and active line. Component: `features/query-workspace/sql-editor`.
  - The grid is AG Grid Community 36.2.0 with `ag-grid-angular` 36.2.0 and only the `ClientSideRowModel`, `ClientSideRowModelApi` and `ScrollApi` modules, using the Quartz theme (compact). Component: `features/results-grid`. It has no sorting or filtering yet. Row data is the `CellValue[]` itself. `cellText`/`cellClasses` handle display only: NULL is italic grey, an empty string is hatched, numbers are right-aligned, and binary/truncated values are marked partial.
  - All versions are pinned exactly (`--save-exact`). The editor and grid load only in lazy chunks, so the initial bundle doesn't change.
- **Backpressure follows rendering:**
  - The grid buffers incoming batches and applies them with one `applyTransaction` per animation frame. Each batch's ack follows its flush.
  - `RowStreamConsumer` no longer waits for one batch's handler before handing over the next. Before this change, throughput was capped at one batch per frame (50k rows took 8.4 s with any credit count). Handlers still start in order, `finished` waits until every handler and ack is done, and the credit gate still bounds what is in flight.
  - **The default is now 16 credits** (D009 said 4). With frame-coupled acks the credit count sets the rows per frame: 16 credits load 50k rows in 0.56 s and keep at most 1 MiB in flight, with no effect on scroll smoothness. 32 credits halve the load time again; keep that in mind for B15 tuning.
  - **The grid flushes even without animation frames.** The fallback flushes after 250 ms. WKWebView stops `requestAnimationFrame` while the screen is locked (and webviews throttle it for hidden windows). Without the fallback the stream stalls and the MySQL connection goes unread, and the server then aborts the query once `net_write_timeout` (60 s by default) passes. With the fallback the stream keeps going (50k rows in 9 s while locked). B13/B15 must still make sure a paused consumer never stops reading from the socket for long.
- **Shortcuts (UX_SPEC §6; `Mod` = Cmd on macOS, Ctrl elsewhere):**
  - `Mod-Enter` runs the selection, or the whole document if nothing is selected. It's bound at `Prec.highest` because it overrides CodeMirror's default `Mod-Enter` (insertBlankLine). This is a deliberate override.
  - `Mod-s` saves, with `preventDefault`.
  - `Escape` is observed only: CodeMirror still closes completion and simplifies the selection, and Esc never stops a query.
  - `Mod-l` focuses the editor from anywhere. It doesn't conflict, because CodeMirror binds select-line to `Alt-l` (`Ctrl-l` on macOS), not `Mod-l`.
  - Synthetic key events confirm the keymap wiring on macOS. **Whether the OS or webview intercepts these keys has to be checked by hand on each OS** with `/dev/editor-grid` (`QAPS_GRID_BENCH="auto=0"`): any key that never appears in the page's log is intercepted. Tauri's default macOS menu uses Cmd+Q/W/H/M/C/V/X/A/Z, so none of these collide.
- **Findings:**
  - With a fast async consumer the WebView's RSS settles higher, around 786 MiB at 450k rows/s with 1 ms async work per batch. It is stable from 2M to 6M rows, so it is garbage-collector headroom under a very high allocation rate, not a leak. Without async work it stays around 300 MiB. B15's memory budget should be set with this in mind.
  - `npm audit` flags `vite` 8.3.0–8.3.2 (dev server, through `@angular/build`). It doesn't ship; tracked in PROGRESS.

## 2026-10-22 · D011 · Credential storage (B07)
- **Decision:**
  - `secrets/` uses `keyring-core` 1.0.1 directly, without the all-in-one `keyring` crate, which its maintainers advise apps not to link. It is paired with one native store per OS: `apple-native-keyring-store` 1.0.2 (`keychain`), `windows-native-keyring-store` 1.1.0, and `zbus-secret-service-keyring-store` 1.0.1 (`crypto-rust`, a pure-Rust D-Bus client, so there is no `libdbus` build dependency).
  - The adapter owns its store (`store.build(service, account)`) and doesn't set keyring-core's process-global default. Entries go under service `it.associazioneproxy.qaps`; account keys (e.g. `profile/<id>`) are validated.
  - `SecretStore` API: `save(account, Secret, Persistence::{Keyring | Session})`, `load`, `delete` and `keyring_status`.
  - **No silent fallback.** If the store is missing, locked or refuses access, the caller gets `SecretError::KeyringUnavailable{reason}` and nothing is stored anywhere. Session-only storage happens only when the caller explicitly asks for `Persistence::Session`. It lives in process memory and is zeroed on drop (`zeroize`). A later successful keyring save replaces the session copy.
  - `load` checks the session copy first, then the OS store; `Ok(None)` means nothing is saved. `delete` treats an unreachable store as an error, because an entry might still exist there. This matches UX_SPEC: never claim a secret was removed when it wasn't.
  - Secrets never appear in `Debug` output or errors. `BadEncoding`/`BadDataFormat` carry raw secret bytes, so they are mapped to fixed text.
- **Findings:**
  - macOS: a Keychain round trip from the unsigned test binary works with no prompt, and the entry is gone afterwards.
  - Linux (Debian bookworm arm64 container, `dev/linux/keyring-check.sh`):
    - With no D-Bus session the store reports `KeyringUnavailable` ("Failed to connect to … bus").
    - With gnome-keyring unlocked, the Secret Service round trip passes.
    - With gnome-keyring **locked**, the store starts an **interactive unlock prompt** (`gcr-prompter`). It was dismissed for lack of a display and reported as `KeyringUnavailable` ("prompt dismissed").
  - Consequence for B10: every secret call can block on a user prompt, so it must run in `spawn_blocking`, never on the UI or main thread. A dismissed prompt should lead to the session-only offer.
  - Windows (Credential Manager) hasn't run yet. The CI step `OS keyring tests` covers it on macOS and Windows with `QAPS_TEST_KEYRING=1`, and on Linux with the no-session plus gnome-keyring scenarios.
  - Not automated, so check by hand: a locked macOS login keychain, and a locked Windows profile.
- **Not yet wired into Tauri state or commands.** That happens in B10 together with profiles.

## 2026-10-22 · D012 · M0 exit review (B07)
- **Summary:** every M0 risk area has a working implementation with tests, and none has a design blocker. M0 is **not yet formally exited**: the evidence below is complete on macOS, but Linux and Windows still need runs, which need a push plus the manual workflow (pushes happen only on request).

| M0 item (ROADMAP) | Evidence | Linux | Windows | Status |
|---|---|---|---|---|
| Tauri 2 + Angular shell, packaged on 3 OSes | CI run 39625141217: unsigned bundles for deb/AppImage/rpm, dmg, msi/NSIS (B02) | ✓ CI | ✓ CI | **Done**. Installing the bundles is B20 |
| `mysql_async` metadata and mixed-type streaming | B03: exact round trip of 20 columns × 3 rows, text and binary protocols (D007) | ✓ CI (run 39630347350) | n/a (no Docker on runner) | **Done** |
| Cancel `SELECT SLEEP(30)` with KILL QUERY | B04: confirmed in 2–4 ms; also interruption, permission and unknown-target cases (D008) | not yet on CI (unpushed) | n/a | **Done on macOS**. Linux CI pending |
| Batch IPC throughput on a large result | B05/B06: ~400k rows/s with bounded memory (D009, D010) | pending manual workflow | pending | **macOS done** |
| CodeMirror 6 in each webview | B06: highlighting, completion and typing measured; synthetic shortcuts pass (D010) | pending | pending | **macOS automated done**. Real-key checks pending on all OSes |
| Keyring and session-only fallback | B07: unit tests; macOS Keychain round trip; Linux unavailable/unlocked/locked (D011) | ✓ container | pending CI | **macOS/Linux done** |

- **Unresolved, none blocking the design:**
  1. Linux/Windows numbers for IPC throughput and grid/editor frame timings (manual `IPC bench` workflow, both pages). The workflow has never run: xvfb on Linux and a headless GUI binary on Windows are unproven.
  2. A real-key check of Ctrl/Cmd+Enter, +S, +L and Esc on each OS (`QAPS_GRID_BENCH="auto=0"`).
  3. Windows Credential Manager round trip, plus the B04 tests on Linux CI. Both are covered by CI once pushed.
  4. The `vite` advisory in dev tooling (`@angular/build` 22.2.x). It doesn't ship, but needs an upgrade decision.
- **Carried into M1/M2 design:** blocking secret calls run off the UI thread (D011); credit-based streaming with 16 credits, a flush that doesn't depend on rAF, and the `net_write_timeout` risk (D009/D010); cancel state comes from the timeline, not the result shape, and sessions must be serialised (D008); the multi-statement default (D007).
- **Exit rule:** M0 counts as exited once items 1–3 have run and either pass or produce recorded decisions. Item 4 is tracked separately.

## 2026-10-22 · D013 · Cross-platform M0 runs (update to D012)
- **CI run 39734905094** (B04–B07): all 9 jobs green. On Linux the B04 cancellation tests and the B03 codec tests ran against the compose MySQL. `OS keyring tests` passed on all three OSes, which gives the **first Windows Credential Manager round trip**. The macOS runner's Keychain round trip passed. On Linux the no-session case was reported unavailable; unlike the container, the runner has a user bus with no Secret Service ("result not returned from SS API"). The gnome-keyring round trip passed.
- **Manual `IPC bench` workflow** (runs 39735249318/39735253537, then Windows reruns 39742776682/39742782389): the 500k-row stream and the 50k-row grid complete on Linux, macOS and Windows with bounded memory. Numbers are in BENCHMARKS.
- **Fixes this needed:**
  - On Windows the WebView2 URL is still `about:blank` during `setup`, so navigating from there built an invalid `about:` URL and the app hung. Autorun now redirects with a relative `location.replace` after the start page's `Finished` load event.
  - `sysinfo` lists Linux threads as processes, which inflated WebKitGTK RSS to ~11 GB. Threads are now filtered out.
  - The bench now has a watchdog (`QAPS_BENCH_TIMEOUT_SECS`, default 180) that writes a stage log and exits 2.
  - The workflow has an `os` input so a single OS can be rerun.
- **Findings for later batches:**
  - On the Windows runner IPC throughput is only ~17k rows/s, against ~41k on the Linux runner and ~170k on the macOS runner. Batches are ~47 KiB, above Tauri's 8 KiB direct-eval qaps, so they travel over the fetch-based channel. B13/B15 should profile WebView2 with real hardware and try larger batches or raw payloads. First rows on Windows still arrive in 69–99 ms.
  - Windows `requestAnimationFrame` on the runner has a 15.6 ms period, so occasional 31 ms frames are timer granularity as much as jank. Typing showed no jank at all.
- **M0 status:** D012 items 1 and 3 are done. **Item 2, the real-key shortcut check on each OS, is the only verification still open**, plus the separately tracked `vite` advisory.

## 2026-10-22 · D014 · Design system and workspace layout (B08)
- **Decision:**
  - **Tokens** live as CSS custom properties in `src/styles/_tokens.scss`. They cover the 4 px spacing scale (8 px rhythm), the UI and mono font stacks, sizes, radii, graphite/slate surfaces (`--surface-0..3`), the copper/amber accent, the environment colours, syntax colours and cell colours. Components use only these variables.
  - **Themes:** light and dark blocks. `data-theme="light|dark"` on `<html>` forces a theme; with no attribute (System) `prefers-color-scheme` decides, so following the OS needs no JS. `ThemeService` stores the choice in `localStorage` for now; it moves to the B09 preferences store. AG Grid (Quartz params) and CodeMirror (`EditorView.theme` plus a `HighlightStyle` defined on tokens) read the same variables, so one theme definition covers everything.
  - **Contrast:** `dev/design/contrast.py` parses the token file and checks every pair the UI uses against WCAG AA (4.5:1 for text, 3:1 for the focus ring), in both themes. Everything currently passes, with the lowest at 4.78 (comments and NULL on white). Rerun it after changing tokens.
  - **Motion** is a single `--motion-fast` (120 ms). `prefers-reduced-motion: reduce` cuts all transitions and animations.
  - **Base components** (`shared/ui/`):
    - `appButton` (primary, secondary, ghost, danger; sm/md) and `appIconButton`, whose required `label` becomes the aria-label and tooltip.
    - `appInput` and `appSelect` (native `<select>`, so it is accessible on every webview).
    - `TabStrip`: WAI-ARIA tabs with one tab stop, arrows/Home/End and Delete to close. Close buttons aren't separate tab stops.
    - `EnvBadge`: text plus icon plus colour, with production always filled. `Icon`: an inline SVG set drawn for QAPS.
    - `Splitter`: a WAI-ARIA window splitter that works with the pointer and the keyboard.
    - `AppDialog`/`DialogFrame` on the CDK dialog, which handles the focus trap and focus restore. The accessible name is passed explicitly.
  - Added `@angular/cdk` 22.2.3 and `@lezer/highlight` 1.2.5, both exact. The latter was already a transitive dependency and is now imported directly.
  - **Shell** (`features/workspace`): header (sidebar toggle with `aria-expanded`, brand, connection context, settings), a resizable and collapsible sidebar (200–480 px), the query tab strip, toolbar, editor/results split (15–85 %), results tabs (Results, Messages, Query info) and the status bar. All regions are labelled landmarks. **F6/Shift+F6** cycle the regions and **Ctrl/Cmd+L** focuses the editor. Layout prefs persist like the theme. There's no fake data: connections and results show empty states until B10–B15. Outside Tauri, the status bar reads "Browser preview — no backend".
  - **Routes:** the workspace is lazy, so the initial bundle is 247 kB and CodeMirror is a 393 kB lazy chunk. `/dev/ui` is a component gallery for checking both themes.
- **Verification (Chrome via `npm start`, Chromium engine):** the layout matches UX_SPEC §2 in light and dark. The Settings dialog switches themes live. Syntax colours are readable in dark. Tab order is header → sidebar → splitter → query tab → new tab → editor → splitter → result tabs, then wraps, and every stop shows the focus ring. F6 visits all five regions. Checking in the native webviews (WKWebView/WebKitGTK/WebView2) is left to the real-key session in D013.

## 2026-10-22 · D015 · Rename to QAPS and brand application (B08b)
- **Decision:** the product is **QAPS** (formerly *Cairn*; name still provisional until availability is checked). The brand direction is recorded in [BRAND](BRAND.md).
- **Scope of the rename:** everything, since nothing has shipped.
  - Product name and window title: "QAPS".
  - Cargo package `qaps`, lib `qaps_lib`, so the binary is `qaps`.
  - npm/Angular project `qaps`, build output `dist/qaps/browser`.
  - Bundle identifier and keyring service `it.associazioneproxy.qaps`.
  - Env vars `QAPS_TEST_MYSQL_URL`, `QAPS_TEST_KEYRING`, `QAPS_TEST_NO_KEYRING`, `QAPS_IPC_BENCH`, `QAPS_GRID_BENCH`, `QAPS_IPC_BENCH_OUT`, `QAPS_BENCH_TIMEOUT_SECS`.
  - Dev DB `qaps_test` with users `qaps`/`qaps_low`, storage keys `qaps.theme`/`qaps.layout`, CI artefacts `qaps-{linux,macos,windows}`.
  - Earlier docs and log entries were updated to the new name. "cairn" survives only in the historical `cairn-mvp/` folder references and the B01 output quote.
- **Positioning:** D001 stands, so Linux, macOS and Windows stay in the MVP. The public description therefore doesn't name a platform: **"A simple SQL client."** The first databases are MySQL and MariaDB.
- **Visual identity in the design system** (amends D014):
  - The dark theme uses the brand palette exactly: `#111416` background, `#191E21` surfaces, `#252C30` elevated, `#E8EAE7` text, `#A0A8AA` muted, `#D9A15B` amber accent.
  - The light theme is derived: cool concrete surfaces, with the amber darkened to `#8C5A1C` so it carries white text.
  - Oxidised green (`#7E9D92`) is used only for the Local environment.
  - Syntax colours are cool (steel blue keywords, sage strings) so amber stays a signal for focus, selection and primary actions.
  - `dev/design/contrast.py` passes every pair in both themes.
  - **Inter** (UI) and **JetBrains Mono** (SQL/code) are bundled through `@fontsource-variable/*` 5.3.0 (OFL, ~316 kB of woff2 across all subsets; the webview loads only the subsets it needs). This satisfies CSP `font-src 'self'`.
  - **Ligatures are disabled** for monospace text, so `>=` stays two characters, as typed.
- **Not done yet:** the logo and app icon (BRAND §5: an opening in a rectangular frame with a shifted or broken vertical line) still use the default Tauri icons. The name availability check (GitHub, domains, trademarks) and the GitHub repository rename are the owner's actions.

## 2026-10-22 · D016 · Colour scheme: Nur theme (amends D014/D015)
- **Decision:** the app's colour scheme is **Nur**, the owner's MIT-licensed theme ([nur-theme.fenu.dev](https://nur-theme.fenu.dev/), `github.com/michelefenu/nuraghe`), in both Dark and Light. It replaces the BRAND §4 graphite/amber palette. Brand personality, typography (Inter, JetBrains Mono) and logo direction stay as they were.
- **Mapping** (from Nur's VS Code theme):
  - Surfaces are the editor background (Ossidiana `#23272b` / Orbace Chiaro `#f8f5ed`) and Nur's chrome (`#1d2024` / `#f0e7d4`) for the header, sidebar, status bar, toolbars and tab strip.
  - Borders, selection and pressed states use Laguna with Nur's alpha (20 %, 27 %), flattened to solid colours.
  - Text is Orbace / Basalto.
  - **Accent: Laguna** (`#8ebdb6` / AA-adjusted `#527e77`) for focus, selection and primary actions.
  - **Corallo** is kept for `--danger` and the Production environment, so the accent never reads as an error.
  - The other environments are Local (Macchia), Development (Turchese) and Staging (Lavanda / Cardo Mariano).
  - Syntax roles follow Nur: keywords Turchese, strings Macchia, numbers Lavanda, comments Ulivo, operators Arenaria, functions Corallo, types Laguna, `NULL`/booleans Terracotta. New tokens: `--syntax-function`, `--syntax-type`, `--syntax-constant`.
- **Accessibility:** Nur's hues and saturation are kept, but lightness is shifted only as far as needed for WCAG AA (4.5:1 text on the surfaces it sits on, 3:1 for the focus ring).
  - Dark changes only Ulivo comments (`#6e7f5c` → `#80946b`) and Lavanda numbers (`#9d80b7` → `#9e82b8`).
  - Light deepens most syntax colours by a few shades (for example Turchese keywords `#4a7fb5` → `#4374a5`), deepens the accent so it carries white text, and moves muted text to an AA Arenaria tone.
  - Syntax colours are fitted against the editor background, not the selection highlight. `dev/design/contrast.py` checks all pairs, including the new syntax tokens.
- **Consequence:** the published Nur editor themes and QAPS differ slightly in Light. If the owner wants them identical, the AA adjustments could move upstream into Nur.

## 2026-10-22 · D017 · Logo: "broken jamb" symbol (B08b)
- **Decision:** the symbol is concept **B, Broken jamb**, chosen by the owner after three rounds (`design/logo/concepts/preview.html`). It is a doorway frame (lintel and left jamb) whose right jamb breaks at mid-height and steps outward, with an open bottom. It's the qaps as a line that is interrupted and displaced. BRAND §5 is the brief.
- **Construction:** an 8×8 cell grid in a 48-unit viewBox (cell = 6 units), so every edge is on whole pixels at 16, 24, 32 and 48 px (and 192 px in the 1024 icon). The shape is drawn as one path per piece (frame plus displaced segment), because adjacent rectangles showed antialiasing seams. It is monochrome (`currentColor`): Laguna on Ossidiana, or Laguna Scura on Orbace Chiaro.
- **What the rounds showed:** C (a solid block with a slot) read as a police light. The light-spill and plan-door ideas read as a lamp and a waveform. Closing B's bottom with a sill turned it into a letter or a box. **The open bottom is essential** to the shape.
- **Assets** come from `dev/design/build_logo.py`, the single source:
  - `design/logo/final/` holds the Q mark, app icon master and light/dark wordmarks.
  - Also `public/favicon.svg`, plus `favicon.ico` copied from the icon set.
  - `src-tauri/icons/*` comes from `npx tauri icon design/logo/final/app-icon.svg`. The mobile outputs are deleted, because this is a desktop-only app.
  - In the UI, `shared/ui/brand-mark.ts` puts the symbol in the workspace header, in the accent colour.
  - The script needs `fonttools`, `brotli` and `uharfbuzz` in a throwaway venv (see its docstring). These are design-time only and aren't project dependencies.

## 2026-10-22 · D018 · App-state DB and error contract (B09)
- **Persistence (`persistence/`):**
  - `rusqlite` 0.40.2 with `bundled`, so every OS uses the same SQLite with JSON1.
  - The file is `<app-data>/qaps.sqlite3` (on macOS, `~/Library/Application Support/it.associazioneproxy.qaps/`), in WAL mode, with `foreign_keys` on and a 5 s busy timeout.
  - Migrations are ordered SQL files tracked in `PRAGMA user_version`, one transaction each. A database written by a newer schema is **refused** (`storage`/`newer_schema`), never downgraded or guessed at.
  - `AppDb` (Tauri state) holds the opened DB or the opening error, so the app still starts and storage commands report the error.
  - All access goes through `Db::run` on the blocking pool, never on the UI or main thread.
- **Schema v1:**
  - `profiles` holds id (UUID v4), unique case-insensitive name, environment, host, port, username, default schema, `tls_mode` (`verify_identity` default, `verify_ca`, `required`, `disabled`), the protected flag, `password_storage` (`keyring`/`session`/`none`: where the secret is expected, **never the secret**), connect timeout (10 s default) and query timeout (60 s default, NULL = none), sort order and timestamps.
  - `settings` is key → JSON value (validated keys, ≤ 16 KiB).
  - `query_history` is a placeholder for B16. SQL text is nullable for retention-off.
  - A test checks that no column looks like a secret. `ProfileInput` uses `deny_unknown_fields`, so a WebView that sends `password` is rejected, not silently ignored.
- **Profile store:** list/get/create/update/delete with validation (`AppError` `validation`, `reason` = the field). Duplicate names are a validation error. Deleting returns whether the row existed; the keyring entry is removed only after that succeeds (B10). The IPC commands arrive with B10.
- **Error contract (`errors/`):** `AppError` follows TECHNICAL_ARCHITECTURE §7, plus:
  - a `validation` category, for input rejected before anything was attempted;
  - an optional machine-readable `reason` (`refused`, `timed_out`, `unreachable`, `dns_or_io`, `reset`, `closed`, `handshake`, `server_requires_tls`, `lock_wait`, `deadlock`, `keyring_unavailable`, a field name, …), so the UI can word distinct messages without parsing driver text;
  - `ErrorContext { phase, statement_sent }`. A connection lost **after** a statement was sent maps to `outcome_unknown` with retry `unsafe`, never to a plain connection error.
- **Classification and retry:** errors are classified only from typed data (variants, MySQL codes, `io::ErrorKind`), with a table-driven test. Retry is `safe` for connect/authenticate errors and for server errors that reject a statement before execution (syntax, unknown column/table/database, privileges), and `unknown` otherwise. Retry is never automatic.
- **Summary and suggestion:** `summary` is a neutral per-category fallback, never driver text. `suggestion` appears only for authentication and outcome-unknown (UX_SPEC §4 wording) and a couple of specific codes (1049, 1213).
- **Mappings:** `CancelError`, `SecretError` and `rusqlite::Error` all map into `AppError`. The payload is boxed (`AppError(Box<AppErrorData>)` with `Deref`) to keep `Result`s small; the serialised shape is unchanged.
- **Frontend:**
  - `core/errors/app-error.ts` mirrors the contract, with `isAppError`, `toAppError` (non-contract rejections become `internal`, and their text never becomes the summary) and `canOfferRetry`.
  - `core/ipc/settings.ipc.ts` is the typed client.
  - `core/preferences/PreferencesStore` keeps the SQLite settings as the source of truth plus a `localStorage` cache for the first paint and the browser preview. App startup waits for `load()` (capped at 500 ms), so the theme doesn't flash. Theme and layout now persist as `ui.theme` and `ui.layout` (closes the D014 note).

## 2026-10-22 · D019 · Connection profiles and connection test (B10)
- **Commands** (`commands/profiles.rs`): `profiles_list`, `profile_create`, `profile_update`, `profile_delete` and `profile_test`. The logic is plain functions over `Db` + `SecretStore`, unit-tested with an in-memory DB and a fake keyring. Commands run them in `spawn_blocking`, because keyring calls can block on an unlock prompt (D011). A single `Arc<SecretStore>` is managed state, so session-only passwords live as long as the process.
- **Passwords:**
  - They arrive only as command arguments, are wrapped in `Secret` at once, and are stored under `profile/<id>`. They are never returned, persisted to SQLite or put in errors.
  - **Create:** the row is inserted, then the password stored. If the keyring fails, the row is deleted again, so nothing is half-saved and the UI offers "Keep for this session only".
  - **Update:** `password: null` keeps the secret. Changing storage moves it (keyring ↔ session) or forgets it (`none`).
  - **Delete:** the row first, then the secret (UX_SPEC §7). A secret that can't be removed is reported in `DeleteOutcome.secretError`, not swallowed.
  - The frontend strips arguments to `ProfileInput` before sending (`toProfileInput`), because the backend rejects unknown fields. The end-to-end run caught a full `Profile` being sent.
- **Connection test** (`db/connection_manager.rs`):
  - TCP is always used (`prefer_socket(false)`), so `localhost` never silently turns into a Unix socket.
  - TLS follows the profile exactly: `verify_identity` uses the default `SslOpts`, `verify_ca` skips the domain check, `required` accepts invalid certificates (still encrypted), `disabled` sets no TLS. There is no retry with a weaker mode.
  - The whole handshake is bounded by the profile's connect timeout (10 s default) and returns `timeout`/`connect_timeout` with the elapsed time.
  - On success it reports version, `CURRENT_USER()`, connection id and the **actual** `Ssl_cipher`, so the UI says "TLS verified", "TLS, not verified" or "not encrypted" from facts.
- **Error classification fixes from real runs:**
  - rustls certificate and handshake failures arrive as `io::Error` wrapping `rustls::Error`, not `IoError::Tls`. They are now recognised by downcast and become `tls`/`certificate` or `tls`/`handshake`. `rustls` is a direct dependency pinned to mysql_async's version (`=0.23.46`) for that downcast only.
  - Failed DNS lookups are `ErrorKind::Uncategorized` (unstable to name), recognised by the kind's name and mapped to `dns_or_io`.
- **UI:**
  - `core/errors/error-messages.ts` (`describeError`) owns the wording, keyed on category and reason plus the host, port and timeout. It gives distinct titles for authentication, refused, host not found, unreachable, no response, certificate not verified, server requires TLS and keychain unavailable. The self-signed hint only appears for loopback hosts, and driver text stays under "Details".
  - The profile dialog covers every field. It explains each TLS mode, with weaker ones shown as warnings. Production defaults to Protected unless the user changed that. A live elapsed counter runs while testing, the form keeps its values after a failed test or save, and validation errors show next to their field.
  - The sidebar lists profiles with environment badges, edit and delete (with confirmation), and filtering.
  - Dialogs focus the first field (or Cancel), never the close button.
- **Verification:**
  - `tests/mysql_connect.rs` covers success (encrypted with `required`, plain with `disabled`), wrong password (`authentication` 1045), self-signed under `verify_identity` (`tls`), refused (`connection`/`refused`), unknown host (`connection`/`dns_or_io`) and unroutable (`timeout` at 1.5 s).
  - The `/dev/e2e` autorun (`QAPS_E2E=1`, `ipc-bench` feature, seed user `qaps_e2e`) drives the real IPC through create → test with the saved password → wrong password → refused → TLS → validation → move to session → delete → password gone. All 15 steps pass, and it cleans up after itself.
  - A byte scan of `qaps.sqlite3`, its WAL and its SHM found the test password **0** times; the control username was found, as expected. There are no logs yet (B17), so the "no password in logs" half of Verify is re-checked there.

## 2026-10-22 · D020 · Sessions and schema explorer (B11)
- **Sessions** (`db/connection_manager.rs`):
  - A `Session` is one MySQL connection with an app-generated UUID. Its `run(ctx, limit, op)` serialises operations through a tokio mutex.
  - Connection, outcome-unknown, protocol and timeout failures make the session **permanently unusable** (`session_unusable`), with no silent reconnect, because transaction and session state would be lost. Server-side SQL errors (e.g. 1146) leave it usable.
  - `Sessions` (Tauri state) holds the open sessions. `get(id, profile_id)` rejects unknown, closed or mismatched ids (`validation`/`session`), and ids are never reused, so a stale tab can't reach another session.
  - Commands are `session_open` and `session_close`; B12/B13 bind them to tabs.
  - `connect()` is shared by tests, sessions and the explorer.
- **Explorer** (`db/metadata.rs`):
  - One metadata session per profile (`Explorer`, Tauri state), separate from every query session. A broken metadata session is replaced on the next request, because metadata reads are the app's own queries, never user SQL.
  - Reads are bounded to 30 s per query and use parameterised `information_schema` queries. Lists are capped at 5,000 items with a `truncated` flag.
  - Schemas carry a `system` flag (information_schema, mysql, performance_schema, sys). Tables carry kind (table/view/system view), engine and comment. Columns carry `COLUMN_TYPE`, nullability, key, default (`None` ≠ `'NULL'`) and extra.
  - Commands are `explorer_open` (typed password optional; remembered per the profile's storage only after a successful connect), `explorer_close`, `explorer_schemas`, `explorer_tables` and `explorer_columns`.
  - Editing a profile closes its explorer connection. Deleting one also closes its query sessions.
- **UI:**
  - `ExplorerStore` keeps per-node load states (loading/loaded/error) and loads lazily; refresh reloads the expanded nodes.
  - `SchemaTree` is a WAI-ARIA tree with one tab stop and selection that follows focus. Up/Down, Right/Left (expand, child, collapse, parent), Home/End and Enter/Space work, with Tables/Views groups. Loading, error (with retry), empty and truncated rows are tree items too, and system schemas are muted.
  - An authentication failure opens a password prompt (except for `none` storage).
  - The header shows the **active profile's environment badge with its name**. Production is always filled, so the label stays visible as long as that profile is active. The status bar shows the server version, user and TLS state from the server's own facts.
- **Verification (Verify: "tree refresh works while a query session is busy"):**
  - `tests/mysql_explorer.rs`: an explorer refresh took **3.3 ms** while a session ran `SLEEP(3)`, and a second op on that session waited for the first. Also covered: a SQL error keeps the session; an external `KILL` makes it unusable with no reconnect; stale or mismatched ids are rejected; schemas, tables, the view (`codec_ids`, new seed `03_views.sql`) and columns list correctly.
  - The `/dev/e2e` run in the real app passes 23/23 steps, including explorer open/schemas/tables/columns, session open/close, and deleting a profile closing its explorer.
  - The tree was reviewed in both themes through a fake-data preview on `/dev/ui`. That found and fixed profile names being squeezed out by details.
- **Not in B11:** the M1 roadmap's "protected-profile confirmation" belongs to query execution (B13), the first place a statement runs on a protected profile.

## 2026-10-22 · D021 · Query tabs, drafts and the single-statement check (B12)
- **Drafts** go in a new SQLite table `drafts` (schema v2, `0002_drafts.sql`), not in `settings`, because settings values are capped at 16 KiB. One row per tab: tab id (UUID), title, bound `profile_id` (`ON DELETE SET NULL`), SQL text (max 1 MiB) and position. A draft is written **only on Ctrl/Cmd+S** (UX_SPEC §6) and deleted when its tab is closed. Saving with a profile id that no longer exists stores the tab unbound instead of failing. Commands are `drafts_list`, `draft_save` and `draft_delete`. SQL text in drafts is user data kept on request; it never goes to logs.
- **Tabs** (`QueryTabsStore`): each tab is bound to a profile (new tabs take the active explorer profile; the toolbar's Connection select rebinds) and owns **one query session**, opened on first Run and never shared with the explorer or other tabs (D020). Rebinding or closing a tab closes its session, and a session that finishes opening after its tab moved on is closed straight away. Concurrent opens for the same tab and profile share one request. When a profile is deleted, its tabs become unbound (the backend already closed their sessions). An authentication failure on open shows the same password prompt as the explorer (`askPassword`).
- **Unsaved state:** a tab is dirty when its text or binding differs from the last save (an empty, never-saved tab is clean). The tab strip shows a dot plus a screen-reader "(unsaved)", and closing a dirty tab asks first. Restored drafts come back as clean tabs at startup.
- **Editor:** one CodeMirror view serves every tab. `load(key, text)` swaps in that tab's `EditorState`, so undo history, selection and scroll survive tab switches; open completion is closed before a state is stored. `run` now emits `{ sql, firstLine }`, the selection or else the whole document, and so does the toolbar Run button.
- **Single-statement check** (`statement-validator.ts`) runs before any IPC. It follows MySQL's default lexing: `'…'`/`"…"` with backslash escapes and doubled quotes, `` `…` `` with doubled backticks, `#`, `-- ` only when followed by whitespace or the end (so `5--1` is arithmetic), and non-nesting `/* */`. `/*! */` and `/*+ */` count as statement text. Results: `single` (text without the terminator and anything after it; leading comments kept), `empty`, `multiple` (count and the line of the second statement, in editor lines even for a selection), `unterminated` (string, identifier or comment, with line) and `delimiter` (a mysql-client `DELIMITER` command). Every rejection says nothing was sent. `NO_BACKSLASH_ESCAPES` is not modelled; under that mode a `\'` inside a string could be misread, and the server would then report a syntax error rather than run two statements.
- **B12 Run stops after the check and the session open** and reports "Statement accepted" in Messages. B13 replaces that with execution, the protected-profile confirmation and the Run↔Stop toggle.


## 2026-10-22 · D022 · Query executor, stream protocol and query states (B13)
- **Commands** (`commands/query.rs`): `query_start(sessionId, profileId, sql, limits?, onEvent)` checks the statement, the session (id and profile must match, D020) and that no other query runs on that session (`session_busy`). It then returns `{ queryId, streamId }` at once and runs the statement in a task. `query_cancel(queryId)` requests Stop and returns `false` when nothing is running. The `Queries` registry holds one Stop channel per running query. SQL text is never logged.
- **Backend single-statement guard** (`db/statement.rs`): the same lexer as D021's frontend check, because the driver accepts several statements (D007). A rejection is a `validation` error (`multiple_statements`, `empty_statement`, `unterminated_statement`, `delimiter_statement`) and nothing touches the session. The two implementations share their test cases and must change together.
- **Stream protocol** (amends D009): `started{streamId, queryId}` → per result set `columns{elapsedMs}`, `batch{rowsTotal}`*, `resultEnd{affectedRows, warnings, lastInsertId, elapsedMs}` → `warnings{items, truncated}` (`SHOW WARNINGS LIMIT 51`, at most 50 forwarded, on the same session right after a successful statement) → exactly one `ended{outcome, rows, batches, bytes, elapsedMs, error?, cancel?}`. `cancelRequested` and `cancelFailed` can arrive at any time before `ended`. `ended` replaces `finished`/`failed`, the IPC bench included. Counters and elapsed times come from Rust (`Instant`). `rows` counts rows actually sent, and the `ended` elapsed time stops when the statement ends, before warnings are read.
- **Affected rows** are read from the connection after each result set is drained, not from the stream's own OK packet. That packet is captured before the rows arrive, and in the B13 tests it carried the previous INSERT's counts into a SELECT. `lastInsertId` 0 is reported as absent.
- **Deadline and Stop share one path** (`query_executor::execute`), pulled forward from B14 because the deadline needs it. A `select!` waits for the statement, the profile's deadline (`query_timeout_ms`; `null` = never) or a Stop. Either trigger sends `KILL QUERY` on a short-lived control connection built from the session's `ControlTarget` (profile and password captured at `session_open`, zeroized, alive as long as the session, so Stop works for `none` storage and with a locked keyring), then:
  - The sink switches to **drain mode**: remaining rows are read from the server and dropped, and a producer waiting for a credit is released. A stalled renderer therefore can't hide the statement's end or hold the socket.
  - It waits up to 5 s for the statement to end. **Confirmed**: `cancelled` (Stop) or `timed_out` (deadline). A killed statement that ends normally counts as cancelled, since the timeline decides (D008). A statement that failed for its own reason stays `failed`. **Unconfirmed**: the statement future is dropped mid-protocol, the session is marked unusable, and the outcome is `outcome_unknown` (Stop) or `timed_out` (deadline). In both cases `cancel.status` is `unconfirmed`.
  - **KILL not delivered** (permission, control connection): a `cancelFailed` event is sent and the statement runs on. Another Stop can try again, and the statement's own result is authoritative.
- **Outcome mapping** (`decide`, unit-tested for every combination): a SQL or permission error is `failed` and keeps the session. `outcome_unknown` (connection lost after sending) and `disconnected` (connection, protocol or timeout errors) mark the session unusable, through the new `Session::exclusive`, where the operation reports its own `Health`. A WebView that stops listening mid-result (not a drain) breaks the session, because unread rows are left on it. Nothing is retried anywhere.
- **Frontend:**
  - `query-state.ts` is a pure reducer over every UX_SPEC §3 state. Pressing Stop moves to `cancellation_requested` at once, and `cancelFailed` returns to `running`/`receiving`. Final state and cancel certainty are separate fields, and late messages are ignored. `describeRun` gives each terminal state distinct wording, with driver text only in the detail.
  - `QueryRunsStore` keeps per-tab runs as signals plus a 100 ms clock while a statement is active. A run that ends `disconnected`, `outcome_unknown` or with an unconfirmed cancel discards the tab's session, and the next Run opens a new one (B14 adds an explicit Reconnect).
  - Each tab has its own `QueryResults` grid, kept alive while hidden, so a background tab's stream never stalls. Grid calls are serialised so columns are always set before their rows. Only counters enter state; rows go straight to the grid.
- **UI:** the toolbar's Run button becomes Stop (then a disabled "Stopping…") while a statement is active, with a phase label and a live `mm:ss.cc` clock. The status bar shows phase · rows · elapsed, and the tab badge shows "running". The Connection select is locked during a run. Messages shows the outcome, and Query info shows the query id, results, cancellation and error category. Closing a running tab stops it first.
- **Known limits:** multiple result sets (e.g. `CALL`) replace each other in the grid (B15). The deadline covers the whole run, receiving included.

## 2026-10-22 · D023 · Reconnect, protected-run confirmation and no-retry checks (B14)
- **Discarded sessions need an explicit Reconnect.** `TabSession` gains `discarded`, which is set when a run ends `disconnected` or `outcome_unknown`, or with an unconfirmed cancel (`breaksSession`). While a tab is discarded, `ensureSession` returns the stored error instead of opening a new session. Run is disabled ("Reconnect first"), and the keyboard path shows the Messages panel instead. This replaces D022's "the next Run opens a new one", which quietly started a fresh session (new session variables, no transaction) right after an unknown outcome.
- **Reconnect** (`QueryTabsStore.reconnect`, a toolbar button and the message's action) closes whatever is left of the old session and opens a new one, asking for the password once on an authentication failure. It never runs anything. The editor text, the outcome message and the grid's received rows stay as they were; a note is added to the message ("Reconnected: new session (MySQL connection N). Nothing was run again…"). If Reconnect fails, the action stays and the failure is noted. `TabMessage` gains `actions` (only `reconnect`; there is deliberately no Retry) and `note`.
- **Protected profiles:** every run shows `RunConfirmDialog` with the environment badge, the profile name, `user@host:port` and the exact statement (preview capped at 4,000 characters, with the remainder counted, not hidden). Cancel is focused first, and the confirm button is danger-styled for Production. No SQL classifier is used. Declining records "Nothing was run". `query_start` takes `confirmed` and refuses an unconfirmed run on a protected profile with `validation`/`confirmation_required` (TECHNICAL_ARCHITECTURE §5 step 2), so a code path that skips the dialog cannot run SQL.
- **No-retry assertions:** Rust `a_connection_lost_mid_write_is_outcome_unknown_and_never_retried` kills the session's connection during `INSERT … SELECT SLEEP(3)` from another connection. It asserts `outcome_unknown` with `retrySafety: unsafe`, at most one row written, and a discarded session that refuses the next statement. The shell spec asserts that after `outcome_unknown` no button mentions retry, Run and Ctrl+Enter don't call `query_start` or `session_open`, and Reconnect opens a session without starting a query. `/dev/e2e` repeats the kill in the real app.
- **Wording:** the `disconnected` and unconfirmed-cancel messages now say "Reconnect" instead of "choose the connection again".

## 2026-10-22 · D024 · Result cap, copy and loaded-row CSV export (B15)
- **Cap in Rust** (amends D009/D022): `StreamLimits` gains `maxRows` (default 100,000) and `maxBytes` (default 32 MiB of serialised rows), across all result sets of a query. The backend clamps them to 1–5,000,000 rows and 1 MiB–1 GiB. The first row that would cross either limit flushes what was accepted and sends one `truncated{reason, rowsRetained, bytesRetained, maxRows, maxBytes}`. After that, rows are still read from the server (so the statement's real end and the session stay intact) but dropped before serialisation and never cross IPC. `discarding{rowsDiscarded}` reports progress every 10,000 rows and at each result set's end, and `ended.rowsDiscarded` gives the total. Stop still works while discarding. The IPC bench is uncapped (`StreamLimits::uncapped`).
- **Settings → Result limits** (`results.maxRows`, `results.maxMiB`, fixed choices) are sent as `limits` on every `query_start` and apply from the next run.
- **Banner:** a capped result shows "Results truncated: only the first N rows kept (row limit N) · M more read and discarded. Copy and CSV export cover the loaded rows only." It stays until the next run. The status bar adds "truncated", and Query info has a "Result limit" line.
- **Raw values** (`cellRaw`) are separate from display text (`cellText`). Binary and >8 KiB text cells hold only a preview in the grid; copy and export still write the preview, and the UI then says how many cells were previews.
- **Copy** (no AG Grid Enterprise clipboard): Copy cell, Copy row (focused row) and Copy selected (checkbox/click selection, `RowSelectionModule`), plus Ctrl/Cmd+C (selected rows, else the focused cell) and Ctrl/Cmd+Shift+C (row). The format is TSV with raw values: NULL is written as `NULL`, the empty string as nothing, and fields containing tabs, line breaks or quotes are quoted. A single cell is copied bare. It uses `navigator.clipboard`, falling back to `execCommand('copy')`.
- **CSV export** of the loaded rows: RFC 4180, CRLF, UTF-8 without BOM, a header of column names. NULL is an empty unquoted field and the empty string is `""`. Values are exact, with no formula escaping, because that would change data. The WebView builds the text in chunks of at most 512 Ki characters and yields between chunks. Rust owns the file: `export_csv_begin` shows the save dialog itself (`tauri-plugin-dialog`, used only from Rust; the capability file grants the WebView no dialog or fs permission), so the only writable paths are ones the user picked. Data goes to `.<name>.qaps-partial` next to the target, which is renamed over the target on commit and deleted on abort or failure. The button reads "Export loaded rows (CSV)…", and the result message gives the rows and size and notes truncation.
- **Multiple result sets:** a result set without columns (e.g. the OK packet ending a `CALL`) no longer clears the grid. When several sets have rows, the grid shows the last one and a notice says which. Each run now resets its tab's grid first (`ResultSink.reset`), so an UPDATE no longer leaves the previous SELECT's rows in the grid.
- **Fix:** the grid now registers `CellStyleModule` and `TooltipModule`. Without them AG Grid ignored `cellClass` (NULL, empty and partial styling) and `headerTooltip` (column types) and only logged error #200; this was the case since B06.

## 2026-10-22 · D025 · Query history (B16)
- **Written by Rust, not the WebView.** `query_executor::execute` now returns a `RunSummary` (the values `ended` reported). The `query_start` task records one row per statement that reached the executor, after the stream ended, then emits `history-changed`. Recording is best effort: a storage failure never changes the query's outcome and is not logged. Statements refused before execution (validation, busy, protected without confirmation) are not history.
- **Schema v3** (`0003_history.sql`) replaces the never-written v1 placeholder. It stores the profile id (`ON DELETE SET NULL`) plus a snapshot of the profile name and environment, so entries stay readable after the profile is deleted; also the query id, wall-clock start, Rust duration, outcome, rows, rows discarded by the cap, error category and `sql_text` (NULL when not retained). No result values or credentials are stored.
- **Policy** (`history.enabled`, `history.retain_sql`, `history.max_entries`, `history.max_age_days` in `settings`; defaults on / on / 1,000 / 90 days; `null` age = no limit). `history_policy_set` validates the values and applies them at once: it prunes to both bounds and, when SQL retention is off, wipes `sql_text` from every existing entry. Each record also prunes, and startup prunes by age. The Settings dialog asks before turning SQL retention off. Writing the raw `history.*` keys through `settings_set` changes what is recorded from then on but doesn't wipe existing text; the UI uses only the policy command.
- **"No SQL in the DB" means the file:** the connection now runs `PRAGMA secure_delete = ON` (freed content is zeroed; this also covers drafts and profiles). Wiping, deleting and clearing end with `wal_checkpoint(TRUNCATE)`, so the WAL doesn't keep old pages either. A Rust test scans the raw database and WAL bytes for marker SQL after retention-off, delete and clear, and fails if `secure_delete` is turned off.
- **Commands:** `history_list({search?, beforeId?, limit?})` returns newest first, pages of at most 500, and the search is a case-insensitive literal substring of the SQL or profile name (LIKE with `%`, `_` and `\` escaped). Also `history_delete(id)`, `history_clear()`, `history_policy_get()` and `history_policy_set(policy)`.
- **UI:** the sidebar has a Connections / History tab strip (the `nav` is now labelled "Sidebar"). The History panel has a debounced search, per-entry outcome, time, duration, rows, environment badge, a 3-line SQL preview (or "SQL text not kept"), Open in new tab, Copy and Delete actions, "Show older" paging and "Clear history…" (confirmed). Open in new tab creates an unsaved tab bound to the same profile, or unbound with a note if the profile is gone; it never runs anything.

## 2026-10-22 · D026 · Messages log, error details, diagnostics and local logs (B17)
- **Logs** (`logging.rs`): `tracing` with `tracing-subscriber` (JSON lines) and `tracing-appender` (non-blocking, daily rotation, at most 7 files) in the Tauri app log directory (`~/Library/Logs/it.associazioneproxy.qaps/` on macOS). The default filter is `qaps_lib=info`; other crates are off because driver logs can include SQL. `QAPS_LOG` overrides it for development. Without a log directory the app still runs.
- **Logged:** app start (version, OS, arch); connected (connection id, elapsed, TLS mode, encrypted); session opened/closed/unusable; explorer opened; profile created/updated/deleted (id); connection test; query started (query/session/profile id, deadline, row cap) and ended (outcome, rows, discarded, elapsed, error category); stop requested; cancel requested/confirmed/unconfirmed; export started/finished (id, bytes, commit); history policy set and cleared. Errors go through `logging::error`, which logs only category, phase, reason, MySQL code, SQLSTATE, retry safety, query id and elapsed time.
- **Never logged:** SQL text, passwords, host and user names, user-chosen paths, error summaries and driver/server messages (they quote SQL and accounts). Unit tests check that the error fields leave out messages and that driver targets stay off. `tests/mysql_logs.rs` (a separate binary, because `tracing` caches callsite interest process-wide and parallel tests without a subscriber race with it) captures a real connect, a syntax error that quotes a marker, a success and a Stop, then asserts the expected events and that no marker, host, account or `SLEEP` appears.
- **Messages panel:** each tab keeps a log of notices (`messages`, newest shown first, at most 100, "Clear messages"). A run no longer wipes the previous messages. Each message can carry its `AppError` and a `DiagnosticContext` snapshot: the profile (environment, host, user, TLS, protected, limit), the session (server version, connection id, account, encrypted) and the run (state, query id, elapsed, rows, discarded, cancel). Errors show the summary, then a collapsed **Details** list: category and reason, phase, elapsed, MySQL code (SQLSTATE), retry safety in words, query id and the server message. It is the user's own screen, so the server message is shown there.
- **Copy diagnostics…** on every error message opens a dialog with a live preview of the exact text. It contains the app and platform, time, error facts, statement facts, environment, protected flag, TLS policy, server version, connection id and encryption, and ends with a line saying what was left out. Host, port, user and server account are `[not included]` unless "Include host and user names" is ticked. The server message is `[not included]` unless "Include the server's message (it can quote your SQL and account names)" is ticked. The free-text message detail is never included, since it can hold driver text. SQL is never available to it.
- **Recovery actions:** Reconnect (B14) now notes its result on the newest message that offers it. **Test connection** appears on connection, authentication, TLS and timeout failures when opening a session; it runs `profile_test` with the saved password and notes "Connection test succeeded in N ms (MySQL x)" or the failure on that message, without opening a session. There is still no Retry.

## 2026-10-22 · D027 · CSP: keep Tauri from adding nonces to `style-src` (fix after B17)
- **Problem:** the real app window rendered without any component styles (header, sidebar, toolbar and tabs stacked as plain HTML). Tauri adds nonces/hashes to the CSP for the assets it serves, and under CSP rules a nonce or hash in `style-src` makes browsers ignore `'unsafe-inline'` (D005). So the `<style>` elements Angular (component styles) and CodeMirror inject at runtime were blocked; only the external `styles.css` applied. It went unnoticed because the layout had been checked visually only in Chrome via `npm start` (no CSP) and in jsdom specs. The e2e and bench pages don't depend on component CSS.
- **Fix:** `app.security.dangerousDisableAssetCspModification: ["style-src"]`, so the configured `style-src 'self' 'unsafe-inline'` applies as written. `script-src` keeps Tauri's modification (nonces for its own scripts), and no other directive changes. The risk is the one D005 already accepted: inline styles are allowed, inline scripts are not.
- **Guard:** `/dev/e2e` now starts with "runtime <style> elements apply under the CSP": a probe that injects a `<style>` and checks its computed width. It failed before the fix (1280px instead of 123px) and passes after it, in both the release build and `tauri dev`.
- **Lesson:** a visual check has to happen in the Tauri window itself, not only in a browser preview. B18 includes that.

## 2026-10-22 · D028 · Accessibility and resilience pass (B18)
- **Shortcuts** (`SHORTCUTS` in `features/workspace/shortcuts.ts`, the source for the in-app list and UX_SPEC §6): added `Mod+.` Stop (works from inside the editor; CodeMirror doesn't bind it), `Mod+T` new tab (focuses the editor), `Mod+B` sidebar and `Mod+/` shortcut list. There is also a header button. `Mod+W` was left out because macOS binds it to closing the window.
- **Announcements:** one polite and one assertive visually hidden live region in the shell, fed by `Announcer`. An effect announces the current tab's Connecting/Running/Stopping states once each. `run` announces the outcome's title (assertive for errors), prefixed with the tab name when the tab isn't selected; connect failures are announced as well. The status-bar text, the toolbar phase label and the message items are no longer live regions: the status bar re-rendered with the clock tick, and the message items would have repeated the announcement. A spec asserts that a five-batch run announces exactly "Running…" and then the outcome.
- **Text plus icon:** `PHASE_ICONS` gives every state an icon next to its label in the toolbar and in History (check, alert, clock, stop, power, question). Error messages carry an alert icon and a hidden "Error:" prefix. Environments already had icons (D014).
- **Loading:** a decorative `Skeleton` (`aria-hidden`, with the text status kept) while a statement waits for its first result and while History loads for the first time; schema-tree loading rows shimmer behind their "Loading…" text. The global reduced-motion rule stops both shimmers. The empty states were reviewed (results, messages, history, connections, query info, no tabs) and all have text.
- **Contrast** (`dev/design/contrast.py`, 90 pairs in both themes): added danger on `surface-2`, `text-muted` and focus on `surface-0`, `text` on `surface-2` and the environment colours on all three surfaces. It found a real failure: in Light, a matched bracket drew operator colour on `accent-soft` at 3.8:1, so the bracket now uses `--text` (5.2:1).
- **Renderer reload:** `QueryTabsStore` mirrors the tabs (text, binding, saved state, selection) to `sessionStorage` 300 ms after a change and restores them before the drafts on the next load. `sessionStorage` lasts as long as the window, not across restarts, so it isn't a second draft store; a banner says the unsaved text was kept. On start the shell calls `renderer_reset`, which closes the previous page's idle sessions, marks sessions still running a statement as orphans (closed when the statement ends) and lists those statements. A banner shows them as "still running" with Stop, never as finished, then "ended (see History for the outcome)" once `query_list_running` drops them. `Queries` now records each statement's profile and start time. A global test setup clears `sessionStorage` between specs.
- **Not verified by a person yet:** the keyboard-only run of the PRODUCT_SPEC tasks (checklist in WORK_PLAN B18) and a VoiceOver check. macOS refuses keystrokes from this terminal (no Accessibility permission). The real window was checked by screenshot (`screencapture -l <window id>`) and renders correctly with the new header button and icons.

## 2026-10-22 · D029 · Integration suite, toxiproxy and the unreachable-KILL fix (B19)
- **toxiproxy** (`ghcr.io/shopify/toxiproxy:2.12.0`) joins `dev/docker-compose.yml`: API on `127.0.0.1:8474`, proxy ports `33310–33319` forwarding to `mysql:3306`. `tests/mysql_network.rs` creates its own proxy per test (so the tests run in parallel) through a minimal HTTP client over `TcpStream`, with no new dependency. It needs `QAPS_TEST_TOXIPROXY` and is skipped without it. CI's Linux Rust job sets the variable after `compose up`.
- **Network cases:**
  - Connection reset during `SLEEP(5)` → `outcome_unknown`/`unsafe` within 3 s, and the session is discarded.
  - Reset while 3M rows stream → `outcome_unknown` with the partial row count.
  - A silent link (toxic `timeout 0`) with a 1 s deadline → `timed_out`, cancel `failed`, the session is discarded and the run ends in under 8 s.
  - A 5 s latency at connect with a 1 s limit → `timeout`/`connect_timeout` between 1 and 2 s.
- **Bug found and fixed:** with a silent network, the deadline's KILL QUERY can't reach the server either. The executor treated every undelivered KILL as "the statement runs on" (D022), so the run never ended. Now a KILL failing with `CancelError::Connection`/`Timeout` (server unreachable) waits up to the grace period for the statement to end by itself, then abandons it (`RunEnd::Abandoned`): `timed_out` for the deadline, `outcome_unknown` for Stop, and the session becomes unusable. A server-side refusal (permission, unknown target) keeps D022's behaviour: the statement's own end stays authoritative. On the frontend, `breaksSession` also counts `timed_out` with a failed cancel, so Reconnect is offered and the message says the server could not be reached to cancel it. A failed cancel without an attached error no longer crashes the wording.
- **New MySQL cases** (`mysql_query.rs`): permission denied (`qaps_low`, 1142) is `failed`/`permission` and keeps the session. Stop on `SELECT SLEEP(30)` is confirmed in under 5 s (PRODUCT_SPEC §6). 300k rows with a renderer that acks 2 ms late are all delivered, with in-flight batches never above the credits (peak 5 of 16, 2.7 s). `mysql_connect.rs` adds Verify CA failing on the self-signed CA.
- **Frontend:** `ipc-errors.spec.ts` covers every IPC method (26): backend `AppError`s pass through unchanged and anything else becomes `internal` with that method's phase, with the raw text kept as detail and never as the summary.
- **ROADMAP testing baseline** (items 1–4 ticked):
  - frontend state transitions: `query-state.spec`, `query-runs.store.spec`, shell specs; IPC mapping: `ipc-errors.spec`;
  - Rust: classification (`errors`), serialisation (`value_codec`, `mysql_codec`), timeout transitions (`decide` and the executor), history retention (`persistence::history`);
  - MySQL: `mysql_query`, `mysql_connect`, `mysql_cancel`, `mysql_codec`, `mysql_network`, `mysql_explorer`, `mysql_logs`;
  - CI runs all of it (Linux runs the MySQL suites).

  Item 5 (packaged builds smoke-tested) belongs to B20.
- **Test isolation (from the first B19 CI run):** `@angular/build:unit-test` runs Vitest with `isolate: false` by default, so every spec file shares one module registry and one `window`. In CI, `ipc-errors.spec`'s `vi.mock('@tauri-apps/api/core')` lost to another file's narrower mock of the same module ("No `invoke` export"), and a global stub leaked into concurrently running files (a theme spec read the wrong backend). `angular.json` now sets `"isolate": true`. Each file gets its own environment; the suite stays under 4 s locally and was green 6 times in a row. `ipc-errors.spec` stubs Tauri's `window.__TAURI_INTERNALS__` bridge rather than mocking the module.

## 2026-10-22 · D030 · Packaging, install smoke tests and signing status (B20)
- **Bundle metadata** (`tauri.conf.json`): publisher "Associazione Proxy" (from the bundle id's domain; to be confirmed by the owner), copyright "© 2026 QAPS contributors", category DeveloperTool, short and long descriptions. No licence is declared yet, since none was chosen.
- **Per OS:**
  - Linux: `.deb` (section `database`), `.rpm` (release 1) and `.AppImage` without the GStreamer media framework (no media in the app). The `.deb` depends on `libwebkit2gtk-4.1-0` and `libgtk-3-0` (generated by Tauri, checked in the smoke run). A Secret Service provider is optional: without one, passwords fall back to session-only (D011).
  - macOS: one **universal** `.dmg` (Apple silicon and Intel; CI adds both Rust targets and builds `--target universal-apple-darwin`), `minimumSystemVersion` 11.0.
  - Windows: MSI (per machine) and NSIS (`installMode: currentUser`, no elevation), both with an **embedded WebView2 bootstrapper**, so installing doesn't depend on reaching Microsoft's download first (about 1.8 MB more).
- **Signing:** **not signed yet; preview builds only.** macOS notarisation needs an Apple Developer ID certificate and Windows code signing an OV/EV certificate or Azure Trusted Signing, which only the owner can obtain. Until then the README explains the Gatekeeper and SmartScreen first-launch steps. When certificates exist, CI gets `APPLE_CERTIFICATE`/`APPLE_ID` secrets for `tauri build` notarisation and a Windows `signCommand`. That's a new D-entry and a re-run of the smoke jobs. A public release waits for signing and for the name check (BRAND §10).
- **CI result (2026-10-23):** run 39932889443, the first with the smoke jobs: msi and NSIS (Windows), dmg (macOS), deb, AppImage (Ubuntu 22.04) and rpm (Fedora 41) each installed, passed the 9 smoke self-checks and uninstalled cleanly.
- **Smoke mode** (`commands/smoke.rs`, `core/smoke.ts`): present in every build and inert unless `QAPS_SMOKE_OUT` is set. When set, the shell runs 9 checks once it's up:
  - the backend answers;
  - the shell regions render;
  - component styles apply under the CSP (the D027 regression);
  - runtime `<style>` elements apply;
  - the bundled fonts load (`FontFace` status, because `fonts.check()` is true for undeclared families);
  - the editor is mounted;
  - settings, profiles and history read, which proves the migrations ran.

  The report goes to that file, and the exit code is 0 only if every check passed. It works on the installed build without the `ipc-bench` feature. Reverting D027 makes it fail on the CSP check, as intended.
- **Install smoke scripts** (`dev/release/`):
  - `smoke-macos.sh`: mounts the `.dmg`, copies the app into a temporary Applications folder (never `/Applications`), runs it, then removes it.
  - `smoke-linux.sh deb|rpm|appimage`: apt or dnf install (with sudo unless root), run as the calling user under `xvfb-run` with software rendering, uninstall, and check the binary is gone; the AppImage runs with `APPIMAGE_EXTRACT_AND_RUN` (no FUSE).
  - `smoke-windows.ps1 -Kind msi|nsis`: silent install, run, silent uninstall, and check the exe is gone.

  The scripts require the report itself, not just the exit code. Found while writing them: `perl -e 'exec @ARGV'` with one argument goes through the shell and splits "QAPS.app", so the exec failed and perl exited 0; it is now `exec { $ARGV[0] } @ARGV`.
- **Results so far:**
  - Universal `.dmg` on macOS 26: pass.
  - Linux packages built in an arm64 Ubuntu 22.04 container, each tested in a fresh container: `.deb` (apt resolved WebKitGTK; non-root user with sudo), AppImage (Ubuntu with only the runtime libraries) and `.rpm` (Fedora 41 as root, `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`). All 9 checks pass, and removal leaves no binary.
  - The container build needed a default Rust toolchain: the Tauri CLI runs `rustc` from the repository root, outside `src-tauri/rust-toolchain.toml`, and panics on an empty version.
  - CI gets an `Install smoke` matrix after `Bundle` (deb and AppImage on Ubuntu 22.04, rpm in a Fedora 41 container, dmg, MSI and NSIS), not run yet. Windows is untested until then.

## 2026-10-22 · D031 · Schema context per tab (B21)
- **Backend:**
  - `ServerFacts.schema` comes from `SELECT VERSION(), CURRENT_USER(), DATABASE()` at connect.
  - `session_open(…, schema?)` opens the tab's session in that schema (it overrides the profile's default schema for this connection only). An unknown or forbidden schema fails the connect with the server's code: 1049, or 1044 for accounts without access.
  - `session_use_schema(sessionId, profileId, schema)` runs `USE` with a backtick-quoted identifier (`statement::quote_identifier`, backticks doubled) through the session's serialised `run`, with a 10 s limit, and returns `DATABASE()`. It refuses with `session_busy` while a statement runs on that session.
  - After a successful statement whose first keyword is `USE` (`statement::leading_keyword`, past whitespace and comments), the executor reads `DATABASE()` on the same session and sends `schemaChanged{schema}` before `ended`. Other statements cost nothing extra.
  - Names are refused only if blank, longer than 64 characters or containing NUL; quoting handles the rest.
- **Drafts:** schema v4 adds `drafts.schema_name`. A saved tab, and the reload copy, remember the schema. Changing the schema doesn't make a tab dirty (it isn't text).
- **Frontend:**
  - `QueryTab.schema` holds the session's current schema once open, or the choice for the next session; rebinding the connection resets it.
  - The toolbar's Schema select lists the profile's schemas from the explorer's metadata connection, never the tab's session (D020). `ExplorerStore.ensureSchemas` opens that connection quietly on focus, without changing the header's active profile, plus the tab's own schema and "Default".
  - Choosing a schema runs `USE` at once when a session is open, otherwise it is applied when the next session opens. Failures go to Messages, and successes are announced.
  - The status bar shows "Schema: x". The select is disabled without a connection, while running, and while the session needs Reconnect.
- **Tests:** `leading_keyword` and `quote_identifier` unit tests, the draft round trip, `mysql_query::a_typed_use_reports_the_new_schema`, store and shell specs, and e2e: opening in `information_schema`, switching back so an unqualified `codec_values` resolves, a typed `USE`, and refusing an unknown schema.

## 2026-10-22 · D032 · Schema-aware completion (B22) and e2e hygiene
- **Completion source** (`sql-editor/schema-completion.ts`): an async CodeMirror source added through `EditorState.languageData`, next to lang-sql's keyword completion. It reads a `NameSource` for the current tab (schema, known schemas, `tables(schema)`, `columns(schema, table)`), built by the shell over `ExplorerStore.tableNames`/`columnNames`/`knownSchemas`. Those use the explorer's metadata connection (opened quietly, never the tab's session; D020), its existing bounded listings, and the per-key `Load` cache, and return `[]` on failure. Typing never waits: CodeMirror shows the result when it arrives and drops it if the input moved on (`ctx.aborted`).
- **Behaviour:**
  - A bare word offers the schema's tables, the columns of up to 5 tables named after FROM/JOIN/UPDATE/INTO (`referencedTables`, a light regex scan, never used to run anything), then the schema names.
  - `qualifier.` resolves an alias first, then a schema name (its tables), then a table (named in the text, or else tried in the tab's schema).
  - Nothing is offered inside strings or comments, or without a connection; with no known schema only schema names are offered.
  - Boosts put columns above tables and schemas.
- **e2e hygiene:**
  - The e2e window is kept in front (`always_on_top`, focus) for autoruns: WebKit throttles timers to about 1 s in an occluded window, which showed up as a 984 ms "UI lag".
  - The `SLEEP(3)` checks allow 3% slack, because the Colima VM clock running MySQL runs about 0.2% fast (measured).
  - The B21/B18 e2e steps had recorded history after the history cleanup and left 3 entries per run in the owner's real database. Cleanup now runs last (in `finally`) and removes every entry of a `^e2e \d{13}( \(session\))?$` profile, earlier runs' leftovers included. The 4 owner entries were left alone, and the retention step correctly still skips because of them.

## 2026-10-22 · D033 · MariaDB 11.4 LTS compatibility (B23)
- **Setup:** `mariadb:11.4` in `dev/docker-compose.yml` on `127.0.0.1:33308`, with the same seed and accounts (`MARIADB_*` variables) and TLS on by default (11.4 generates a certificate). CI's Linux Rust job runs the server suites a second time with `QAPS_TEST_MYSQL_URL` on 33308 and `QAPS_TEST_TOXIPROXY_UPSTREAM=mariadb:3306`; `mysql_network` takes its upstream from that variable.
- **Result:** with no product change, every server suite passes on MariaDB 11.4.13: `mysql_connect` 6, `mysql_codec` 3, `mysql_cancel` 4, `mysql_query` 14, `mysql_explorer` 4, `mysql_logs` 1 and `mysql_network` 4. The app e2e passes 57 of 58 on both servers; the one skip is the history guard protecting the owner's entries. **MariaDB 11.4 LTS is advertised; earlier versions aren't tested.**
- **Differences found**, all server behaviour that the app passes through honestly:
  - `JSON` is `LONGTEXT` with a check, so it arrives as `text` and keeps the stored literal (`2.50`, where MySQL normalises to `2.5`).
  - A killed `SLEEP` fails with 1317 instead of returning 1. The executor already counts both as `cancelled` once KILL is confirmed (D008).
  - `information_schema` column types keep integer display widths (`int(11)`).
  - The implicit default of a nullable column reads as the expression `'NULL'`, not SQL NULL.
  - `KILL CONNECTION` reaches the client as 1927, already classified `outcome_unknown` mid-statement (D018).
  - Recursive CTEs are capped at `max_recursive_iterations` (1000), and the `SET_VAR` hint isn't supported.
  - The server version reads `11.4.13-MariaDB-…`.
- **Test changes:**
  - Dialect-aware expectations only where the server differs (codec JSON, killed `SLEEP`, version, column widths, the default expression); no MySQL assertion was weakened.
  - Row generators in `mysql_query`, `mysql_network` and `/dev/e2e` now use cross joins of a 0–9 derived table instead of recursive CTEs with `SET_VAR`, so the same SQL runs on both servers.

## 2026-10-22 · D034 · Pin Vite 8.3.5 under @angular/build (npm audit)
- **Problem (open since B01):** `@angular/build` 22.2.x pins `vite` exactly at 8.3.0, which is in the high-severity range 8.3.0–8.3.2 (dev-server issues: cross-origin script execution through custom middleware, files outside `server.fs.allow`, `launch-editor` escaping). The packaged app doesn't ship Vite; the exposure is the developer's dev server. `npm audit fix` offered only a breaking downgrade to `@angular/build` 22.1.9, and 22.2.4 still pins 8.3.0.
- **Decision:** update `@angular/build`/`@angular/cli` to 22.2.4 (patch) and add `"overrides": {"vite": "8.3.5"}` to `package.json`, a patch release outside the advisory range. `npm audit` now reports 0 vulnerabilities. Checked: production build, the 169 unit tests, lint, typecheck, `ng serve` (serves the app) and the release app's smoke run (9/9).
- **Remove the override** once `@angular/build` itself depends on a fixed Vite; a later Angular update that pins a newer Vite would otherwise be held back by it.

## 2026-10-22 · D035 · Multiple result sets (B24)
- `QueryResults` keeps `sets` (one entry per result set that has columns) and renders one `ResultsGrid` per set (`viewChildren`). The sink's `setColumns` adds a set, shows it (the newest while streaming), waits for its grid to render and routes that set's rows to it. A set without columns (the OK packet ending a `CALL`) adds nothing. A new run clears the sets. The row/byte cap still counts across the whole query in Rust (D024); this only changes where the rows go.
- With two or more sets, an ARIA tablist "Result 1 · Result 2 …" sits in the result toolbar (Left/Right/Home/End, automatic activation). Hidden grids stay mounted, so switching is instant and selection is kept per set. "N rows loaded in result K", copy and "Export loaded rows (CSV)…" act on the shown set. Query info still lists every set with its summary. `ResultsGrid.loaded` is now a signal for the label. This replaces D024's "the grid shows the last set" notice.
- **Seed:** `04_procedures.sql` adds `two_sets()` (two SELECTs) and grants `EXECUTE` to `qaps_e2e`. On an existing volume it's applied with `docker compose exec`.
- **Tests:** a shell spec (two sets plus the OK packet → 2 grids, a switcher, arrow keys, export of the shown set) and an e2e on MySQL and MariaDB (`CALL two_sets()` → 3 column messages, 2 with columns, 3 rows).

## 2026-10-23 · D036 · Visual tour for the real window (B25)
- **Why:** visual checks had only ever been done in the browser preview (D027 got through that way), and the terminal can't click or type in the app (no Accessibility permission). The tour drives the real shell from inside instead.
- **Page:** `/dev/tour` (dev-only, `ipc-bench` builds; autorun `QAPS_UI_TOUR=1`) renders `<app-workspace-shell>` and walks it: it creates a "tour <ts>" profile (staging, then production + protected), types through the CodeMirror `EditorView` and clicks the real buttons, tabs and dialogs. Steps wait on store state (`QueryRunsStore` phases), never on fixed sleeps alone. In `finally` it deletes the profile and its history entries and restores the theme and result limits. Its report lists each shot and whether it was acknowledged.
- **Handshake:** the `tour_shot(name)` command (ipc-bench only) prints `shot:<name>` on stderr and waits up to 20 s for `<name>.done` in `QAPS_TOUR_DIR`. `dev/tour/run-tour.sh` reads the app's stderr, captures the window's screen rectangle with `screencapture -R` and acknowledges the shot.
- **Lessons while building it:**
  - `always_on_top` (D032) puts the window on a floating layer that `screencapture -l` can't capture; the window's rectangle works because the window is on top.
  - A stalled reader blocks the app on its full stderr pipe, and with it the watchdog, so every capture step has a hard `alarm` limit and the window helper is compiled once (`swiftc`).
  - A locked screen yields no pixels; the script checks `CGSSessionScreenIsLocked` and exits 3 with a message.
- **Status:** the tour ran all 13 states with every step acknowledged and cleanup done, but the screen was locked during the session, so no screenshots exist yet. The next step is one run on an unlocked screen and a review.

## 2026-10-23 · D037 · Open-transaction awareness (B26)
- **Backend:** after every statement on a session that stays usable, the executor sends `transaction{open}` before `ended`, from the server's own `SERVER_STATUS_IN_TRANS` flag in the last OK packet (`Conn::last_ok_packet().status_flags()`). Nothing in the SQL is parsed. A successful statement's final OK packet already carries the flag. After a failure or a cancel there's no fresh OK packet, and a deadlock (1213) rolls the transaction back, so a no-op `DO 0` re-reads it. No report is sent when the session is being discarded. The order is now `resultEnd`* → `schemaChanged`? → `warnings`? → `transaction` → `ended` (amends D022). It covers `BEGIN`/`START TRANSACTION`, `COMMIT`/`ROLLBACK`, failures inside a transaction and `autocommit = 0` (InnoDB opens one at the first read). Tested on MySQL 8.4 and MariaDB 11.4.
- **Frontend:**
  - `QueryTab.inTransaction` follows the reports, and is reset when the session is discarded, rebound or reconnected.
  - The toolbar shows a "Transaction open" badge (alert icon + text, danger colour, 4.5:1 on `surface-2`). The shell announces "Transaction open" / "Transaction ended" once per change on the current tab.
  - Closing the tab or switching its connection while a transaction is open asks first ("… roll back"), since closing the session makes MySQL roll back uncommitted work; cancelling keeps the select on the current connection.
  - Reconnect is offered only after the session is already gone, so nothing is left to lose there. Instead, a run that discards the session while a transaction was open says the uncommitted changes are rolled back unless that statement was the COMMIT and it completed. That stays honest for `outcome_unknown`.
- **Tests:** `mysql_query::each_statement_reports_whether_a_transaction_is_open` (both servers), the two protocol-order assertions updated, a shell spec (badge, close confirmation, COMMIT clears) and an e2e step on both servers (`[true, true, true, false]` for BEGIN, a read, a failure, ROLLBACK).
- **First review (2026-10-23):** 14 screenshots of the real window, taken once the screen was unlocked; `QAPS_TOUR_ALLOW_LOCKED=1` runs the checks without pictures. It found and fixed:
  - **The workspace grew wider than the window** when the editor held a long single-line statement: `.shell` is a grid with an implicit `auto` column, which takes its content's min-content width. That pushed the toolbar's state/clock, the Export button and the truncation banner off-screen. Fixed with `grid-template-columns: minmax(0, 1fr)`.
  - **The header and status bar followed the explorer's active connection, not the current tab's.** A tab bound to a connection showed "No connection" / "Not connected" while its session was open, and the header's Production warning could miss a production tab. Now both use the tab's own connection and session first (connecting / connected facts / disconnected), then the explorer's.
  - **Sidebar environment badges were clipped** ("PRODUCTI…") behind long names. The name now gives way (details first), and hidden row actions use `display: none` instead of `opacity: 0`, so they take no room until hover or focus.
  - "Statement succeeded in 0 s" now reads "in 1 ms" (milliseconds under a second); the error icon in Messages had no gap before the time.
  - Killed tours had left `tour …` profiles behind; the tour now sweeps its own leftovers at the start and the end.

## 2026-10-23 · D038 · Quit safely (B27)
- **Hold in Rust, decide in the page.** `WindowEvent::CloseRequested` (close button, ⌘W) and `RunEvent::ExitRequested { code: None }` are held (`quit::hold`). The page gets `quit-requested{id}`, acknowledges at once (`quit_ack`), and ends with `app_quit(quit)`. If it doesn't acknowledge within 2 s (hung or crashed page), the app quits anyway, so a broken page never traps the user. A second request while one is pending is ignored. No new WebView permission was needed (the JS `onCloseRequested` path would have required `core:window:allow-destroy`).
- **macOS Quit:** the default menu's predefined Quit calls `terminate:` directly; the real app showed it exiting without any `ExitRequested`. `install_quit_menu` replaces it with our own "Quit QAPS" (⌘Q), handled by `on_menu_event` → `hold`. The OS's own quit event (logout, shutdown, `quit app` Apple Events) still ends the app, deliberately.
- **Explicit exits pass:** `app.exit(n)` emits `ExitRequested { code: Some(n) }`, and the window closes that follow would have been held too: the page answered and `app_quit` then exited with 0, which would have turned a failing smoke run into a pass. `quit::exiting` now marks the guard confirmed on any explicit-code exit. Checked: an unwritable smoke report still exits 2, a normal one 0.
- **Page:** `quitRisks()` lists unsaved tabs (dirty), running statements (Rust stops them when the connection closes, and a write's outcome is then unknown) and open transactions (B26: rolled back). With none, the page answers `app_quit(true)` at once. Otherwise `QuitDialog` offers Cancel (focused first), "Quit without saving" / "Quit" (danger), and "Save drafts and quit", which saves every dirty tab and stays open with the error if one fails.
- **Logs:** the non-blocking writer is flushed on `RunEvent::Exit` (`LogGuard::flush`); the process exits without destructors, which had lost the last lines, including the quit itself.
- **Verified in the real app** (tour checks): the app menu holds `custom:Quit QAPS` and no predefined Quit; a close request with an unsaved tab shows the dialog naming the tab; Cancel keeps the app running past the 2 s valve. Plus 4 dialog specs.


## 2026-10-23 · D039 · Run to CSV file (B28)
- **Flow:** "Run to CSV file…" (toolbar, `Mod+Shift+Enter`) checks the statement, then shows the save dialog (in Rust, `export_csv_begin`, now titled "Save as CSV" for both exports), then asks the protected-profile confirmation, then runs once. Cancelling the dialog runs nothing and opens no session. `query_start(exportId)` takes the open export over after the confirmation check, so a refused run leaves it to the caller, which always calls `export_finish(false)` afterwards (a no-op once the run took it).
- **Backend:** `ChannelSink::with_file` writes rows as CSV (`export::csv_row`/`csv_header`, same rules as `copy-export.ts`, checked against the shared `csv-vectors.json` on both sides) instead of sending batches. The result cap doesn't apply; values are decoded in full (`decode_row_full`: binary as complete hex, not the 32-byte preview). Each result set with columns gets its header, sets separated by an empty line. `exportProgress{rows, bytes}` every 10,000 rows. The file is renamed into place only when the statement succeeded and every write did; otherwise the partial file is removed. `ended.export` says which (`fileName`, `rows`, `bytes`, `committed`, `error`). A write error stops writing but keeps reading, so the statement's own outcome still counts.
- **Frontend:** `QueryRun.toFile`/`export`; the grid is cleared and stays empty, the results view shows "Writing rows to x.csv… N so far.", Stop works as for any run. Messages say "N rows written to x.csv", or "No file was saved: the partial x.csv was removed." (an error when writing failed). History records the run like any other.
- **Tests:** `mysql_query` (100k rows past a 1,000-row cap, exact lines incl. 300-byte binary; Stop and a SQL error leave no file, an existing target untouched), shell and state specs, e2e (codec file identical to the loaded-rows export, 1M rows, Stop, protected refusal, history).

## 2026-10-23 · D040 · Table preview from the schema tree (B29)
- **Where it runs:** always in a **new** tab bound to the table's connection, with the tab's schema set to the table's (the session opens in it), so the tab the user was editing never loses its text or results. A new unsaved tab, like History's "Open in new tab"; closing it asks as for any unsaved tab.
- **What runs:** `SELECT * FROM \`schema\`.\`table\` LIMIT 1000`, names quoted with doubled backticks, through the shell's normal `run()`: statement check, protected-profile confirmation (a preview of a production table still asks), history. 1,000 stays below the result cap. Views are previewed the same way.
- **Input:** double-click on a table or view row; on the keyboard, Enter (WAI-ARIA's default action) previews a table, while Space and Right/Left keep expanding and collapsing, so columns stay reachable. A double-click's two clicks toggle the row twice, leaving it as it was.

## 2026-10-23 · D041 · Grid performance pass on Linux
- **Audit:** already in place were zoneless change detection, row and column virtualisation, rows kept out of Angular state (straight into one `applyTransaction` per frame), and credit backpressure. Gaps: five components without `OnPush`, a run-state update per batch, and no Linux measurement.
- **WebKitGTK DMABUF renderer:** on the owner's Linux machine (Intel, Wayland) it made grid scrolling ~35–40 fps; with `WEBKIT_DISABLE_DMABUF_RENDERER=1` smooth scrolling is at 60 fps (BENCHMARKS). The crate forbids `unsafe`, so `std::env::set_var` isn't available: on Linux `main` re-`exec`s itself with the variable set when it's absent (same PID, arguments and environment). A value the user set is respected, so `WEBKIT_DISABLE_DMABUF_RENDERER=0` keeps DMABUF. Checked: the running app's environment, the `0` opt-out, smoke exit codes 0 and 2. Measured on one GPU only. If another machine turns out slower or blank without DMABUF, `=0` is the escape hatch, and the default can be revisited.
- **`rowBuffer` 5** (default 10): fling and jumps 44 → 35 ms, smooth unchanged.
- **OnPush on every component** (`ResultsGrid`, `App`, `SqlEditor`, the two dev pages), now the rule for new ones.
- **Row counter once per frame:** `QueryRunsStore` applied every batch to the run state, so every `runs()` reader (tab badges, status, toolbar, each results view) recomputed per batch. The counter is now applied once per frame (rAF + 250 ms fallback for hidden windows), and any other stream message flushes it first, so order and the final count are exact.
- **Not done:** the checkbox column costs ~11 ms per full redraw in fling and jumps (44 vs 33 ms medians, both with `rowBuffer` 10). Dropping checkboxes for click/Shift/Ctrl selection only would be a UX change for the owner to decide. No `field` accessors instead of `valueGetter`, custom renderers or workers: formatting is a constant-time switch and isn't where frames go.

## 2026-10-23 · D042 · State management: signal stores, no NgRx
- **As built:** six root-provided signal stores, one per domain (`QueryTabsStore`, `QueryRunsStore`, `ConnectionsStore`, `ExplorerStore`, `HistoryStore`, `PreferencesStore`). Components read signals and `computed`s, all `OnPush` under zoneless change detection. Query execution, the one complex, safety-critical state, is a pure reducer with typed events (`query-state.ts`, the UX_SPEC §3 machine), unit-tested on its own.
- **No NgRx** (asked by the owner): the reducer pattern is already there where it matters. A global store's per-update work (actions, immutable copies, selectors, DevTools serialisation) works against the hot path, which keeps rows out of state and updates run state once per frame (D041). The real state (sessions, running queries, history, profiles) is owned by Rust, so effects and caching would solve problems the app doesn't have. The cost is bundle size, boilerplate, and rewriting tested code for no measured gain.
- **Revisit when** several features share and mutate the same state across stores and ordering bugs appear, or app-wide undo or time-travel debugging is required. Then try `@ngrx/signals` (SignalStore) first, which is close to these stores.

## 2026-10-23 · D043 · Activity bar (B30)
- Owner request: the sidebar toggle out of the header, and a fixed left bar with Settings. Chosen with the owner: VS Code style, where the bar's view icons (Connections, History) replace the sidebar's "Sidebar views" tab strip, the shown view's icon hides the sidebar and another shows it. Shortcuts and Settings go at the bottom. The header stays slim (brand and the connection badge), since UX_SPEC keeps the Production label always visible there.
- `ActivityBar` is presentational (inputs view/collapsed, outputs); the shell's `activateView` decides. `sidebarView` stays in memory (not persisted), as before.
- Accessibility: a vertical `toolbar` with a roving tab stop rather than ARIA tabs, because one of its actions hides the panel, which tabs can't express. View buttons carry `aria-pressed` (false for both while the sidebar is hidden) and `aria-controls="sidebar"`. The `<nav>` is labelled by the shown view. The bar is its own F6 region, after the header.

## 2026-10-23 · D044 · Query toolbar guides connection → schema → Run (B31)
- **Problem (owner):** Run was disabled without a connection, and the only reason was a tooltip on a disabled button, which webviews often don't show. The Schema dropdown was sometimes empty: the list loaded on the select's focus/mousedown, so the native popup opened with only "Default" and didn't refresh. A metadata connection still opening, or a password not saved for the session, failed silently.
- **Chosen with the owner:** Run stays **enabled** without a connection and leads to the connection select (focus, plus `showPicker()` where the webview supports it, plus an announcement). It does not post a Messages error. The empty choice reads "Choose a connection…" and has an accent outline. A muted hint "Add a connection in the sidebar" shows only when there are no profiles (the owner dropped "Choose a connection to run this tab": the outline is enough). The button order is unchanged. Connection and schema now sit together after a separator, and the transaction badge comes after them.
- **Schemas:** loaded by an effect when the tab's profile (or its metadata connection status) changes, so the list is there before the select opens. `ensureSchemas` skips a list already loading and re-checks after opening, so it never double-loads. The select shows "Loading schemas…" while loading. A failure shows an alert button, and a rejected password is asked for before retrying. Failures are never retried automatically. The empty schema choice names the fallback: "Default (x)" from the profile, or "Server default".
- **New tabs** start on the active profile, else the current tab's, else the only profile. Protected profiles still confirm every run.

## 2026-10-23 · D045 · Icons: Lucide, bigger
- **Owner:** the icons were barely readable, and the Edit connection gear read as a sun. The hand-drawn set (D014) went down to 11–13 px, on a 1.8 stroke.
- **Chosen:** [Lucide](https://lucide.dev) (`lucide`, ISC, no dependencies, pinned to 1.53.0). It has the same 24-unit stroke style, so nothing else needs restyling. `Icon` keeps its API and names (`app-icon name=…`): each name maps to a Lucide icon imported by name, so tree-shaking keeps only the ones used, and `createElement` builds the SVG. Edit connection uses a new `pencil` name; the gear stays on Settings. Lucide's licence notice goes into the production build's `3rdpartylicenses.txt`.
- **Sizes:** inline icons 16 px (they were 11–14), stroke 2. Activity bar 20 px. Schema-tree action buttons 24 px (they were 20) and the twisty 16 px.
- Checked in the browser preview (UI gallery and workspace). Not checked in the Tauri window.

## 2026-10-23 · D046 · Explicit connect/disconnect in the sidebar
- **Owner:** clicking a profile's name or icon must not connect. There should be an explicit connect/disconnect control, and a green dot when the connection is live.
- **Built:**
  - Each profile row ends with a plug button that is always visible: Lucide `plug` with "Connect x", or `unplug` in the success colour with "Disconnect x". It is disabled while connecting. It replaces the hover-only power button.
  - A disconnected profile is not expandable. Click, Space and ArrowRight do nothing on it. Enter, the tree's default action, connects it, so keyboard users don't need the button (tree buttons are `tabindex=-1`). A connected profile expands and collapses as before.
  - A live connection shows an 8 px dot on the database icon, using the new `--success` token (`#2e8540` light, `#5fcf75` dark, ≥3:1 on the sidebar). The plug state and a visually hidden ", connected" make sure colour is never the only signal.
- Checked in the browser preview (UI gallery tree). Frontend 193/193.

## 2026-10-25 · D047 · Table tab: Data | Structure, changes as ALTER in the editor (B32)
- **Problem (owner):** a first attempt put a table "workspace" inside a query tab: five sub-tabs, inline forms that generated ALTER, a "Load data" step and the query toolbar still shown. The layout broke (the columns drew over the results), and the generated SQL was wrong (`DEFAULT new` unquoted; Edit rebuilt a column from type/null/default and dropped its `COMMENT`, charset and `ON UPDATE`). The owner wants one obvious way to do each thing and no confusion between table tabs and SQL tabs.
- **Chosen with the owner:**
  - A table tab is its own kind of tab (table icon): a bar with `schema.table`, Data | Structure and Refresh, and no Connection/Schema/Run toolbar or editor. One per table; double-click or Enter in the tree selects it if open, else opens it on Data with the first 1,000 rows (B29 behaviour kept).
  - Structure is read-only: columns, indexes, outgoing foreign keys, `CREATE TABLE`. Add/Edit/Drop open the ALTER in a new **SQL tab**, run with Run like any statement (protected-profile confirmation, no retries, `outcome_unknown` unchanged). Edit is `MODIFY COLUMN` + the column's line from `SHOW CREATE TABLE`, so nothing is lost; renaming is the user's edit to `CHANGE`.
  - **Why no forms:** a column definition has many parts (charset, generated, `ON UPDATE`, invisible, SRID…); a form that covers them all is a visual designer, which stays a non-goal. The editor already runs SQL safely, so it is the only place that does.
- Views open the same tab, with Data and their columns only. Table tabs are not drafts and are not restored after a reload or restart. Reverse foreign keys are not listed.
- Backend kept from the first attempt: `explorer_table_details` on the metadata session (bounded `information_schema` reads plus `SHOW CREATE TABLE`).

## 2026-10-26 · D048 · Double-click connects a profile
- **Owner:** double-clicking a connection in the sidebar tree should connect it.
- **Built:** double-click now does what Enter already did (D046): it connects a disconnected profile, and the profile expands. A single click still only selects. Double-clicking a connected profile does nothing, so it never disconnects. Double-clicking the plug button does not bubble up to the row, so a fast double-click on the button doesn't connect it a second time.
- **Follow-up:** double-clicking a row with no action of its own (a connected profile, a schema, or a Tables/Views group) expands or collapses it, the same as its chevron. A double-click on the chevron itself does not bubble up to the row.

## 2026-10-26 · D049 · Completion without a schema; an unbound tab adopts the sidebar connection
- **Owner:** completion should help even when the tab has no schema or no connection, without hurting performance.
- **Built:**
  - A query tab with no connection binds to the profile you connect, or pick, in the sidebar. This happens only when the active connection changes. A tab that already has a connection is never rebound, so a switch between, say, LOCAL and PROD stays explicit. A tab you deliberately unbind stays unbound.
  - With no tab schema (and no profile default), table completion offers `schema.table` for every loaded non-system schema. It inserts the qualified name and leaves the tab's schema unchanged. With a tab schema, other schemas' cached tables are also offered, qualified and ranked lower. The list is capped at 2,000 entries.
  - The only metadata I/O completion causes is one background load of table lists per profile. It is the same load the tree filter runs, and keywords show while it runs. Columns are only read for known tables and then cached. Nothing is read per keystroke.
  - Right after `FROM`/`JOIN`/`UPDATE`/`INTO`/`TABLE` (or a comma in that list), completion offers tables and schemas, not columns. Views are labelled `view`. Columns show their type (`orders · int`). Names that aren't plain identifiers are inserted backticked. Reserved words are not quoted yet.
- Checked in Chrome against a mocked backend: auto-bind, qualified tables, backtick insertion, column types, and no I/O while typing. Frontend 208/208.

## 2026-10-26 · D050 · Completion: refresh after DDL, `*` expansion, INSERT columns, JOIN conditions from foreign keys
- **Owner:** keep improving completion without hurting performance.
- **Built:**
  - **Ranking and quoting.** Tables are labelled by their own name, so typing matches as a prefix. A table from another schema is still inserted qualified (D049). Where a table name goes, tables outrank keywords. MySQL reserved words are backticked. Columns show type, nullability, key and default in the info panel.
  - **Statement scope.** Aliases and referenced tables come from the statement under the cursor only, split on `;` outside quotes and comments.
  - **Refresh after DDL.** When a `CREATE`/`DROP`/`ALTER`/`RENAME`/`TRUNCATE` succeeds (leading comments skipped), the profile's cached tables, columns and details are dropped. Schemas open in the tree reload at once; everything else reloads when completion next needs it. Failed DDL and other statements change nothing.
  - **`*` expansion.** After `SELECT [DISTINCT] *`, `, *` or `alias.*`, one option ("Expand …") replaces it with the referenced tables' columns, alias-prefixed when there are several tables. There's no option if any table is unknown, and none for a multiplication.
  - **INSERT column lists.** Inside `INSERT|REPLACE [IGNORE] INTO t (…`, completion offers the columns not listed yet. When the list is empty it also offers an "All columns + VALUES" snippet, which reuses an auto-closed `)` and leaves out `auto_increment`/generated columns.
  - **JOIN conditions.** At `JOIN … ON ` (or `AND `), completion suggests `a.col = b.ref` for each foreign key between the joined table and an earlier one, in either direction, joining multi-column keys with `AND`.
- **Cost:** a table's details (`explorer_table_details`) are read once, only when a JOIN reaches `ON`, and cached until a DDL or a disconnect. Nothing is read per keystroke.
- Checked in Chrome against a mocked backend: ranking, `` `order` `` quoting, info panel, FK join, `c.*` expansion, the INSERT snippet, and one metadata read per table. The DDL refresh is covered by unit tests only. Frontend 220/220.

## 2026-12-16 · D051 · Public release on GitHub
- **Why:** the MVP is feature-complete (M1–M3 and the post-MVP batches), so the project goes public with a first release, `v0.1.0`: a README for users, with screenshots, and installable packages for every OS. The repository is renamed from `treshold-sql` to `qaps` to match the product. No feature changes.
- **License: MIT**: permissive and short, so the app is easy to package, fork and reuse. `LICENSE` at the root; also declared in `Cargo.toml`, `package.json` and `bundle.license` (the `.deb`/`.rpm` metadata). No `bundle.licenseFile`: Tauri turns it into an EULA the `.dmg` asks to accept on open (the CI install smoke failed at `hdiutil attach`) and a license page in the Windows installers.
- **Docs layout:** the root `README.md` is the public page (features, screenshots, download, build). The former project brief is now `docs/README.md` and `PROGRESS.md` moved to `docs/`. The working notes (specs, decisions, progress log) stay in the repository: they show how the project is built. The logo concepts in `design/logo/concepts/` (still titled "Threshold SQL") left the tree; git history keeps them and D017 still describes the choice.
- **Screenshots:** the tour has a `readme` set (`QAPS_UI_TOUR=set=readme`) that drives the real window against an invented `shop` schema (`dev/demo/shop.sql`, read-only `analyst` user). `dev/tour/readme-shots.sh` loads it and runs the app with a throwaway `HOME` (`QAPS_TOUR_HOME`), so the owner's own profiles never show up, then writes 1600 px PNGs to `docs/screenshots/`.
- **Releases:** pushing a tag `v*` runs the full CI; when every install smoke test passes, a `release` job attaches all packages plus `SHA256SUMS.txt` to a **draft** GitHub release. Notes are written and the draft published by hand (steps in `docs/README.md`). Builds remain unsigned (D030).
- **Images through `mirror.gcr.io`:** on release day Docker Hub refused the GitHub runners' pulls (`toomanyrequests: too many failed login attempts`) for over half an hour. The compose file and the rpm smoke now pull the official MySQL, MariaDB and Fedora images through Google's public Docker Hub cache, which needs no login and has no pull limit.
- **Name:** QAPS is used publicly from here on. The availability and trademark check (BRAND §10) stays with the owner.
