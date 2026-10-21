# Benchmarks

The numbers here are targets, not promises (PRODUCT_SPEC §6). Every measurement should name the reference machine, the OS/webview, the build type (dev or release), the date and the commit.

## Reference machines
| ID | OS / version | Webview | CPU | RAM | Notes |
|---|---|---|---|---|---|
| _tbd_ | Linux | WebKitGTK | | | |
| _tbd_ | macOS | WKWebView | | | |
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
