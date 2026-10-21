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

## Grid render and scroll, 50k rows (B06, B15)
| Machine | Rows × cols | Time to first rows | Scroll smoothness | Memory | Date · commit |
|---|---|---|---|---|---|

## Cancellation latency (B04)
| Machine | Scenario | Stop → UI | Stop → confirmed | Date · commit |
|---|---|---|---|---|
| mac-m5 | `SELECT SLEEP(30)`, debug build, 3 runs | n/a (no UI yet) | 2.1 / 3.0 / 3.8 ms | 2026-10-21 · B04 |
| mac-m5 | 3-way `information_schema.COLUMNS` cross join, debug build, 3 runs | n/a (no UI yet) | 2.6 / 3.0 / 3.5 ms | 2026-10-21 · B04 |

"Stop → confirmed" runs from the start of `request_cancel` (opening the control connection, then KILL) to the end of the target statement.
