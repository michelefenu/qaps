# Roadmap and acceptance criteria

## Milestone 0 — technical spikes

**Goal:** validate the risky pieces before UI implementation becomes dependent on them.

- Create a minimal Tauri 2 + Angular shell and run it as a packaged application on Linux, macOS and Windows.
- Embed CodeMirror 6 and verify syntax highlighting, editor input, selection and keyboard behaviour in WebKitGTK, WKWebView and WebView2.
- Connect with `mysql_async` to MySQL 8.x, inspect arbitrary result metadata and stream mixed-type rows.
- Build a test that cancels `SELECT SLEEP(30)` using a separate control connection and `KILL QUERY`.
- Measure batch IPC throughput with a large generated result.
- Validate OS keyring storage and session-only fallback when no unlocked secret service is available.

**Exit:** no unresolved blocker on driver streaming, query cancellation, editor runtime or supported-platform dependencies. Record benchmark hardware and measured numbers.

## Milestone 1 — application shell and connections

- Implement app layout, themes, connection list and profile editor.
- Implement connection test, progress/error phase labels and safe secret storage.
- Implement schema tree and refresh states.
- Add persistent environment labels and protected-profile confirmation.

**Exit:** success, invalid password, unreachable host, TLS failure and timeout all produce distinct useful feedback; passwords are absent from the local state DB and logs.

## Milestone 2 — query execution and result grid

- Implement query tabs, CodeMirror, single-statement execution and statement-selection behaviour.
- Implement query state machine, timeout policy, Stop and control connection cancellation.
- Stream column metadata and bounded row batches to AG Grid Community.
- Implement row/cell copy, loaded-row CSV export and explicit result truncation.

**Exit:** large-result test keeps the UI responsive and memory bounded; every terminal state is distinguishable; connection cleanup is verified after cancellation and protocol errors.

## Milestone 3 — history, diagnostics and polish

- Implement local query history with disable/clear controls and bounded retention.
- Implement error detail panel, copy diagnostics and user-facing recovery actions.
- Complete keyboard/focus behaviour, empty states, loading skeletons, reduced-motion and theme refinements.
- Add structured local log rotation without SQL or credentials by default.

**Exit:** usability test tasks can be completed without relying on terminal logs; diagnostic export is useful and redacted.

## Milestone 4 — release hardening

- Build CI for frontend lint/typecheck/tests, Rust fmt/clippy/tests and packaged smoke tests.
- Add MySQL integration tests using a disposable MySQL 8.x instance/container.
- Test network interruption and server-side cancellation failures.
- Create packages for Linux (.deb/.AppImage/.rpm), macOS (.dmg) and Windows (.msi/NSIS), install/uninstall smoke tests and documented runtime dependencies.
- Publish support matrix and known limitations.

**Exit:** release artefact installs on the selected distributions, tests are repeatable, and unsupported conditions are documented.

## MVP acceptance checklist

### Connections and security

- [x] A user can create, test, save, edit and delete a connection.
- [x] Connection attempt ends within 10 seconds by default when the target never completes the handshake.
- [x] Wrong password, TLS validation failure, timeout and refused connection are distinguishable.
- [x] Password never appears in SQLite settings, logs or copied diagnostics.
- [x] Remote TLS verification is explicit; no implicit plaintext fallback after verification failure.
- [x] A protected profile confirms each query before execution.

### Query execution

- [x] One statement runs by `Ctrl+Enter`; selected SQL takes precedence when present.
- [x] A script containing multiple statements is rejected with an actionable MVP-limit message rather than partially executed.
- [x] The editor remains responsive during a long query.
- [x] The interface shows elapsed time, state and rows received without inventing progress percentages.
- [x] Timeout requests server-side cancellation; the UI separately reports request, confirmation and unconfirmed cancellation.
- [x] No statement is automatically retried.
- [x] Connection loss during a write yields `outcome_unknown` unless the server response proves the final state.
- [x] A desynchronised session is discarded, not silently reused.

### Results and data fidelity

- [x] Rows render incrementally and in batches; there is no full-result `Vec`/array materialisation.
- [x] 50,000 simple rows can be scrolled with virtualisation on the documented reference machine.
- [x] A configured memory/row cap is enforced; the UI clearly states when only a subset is retained.
- [x] CSV export is labelled as exporting loaded rows in MVP.
- [x] Tests preserve `NULL`, exact DECIMAL, large BIGINT, dates with fractional seconds, JSON and binary previews.
- [x] Row updates are batched; the entire grid is not rebuilt for every incoming row.

### UX and reliability

- [x] Query states have visible, accessible labels and are not communicated by colour alone.
- [x] The primary error summary is human-readable; technical detail can be expanded/copied.
- [x] Errors remain available in the Messages area after transient notifications disappear.
- [x] Reconnect preserves editor content.
- [x] UI state correctly distinguishes `cancelled`, `failed`, `timed_out` and `outcome_unknown`.

