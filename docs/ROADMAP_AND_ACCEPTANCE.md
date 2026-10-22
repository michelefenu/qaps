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

- [ ] A user can create, test, save, edit and delete a connection.
- [ ] Connection attempt ends within 10 seconds by default when the target never completes the handshake.
- [ ] Wrong password, TLS validation failure, timeout and refused connection are distinguishable.
- [ ] Password never appears in SQLite settings, logs or copied diagnostics.
- [ ] Remote TLS verification is explicit; no implicit plaintext fallback after verification failure.
- [ ] A protected profile confirms each query before execution.

### Query execution

- [ ] One statement runs by `Ctrl+Enter`; selected SQL takes precedence when present.
- [ ] A script containing multiple statements is rejected with an actionable MVP-limit message rather than partially executed.
- [ ] The editor remains responsive during a long query.
- [ ] The interface shows elapsed time, state and rows received without inventing progress percentages.
- [ ] Timeout requests server-side cancellation; the UI separately reports request, confirmation and unconfirmed cancellation.
- [ ] No statement is automatically retried.
- [ ] Connection loss during a write yields `outcome_unknown` unless the server response proves the final state.
- [ ] A desynchronised session is discarded, not silently reused.

### Results and data fidelity

- [ ] Rows render incrementally and in batches; there is no full-result `Vec`/array materialisation.
- [ ] 50,000 simple rows can be scrolled with virtualisation on the documented reference machine.
- [ ] A configured memory/row cap is enforced; the UI clearly states when only a subset is retained.
- [ ] CSV export is labelled as exporting loaded rows in MVP.
- [ ] Tests preserve `NULL`, exact DECIMAL, large BIGINT, dates with fractional seconds, JSON and binary previews.
- [ ] Row updates are batched; the entire grid is not rebuilt for every incoming row.

### UX and reliability

- [ ] Query states have visible, accessible labels and are not communicated by colour alone.
- [ ] The primary error summary is human-readable; technical detail can be expanded/copied.
- [ ] Errors remain available in the Messages area after transient notifications disappear.
- [ ] Reconnect preserves editor content.
- [ ] UI state correctly distinguishes `cancelled`, `failed`, `timed_out` and `outcome_unknown`.

### Testing baseline

- [x] Frontend component/service tests cover state transitions and IPC error mapping.
- [x] Rust unit tests cover error classification, value serialization, timeout state transitions and history retention.
- [x] MySQL integration suite covers query success, SQL error, permissions, `SELECT SLEEP(30)`, large rows, TLS and disconnection.
- [x] CI runs frontend typecheck/lint/tests and Rust fmt/clippy/tests.
- [ ] A packaged build for each of Linux, macOS and Windows is installed and smoke-tested; browser-only tests are not treated as sufficient.
