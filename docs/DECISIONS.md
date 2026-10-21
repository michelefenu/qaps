# Decision log

Newest last. Format: date · ID · decision · reason · consequences. The baseline stack decisions are in [README](../README.md#decisions-at-a-glance) and [TECHNICAL_ARCHITECTURE](TECHNICAL_ARCHITECTURE.md); this log records changes and spike outcomes.

## 2026-10-21 · D001 · Cross-platform MVP
- **Decision:** Target Linux, macOS and Windows in the MVP. Linux stays the primary dev/test target.
- **Reason:** Product owner's request.
- **Consequences:** CI uses a 3-OS matrix. The webview spikes cover WebKitGTK, WKWebView and WebView2. The keyring adapter covers Secret Service, Keychain and Credential Manager. Packaging produces deb/AppImage/rpm, dmg and msi/NSIS. Signing and notarisation need a decision in B20. Docs updated to match.

## 2026-10-21 · D002 · Repo layout
- **Decision:** The app lives at the repo root (`src/`, `src-tauri/`, `docs/`), and the original `cairn-mvp/` folder was removed.
- **Reason:** Product owner's request; the layout follows TECHNICAL_ARCHITECTURE §3.

## 2026-10-21 · D003 · Work organisation
- **Decision:** Work is split into session-sized batches (B00–B20) in [WORK_PLAN](WORK_PLAN.md), with status tracked in [PROGRESS](../PROGRESS.md). Each finished batch gets one commit.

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
  - The bundle identifier is `it.associazioneproxy.cairn`. It can be changed until the first public release.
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
  - `build`: runs after the other two and does an unsigned `tauri build --ci`. It uploads `cairn-linux` (deb, AppImage, rpm), `cairn-macos` (dmg) and `cairn-windows` (msi, NSIS) with 14-day retention.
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
  - The bench tooling sits behind the `ipc-bench` cargo feature: the synthetic generator, `ipc_bench_*` commands, a `sysinfo` RSS sampler, `CAIRN_IPC_BENCH` autorun and `CAIRN_IPC_BENCH_OUT`. Release bundles don't enable it. The Angular page lives at the lazy route `/dev/ipc-bench`. CI clippy and tests now use `--all-features`. `.github/workflows/ipc-bench.yml` is manual (`workflow_dispatch`) and covers all three OSes.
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
  - Synthetic key events confirm the keymap wiring on macOS. **Whether the OS or webview intercepts these keys has to be checked by hand on each OS** with `/dev/editor-grid` (`CAIRN_GRID_BENCH="auto=0"`): any key that never appears in the page's log is intercepted. Tauri's default macOS menu uses Cmd+Q/W/H/M/C/V/X/A/Z, so none of these collide.
- **Findings:**
  - With a fast async consumer the WebView's RSS settles higher, around 786 MiB at 450k rows/s with 1 ms async work per batch. It is stable from 2M to 6M rows, so it is garbage-collector headroom under a very high allocation rate, not a leak. Without async work it stays around 300 MiB. B15's memory budget should be set with this in mind.
  - `npm audit` flags `vite` 8.3.0–8.3.2 (dev server, through `@angular/build`). It doesn't ship; tracked in PROGRESS.