### Testing baseline

- [x] Frontend component/service tests cover state transitions and IPC error mapping.
- [x] Rust unit tests cover error classification, value serialization, timeout state transitions and history retention.
- [x] MySQL integration suite covers query success, SQL error, permissions, `SELECT SLEEP(30)`, large rows, TLS and disconnection.
- [x] CI runs frontend typecheck/lint/tests and Rust fmt/clippy/tests.
- [ ] A packaged build for each of Linux, macOS and Windows is installed and smoke-tested; browser-only tests are not treated as sufficient.

### Acceptance evidence (B20 walk, 2026-10-22)

Each ticked item and what proves it. Open items are listed at the end.

| Item | Evidence |
|---|---|
| Connection CRUD + test | `/dev/e2e` lifecycle (create, test, wrong password, update, delete) in the release app; `profile-dialog.spec` |
| Handshake ends at the limit | `mysql_connect::unroutable_host_times_out_at_the_connect_limit`; `mysql_network::a_slow_link_at_connect_time_stops_at_the_connect_limit` (1 s limit → 1–2 s) |
| Distinct connect failures | `mysql_connect` (1045 authentication, TLS verify identity/CA, refused, DNS, timeout); `error-messages.spec` |
| No password in SQLite, logs or diagnostics | `persistence::tests::schema_has_no_secret_columns`; real log grep after a typed-password e2e run (B17); `diagnostics.spec`; `mysql_logs` |
| Explicit TLS, no downgrade | `mysql_connect::self_signed_certificate_fails_identity_verification_without_downgrade` (+ Verify CA) |
| Protected profile confirms | Shell spec (dialog on every run, Cancel runs nothing); backend `confirmation_required` (e2e) |
| `Ctrl+Enter`, selection first | `sql-editor` keymap + shell specs. The real-key check per OS is still pending (D010) |
| Multi-statement rejected | `statement-validator.spec`, `db::statement` tests, shell spec (no IPC), e2e backend refusal |
| Editor responsive | e2e: worst event-loop lag 5–6 ms and typing during `SLEEP(3)`; B06 typing benchmarks |
| Elapsed, state, rows; no % | Status bar/toolbar (shell specs); `PHASE_LABELS`; no progress bar anywhere |
| Timeout cancels, three certainties | `mysql_query` deadline, unconfirmed and undeliverable-KILL tests, `mysql_network::a_silent_network…`; `query-state.spec` |
| No automatic retry | `mysql_query::a_connection_lost_mid_write_is_outcome_unknown_and_never_retried`; shell spec (no Retry, Run waits for Reconnect) |
| Lost write → `outcome_unknown` | Same test, `mysql_network` reset tests, e2e KILL CONNECTION |
| Desynced session discarded | `mysql_query::an_unconfirmed_cancel_abandons_and_discards_the_session`, `mysql_explorer::sql_errors_keep_the_session_but_a_dead_connection_does_not`, `query-tabs.store.spec` |
| Incremental batches, no full materialisation | `ChannelSink` with credits and `mysql_query::a_large_result_streams_with_bounded_batches_in_flight`; the grid keeps only loaded rows, bounded by the cap |
| 50k rows scroll | BENCHMARKS "Grid render and scroll" (mac-m5 reference: p99 18–19 ms, 0–1 jank) and CI runners |
| Cap enforced + stated | `streaming` cap tests, `mysql_query::the_result_cap…`, e2e cap, shell spec banner |
| CSV labelled "loaded rows" | Button "Export loaded rows (CSV)…", result message; shell spec |
| Value fidelity | `mysql_codec` (text and binary protocol), `copy-export.spec`, e2e byte-exact CSV |
| Batched grid updates | `ResultsGrid` `applyTransaction` once per frame; B06 benchmarks |
| Accessible state labels | Text plus icon (`PHASE_ICONS`), single live regions (B18 shell spec). The VoiceOver run is pending (B18) |
| Readable summary, details on demand | `tab-messages` details and Copy diagnostics (B17 shell spec) |
| Errors persist in Messages | Per-tab log (B17 shell spec) |
| Reconnect keeps the editor | B14 shell spec (editor text and rows kept) |
| Distinct terminal states | `query-state.spec` ("words each outcome distinctly") and e2e per state |

**Still open:**
- Testing baseline item 5, packaged installs. Install → smoke → uninstall passes locally for the universal `.dmg` (macOS 26) and for `.deb` and AppImage (Ubuntu 22.04) and `.rpm` (Fedora 41) built and tested in arm64 containers. The CI `Install smoke` jobs (x86_64 Linux, macOS, MSI and NSIS on Windows) haven't run yet, and Windows hasn't been tested anywhere.
- Manual checks: real keys per OS (D010) and the B18 keyboard-only/VoiceOver run.

