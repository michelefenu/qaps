# Benchmarks

The numbers here are targets, not promises (PRODUCT_SPEC §6). Every measurement should name the reference machine, the OS/webview, the build type (dev or release), the date and the commit.

## Reference machines
| ID | OS / version | Webview | CPU | RAM | Notes |
|---|---|---|---|---|---|
| gh-linux | Ubuntu 22.04 (GitHub `ubuntu-22.04` runner), xvfb, no GPU | WebKitGTK 2.x (UA Safari 605.1.15) | 4 vCPU (hosted) | 16 GiB | CI VM, software rendering, about 20 fps rAF |
| mac-m5 | macOS 26.6.2 | WKWebView | Apple M5 Pro | 24 GiB | MySQL 8.4 in Colima (2 vCPU, 4 GiB), loopback |
| gh-windows | Windows Server (GitHub `windows-latest`) | WebView2 / Edge 155 | 4 vCPU (hosted) | 16 GiB | CI VM, no GPU, ~64 Hz timer (15.6 ms frames) |
| gh-macos | macOS (GitHub `macos-latest`, arm64) | WKWebView | 3 vCPU (hosted) | 7 GiB | CI VM |

## IPC batch throughput (B05)
| Machine | Rows | Batch size / credits | Rows/s | Peak memory (backend / webview) | Date · commit |
|---|---|---|---|---|---|
| mac-m5 | 50k × 10 cols | 100 rows / 64 KiB / 4 | 279k (275–287k) | 101 / 115 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 cols | 100 / 64 KiB / 4 | 316k (313–317k), 141 MiB/s | 102 / 248 MiB | 2026-10-21 · B05 |
| mac-m5 | 2M × 10 cols | 100 / 64 KiB / 4 | 322k (321–324k) | 102 / 284 MiB (Q2 252, Q4 263) | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | 100 / 64 KiB / **1** | 205k | 101 / 234 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | 100 / 64 KiB / **2** | 315k | 102 / 253 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | 100 / 64 KiB / **8** | 313k | 102 / 269 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | 100 / 64 KiB / **16** | 317k | 102 / 297 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | **50** / 64 KiB / 4 | 197k | 102 / 238 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | **250 / 256 KiB** / 4 | 511k | 102 / 292 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10 | **1000 / 1 MiB** / 4 | 751k | 105 / 359 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × **40 cols** (955 MiB JSON) | 100 / 64 KiB / 4 | 87k, 167 MiB/s | 102 / 284 MiB | 2026-10-21 · B05 |
| mac-m5 | 100k × 10, text ≤ 20,000 chars (capped at 8 KiB) | 100 / 64 KiB / 4 | 42k, 278 MiB/s | 102 / 253 MiB | 2026-10-21 · B05 |
| mac-m5 | 500k × 10, 1 ms simulated render per batch | 100 / 64 KiB / 4 | 67k | 102 / 211 MiB (Q2 170, Q4 194) | 2026-10-21 · B05 |
| gh-linux | 500k × 10 | 100 / 64 KiB / 16 | 41k (40–42k) | 154 / 397 MiB (Q2 375–388, Q4 383–390) | 2026-10-22 · run 39738205435 |
| gh-windows | 500k × 10 | 100 / 64 KiB / 16 | 17.4k (16.7–17.6k) | 35 / 404 MiB (Q2 366–375, Q4 357–392), 6 WebView2 processes | 2026-10-22 · run 39742776682 |
| gh-macos | 500k × 10 | 100 / 64 KiB / 16 | 173k (154–175k) | 97 / 272 MiB (Q2 178–223, Q4 229–271) | 2026-10-22 · run 39735249318 |

Method: release build with `--features ipc-bench`, run as `THRESHOLD_IPC_BENCH="<query>" src-tauri/target/release/threshold-sql`. The synthetic generator needs no DB. The page touches every cell, keeps no rows, and acks after each batch. Rows/s is wall time on the page, from `ipc_bench_start` to `finished`; the figure is the median of 3 runs (range in brackets). Memory is RSS sampled every 100 ms in the backend. The macOS WebView figure is the `WebContent` process started after the app, so it includes WebKit's baseline (~90 MiB). Q2 and Q4 are the average RSS over the second and the last quarter of the run; similar values mean no growth with rows streamed.

