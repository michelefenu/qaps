# Benchmarks

The numbers here are targets, not promises (PRODUCT_SPEC §6). Every measurement should name the reference machine, the OS/webview, the build type (dev or release), the date and the commit.

## Reference machines
| ID | OS / version | Webview | CPU | RAM | Notes |
|---|---|---|---|---|---|
| _tbd_ | Linux | WebKitGTK | | | |
| mac-m5 | macOS 26.6.2 | WKWebView | Apple M5 Pro | 24 GiB | MySQL 8.4 in Colima (2 vCPU, 4 GiB), loopback |
| _tbd_ | Windows | WebView2 | | | |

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
| _Linux / WebKitGTK_ | | | pending: run the manual `IPC bench` workflow | | |
| _Windows / WebView2_ | | | pending: run the manual `IPC bench` workflow | | |

Method: release build with `--features ipc-bench`, run as `CAIRN_IPC_BENCH="<query>" src-tauri/target/release/cairn`. The synthetic generator needs no DB. The page touches every cell, keeps no rows, and acks after each batch. Rows/s is wall time on the page, from `ipc_bench_start` to `finished`; the figure is the median of 3 runs (range in brackets). Memory is RSS sampled every 100 ms in the backend. The macOS WebView figure is the `WebContent` process started after the app, so it includes WebKit's baseline (~90 MiB). Q2 and Q4 are the average RSS over the second and the last quarter of the run; similar values mean no growth with rows streamed.

## Grid render and scroll, 50k rows (B06, B15)
| Machine | Rows × cols | Time to first rows | Scroll smoothness | Memory | Date · commit |
|---|---|---|---|---|---|
| mac-m5 | 50k × 10, credits 4 | 34–38 ms | 2.1 s to all rows. Smooth p95 18 / p99 18 / max 25 ms, 0 jank frames out of 300 | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, credits 8 | 30–35 ms | 1.08 s to all rows. Smooth 0 jank | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, **credits 16 (default)** | 29–40 ms | 0.56 s to all rows. Smooth p95 17–19 / p99 18–19 / max 20 ms, 0 jank. Fling p99 31–34 / max 49 ms, 2–4 jank out of 200. Jumps p95 18–19 / max 42–50 ms, 1–2 jank out of 100 | — | 2026-10-21 · B06 |
| mac-m5 | 50k × 10, credits 32 | 34–41 ms | 0.30 s to all rows. Smooth 0 jank | — | 2026-10-21 · B06 |
| mac-m5 | 50k × **40**, credits 16 | 32–39 ms | 1.48 s to all rows. Smooth 0 jank, fling p99 35 ms | — | 2026-10-21 · B06 |
| mac-m5 | **200k** × 10, credits 16 | 32–40 ms | 2.14 s to all rows. Smooth 0–1 jank, fling p99 32 ms | — | 2026-10-21 · B06 |
| mac-m5, screen locked (no rAF) | 50k × 10, credits 4 / 16 | 525 ms | 30.1 s / 9.0 s to all rows, via the 250 ms flush fallback. No stall | — | 2026-10-21 · B06 |
| _Linux / WebKitGTK_ | | | pending: manual `IPC bench` workflow, page `CAIRN_GRID_BENCH` | | |
| _Windows / WebView2_ | | | pending: same workflow | | |

Method: `CAIRN_GRID_BENCH="rows=50000&credits=16" src-tauri/target/release/cairn` (release, `--features ipc-bench`), window 1280×768 at DPR 2. The rows come from the synthetic stream. "First rows" runs from `ipc_bench_start` to the first painted frame. Timings are `requestAnimationFrame` intervals; WKWebView runs at 60 Hz here, so the median is 16.7 ms. A jank frame is one longer than 1.5× the median. The three scroll scenarios: *smooth* is 60 px/frame for 300 frames (wheel/trackpad); *fling* is 2,000 px/frame for 200 frames; *jumps* is `ensureIndexVisible` to scattered rows, 100 frames. Each row shows 3 runs.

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

"Stop → confirmed" runs from the start of `request_cancel` (opening the control connection, then KILL) to the end of the target statement.
