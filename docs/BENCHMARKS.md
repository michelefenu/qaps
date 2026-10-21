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

## Cancellation latency (B04)
| Machine | Scenario | Stop → UI | Stop → confirmed | Date · commit |
|---|---|---|---|---|
| mac-m5 | `SELECT SLEEP(30)`, debug build, 3 runs | n/a (no UI yet) | 2.1 / 3.0 / 3.8 ms | 2026-10-21 · B04 |
| mac-m5 | 3-way `information_schema.COLUMNS` cross join, debug build, 3 runs | n/a (no UI yet) | 2.6 / 3.0 / 3.5 ms | 2026-10-21 · B04 |

"Stop → confirmed" runs from the start of `request_cancel` (opening the control connection, then KILL) to the end of the target statement.