## Grid render and scroll, 50k rows (B06, B15)
| Machine | Rows × cols | Time to first rows | Scroll smoothness | Memory | Date · commit |
|---|---|---|---|---|---|
| mac-m5 | 50k × 10, credits 4 | 34–38 ms | 2.1 s to all rows. Smooth p95 18 / p99 18 / max 25 ms, 0 jank frames out of 300 | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, credits 8 | 30–35 ms | 1.08 s to all rows. Smooth 0 jank | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, **credits 16 (default)** | 29–40 ms | 0.56 s to all rows. Smooth p95 17–19 / p99 18–19 / max 20 ms, 0 jank. Fling p99 31–34 / max 49 ms, 2–4 jank out of 200. Jumps p95 18–19 / max 42–50 ms, 1–2 jank out of 100 | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, credits 16, B15 grid (cell styles + tooltips) | 95–101 ms | 0.62–0.63 s to all rows. Smooth p99 18–19 / max 25–42 ms, 0–1 jank. Fling p99 18–19 ms, 0 jank. Jumps p99 19 ms, 0 jank | — | 2026-10-22 · B15 |
| mac-m5 | 50k × 10, credits 16, B15 grid + **row checkboxes** (query results config) | 111–114 ms | 0.64 s to all rows. Smooth p99 19 / max 24–36 ms, 0–1 jank. Fling and jumps p99 18–19 ms, 0 jank | — | 2026-10-22 · B15 |
| mac-m5 | 50k × 10, credits 16, B15 code without `CellStyleModule`/`TooltipModule` (2 runs) | 85 ms | 0.61 s to all rows | — | 2026-10-22 · B15 |
| mac-m5 | 50k × 10, credits 16, **B06 commit rebuilt** (side by side) | 34–39 ms | 0.56–0.57 s to all rows | — | 2026-10-22 · 68ed053 |
| mac-m5 | 50k × 10, credits 16, **HEAD**, window kept in front | 36–41 ms | 0.56–0.57 s to all rows | — | 2026-10-22 · 8e7fa73 |
| mac-m5 | 50k × 10, credits 32 | 34–41 ms | 0.30 s to all rows. Smooth 0 jank | — | 2026-10-21 · B06 |
| mac-m5 | 50k × **40**, credits 16 | 32–39 ms | 1.48 s to all rows. Smooth 0 jank, fling p99 35 ms | — | 2026-10-21 · B06 |
| mac-m5 | **200k** × 10, credits 16 | 32–40 ms | 2.14 s to all rows. Smooth 0–1 jank, fling p99 32 ms | — | 2026-10-21 · B06 |
| mac-m5, screen locked (no rAF) | 50k × 10, credits 4 / 16 | 525 ms | 30.1 s / 9.0 s to all rows, via the 250 ms flush fallback. No stall | — | 2026-10-21 · B06 |
| gh-linux (xvfb, ~20 fps) | 50k × 10, credits 16 | 222–594 ms | 2.4–3.1 s to all rows. Frames median 49 ms: smooth p99 58–61 ms, 0–1 jank. Fling p99 ~100 ms, 3–4 jank. Typing p99 49–65 ms, 12–15 jank out of 200 | — | 2026-10-22 · run 39735253537 |
| gh-windows | 50k × 10, credits 16 | 69–99 ms | 2.1–3.7 s to all rows. Frames median 15.6 ms: smooth p95 15.7–31 / max 31–47 ms, 9–26 jank out of 300. Fling max 47–63 ms. **Typing p99 15.7 ms, 0 jank** | — | 2026-10-22 · run 39742782389 |
| gh-macos | 50k × 10, credits 16 | 255–309 ms | 0.9–1.0 s to all rows. Smooth p99 19–30 ms, 0–3 jank. Fling p99 42–73 ms. Typing p99 20 ms | — | 2026-10-22 · run 39735253537 |

B15 note, resolved 2026-10-22: time to first rows read 85–114 ms in B15 against 29–40 ms in B06. A side-by-side rebuild of the B06 commit (`68ed053`) and HEAD (`8e7fa73`), alternating, 3 runs each, measured B06 **34–39 ms** and HEAD **36–41 ms** to first rows (558–571 ms to all 50k rows for both). There is no regression. The B15 runs were taken while the window could be occluded: WebKit throttles timers and frames in a hidden window, and autoruns are kept in front only since B22 (D032). The style modules' ~10–15 ms in the third row above is within that noise.

CI runner numbers come from shared VMs without a GPU. They prove the code paths run on every webview and that memory stays bounded; they are not desktop performance. Linux under xvfb renders in software at about 20 fps, so judge it relative to its own median frame.

Method: `THRESHOLD_GRID_BENCH="rows=50000&credits=16" src-tauri/target/release/threshold-sql` (release, `--features ipc-bench`), window 1280×768 at DPR 2. The rows come from the synthetic stream. "First rows" runs from `ipc_bench_start` to the first painted frame. Timings are `requestAnimationFrame` intervals; WKWebView runs at 60 Hz here, so the median is 16.7 ms. A jank frame is one longer than 1.5× the median. The three scroll scenarios: *smooth* is 60 px/frame for 300 frames (wheel/trackpad); *fling* is 2,000 px/frame for 200 frames; *jumps* is `ensureIndexVisible` to scattered rows, 100 frames. Each row shows 3 runs.

## Editor (B06)
| Machine | Scenario | Result | Date · commit |
|---|---|---|---|
| mac-m5 | Replace the document with 5,000 lines of SQL, until the next frame | 29–36 ms | 2026-10-21 · B06 |
| mac-m5 | Type 1 char/frame at the end of the 5,000-line document, 200 frames | p99 18–19 ms, max 23–66 ms, 0 jank (median of runs) | 2026-10-21 · B06 |
| mac-m5 | Keyword completion after `SEL` (`startCompletion`) | active within the frame budget | 2026-10-21 · B06 |

## Bundle sizes (B06)
| Build | Chunk | Raw | Transfer (est.) | Notes |
|---|---|---|---|---|
| `ng build` production, 2026-10-21 | initial (`main`) | 229.3 kB | 63.0 kB | Unchanged by the editor/grid: both are lazy |
| | lazy `editor-grid-lab` | 1.11 MB | 273.4 kB | By package (esbuild metafile, approx.): ag-grid-community ~707 KiB, @codemirror/view ~210 KiB, ag-stack ~82 KiB, @codemirror/state ~56 KiB, ag-grid-angular ~54 KiB, lang-sql ~38 KiB, autocomplete ~37 KiB, @lezer/* ~65 KiB |

## IPC batch throughput after B06 changes
| Machine | Scenario | Rows/s | Memory (backend / webview peak, Q2 → Q4) | Date · commit |
|---|---|---|---|---|
| mac-m5 | 500k × 10, credits 16, concurrent consumer | 393k | 104 / 308 MiB | 2026-10-21 · B06 |
| mac-m5 | 2M × 10, credits 16 | 404k | 104 / 307 MiB (287 → 300) | 2026-10-21 · B06 |
| mac-m5 | 2M × 10, credits 16, 1 ms async render per batch | 440k | 103 / 786 MiB (690 → 785) | 2026-10-21 · B06 |
| mac-m5 | **6M** × 10, credits 16, 1 ms async render | 451k | 104 / 786 MiB (780 → 786): levels off, no leak | 2026-10-21 · B06 |

## Cancellation latency (B04)
| Machine | Scenario | Stop → UI | Stop → confirmed | Date · commit |
|---|---|---|---|---|
| mac-m5 | `SELECT SLEEP(30)`, debug build, 3 runs | n/a (no UI yet) | 2.1 / 3.0 / 3.8 ms | 2026-10-21 · B04 |
| mac-m5 | 3-way `information_schema.COLUMNS` cross join, debug build, 3 runs | n/a (no UI yet) | 2.6 / 3.0 / 3.5 ms | 2026-10-21 · B04 |
| mac-m5 | `SELECT SLEEP(20)`, Stop after 500 ms, release app via `query_cancel` (`/dev/e2e`) | immediate (`cancellation_requested` on press) | 6 ms; Stop → `ended` 11 ms (wall 511 ms) | 2026-10-22 · B13 |
| mac-m5 | `SELECT SLEEP(10)`, 4 s profile deadline, release app | n/a | 7 ms; `ended` at 4,012 ms | 2026-10-22 · B13 |
| mac-m5 | `SELECT SLEEP(10)`, Stop / deadline, debug build (`tests/mysql_query.rs`) | n/a | 11–12 ms | 2026-10-22 · B13 |

"Stop → confirmed" runs from the start of `request_cancel` (opening the control connection, then KILL) to the end of the target statement.

## Query execution (B13)
| Machine | Scenario | Result | Date · commit |
|---|---|---|---|
| mac-m5 | `SELECT SLEEP(3)` in the release app while typing into a CodeMirror view every 16 ms | 152 edits, worst event-loop lag 5 ms, worst edit 2 ms; `ended` 3,006 ms after Run (server elapsed 3,002 ms) | 2026-10-22 · B13 |
| mac-m5 | 2,500 rows × 2 columns through `query_start` with real `stream_ack` | 16 ms wall | 2026-10-22 · B13 |
| mac-m5 | IPC bench 200k × 10 after the protocol change (`ended` replaces `finished`) | 392k rows/s, 106 / 269 MiB peak: unchanged | 2026-10-22 · B13 |


## Run to CSV file (B28)
| Machine | Scenario | Result | Date · commit |
|---|---|---|---|
| latitude-5450 (Ubuntu 24.04, 14 cores) | 1M rows × 5 columns (DECIMAL, BIGINT UNSIGNED, NULL/'', DATETIME(6)) to a file, release app (`/dev/e2e`), typing into CodeMirror meanwhile | 1,115 / 1,266 ms (2 runs), 70.9 MB; worst event-loop lag 4 ms | 2026-10-23 · B28 |

## Grid scroll on Linux / WebKitGTK (2026-10-23, D041)
Machine `latitude-5450`: Ubuntu 24.04, Intel Meteor Lake graphics, Wayland, DPR 1, window 1280×800. Same method as "Grid render and scroll" (`THRESHOLD_GRID_BENCH="rows=50000&credits=16[&selectable=1]"`, release with `ipc-bench`); medians of the per-run frame medians, 3–4 runs each. `selectable=1` is the query results configuration (row checkboxes).

| Config | Smooth median / p99 | Fling median / p99 | Jumps median / p99 | First rows |
|---|---|---|---|---|
| Before, checkboxes (DMABUF renderer) | 29 / 46–51 ms | 51 / 86–107 ms | 60 / 95–152 ms | 110–132 ms |
| WebKit DMABUF off, checkboxes (A/B interleaved with the row above) | 18 / 21–33 ms | 44 / 86–104 ms | 44 / 82–94 ms | 102–138 ms |
| **After: DMABUF off + `rowBuffer` 5 + OnPush, checkboxes** | **16 / 25–32 ms** | **35 / 71–92 ms** | **35 / 81–94 ms** | 110–139 ms |
| After without checkboxes (DMABUF off, `rowBuffer` 10) | 17 / 23–32 ms | 33 / 57–65 ms | 33 / 53–86 ms | 90–92 ms |

Run-to-run noise between sessions is large (the same binary gave 29 and 36 ms smooth medians in two sessions), so the DMABUF comparison was interleaved run by run. `/dev/e2e` after the change: 64 of 65 (history guard skip), worst event-loop lag 4 ms during `SLEEP(3)` and during a 1M-row run to file.
