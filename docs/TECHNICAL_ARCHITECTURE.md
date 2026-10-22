# Technical architecture and decisions

## 1. Stack decisions

### Desktop shell: Tauri 2

Reason: cross-platform desktop distribution (Linux, macOS, Windows) with a smaller runtime footprint than bundling an entire Chromium instance. Tauri 2 uses the platform webviews (WebKitGTK on Linux, WKWebView on macOS, WebView2 on Windows), so compatibility with all three engines and their dependencies is part of the supported-platform/test plan. Linux is the primary dev/test target. Build and test packaged binaries on real target OSes/distributions, not only `ng serve`.

### Frontend: Angular + TypeScript

- Current stable Angular release at project start; pin versions and commit lockfiles.
- Standalone components and lazy-loaded feature areas.
- Angular Signals for local and derived view state.
- RxJS at asynchronous boundaries (IPC streams, events, cancellation, subscriptions); avoid a second general-purpose state framework for the MVP.
- SCSS design tokens and Angular CDK for foundational overlays, focus and accessibility primitives.
- A small first-party design system rather than adopting a visually opinionated admin template.

### SQL editor: CodeMirror 6

Choose CodeMirror 6 rather than Monaco for the first MVP to keep the editor modular and comparatively lightweight. Add `@codemirror/lang-sql`, completion, selection and custom theme extensions. Schema-aware completion is a later increment. Test editor workers, keyboard behaviour and rendering on all three webviews early (WebKitGTK is usually the most restrictive).

### Results grid: AG Grid Community

Use the Community edition for virtualised rows/columns, column sizing and keyboard data inspection. Keep dependencies lazy-loaded with the query workspace. Do not build the first MVP around Enterprise-only functionality or introduce a commercial dependency without an explicit decision. Prototype performance with realistic long text and mixed types before committing to advanced cell features.

### Backend: Rust + Tokio + `mysql_async`

Choose `mysql_async` for a MySQL-focused tool that must issue arbitrary user SQL, inspect dynamic row metadata and stream rows rather than map every result to a compile-time Rust struct. Avoid loading complete result sets into memory with `query()`/collection helpers; use the streaming API for result-producing statements.

Use Rust for all database I/O, result type handling, TLS, cancellation, local persistence and secret handling. Keep the browser side responsible for presentation and user interaction, not direct database access.

### Local persistence

- `rusqlite` for non-secret app state and bounded query history in the Tauri app-data directory.
- Store connection metadata only in the local SQLite database; never store passwords, connection URLs with embedded credentials, or auth tokens there.
- Use an OS credential/keyring API from Rust for passwords. If no unlocked credential service is available, offer session-only credentials; never silently fall back to plaintext storage.
- Query-history text can contain sensitive literals. Make history retention configurable, offer clear-history, and omit SQL text/parameters from diagnostic logs by default.

## 2. Process boundaries

```text
┌───────────────────────────────────────────────────────────────┐
│ Angular WebView                                                │
│  Connections · Explorer · CodeMirror · Results grid · Messages │
└──────────────────────────────┬────────────────────────────────┘
                               │ typed invoke / Tauri Channel
┌──────────────────────────────▼────────────────────────────────┐
│ Tauri command boundary                                         │
│  validate request · check query/session IDs · serialize output │
└──────────────────────────────┬────────────────────────────────┘
                               │
┌──────────────────────────────▼────────────────────────────────┐
│ Rust application services                                      │
│  ConnectionManager · QueryExecutor · Cancellation · Metadata   │
│  ErrorMapper · HistoryStore · SecretStore                      │
└───────────────┬──────────────────────────────┬────────────────┘
                │                              │
       ┌────────▼─────────┐           ┌────────▼──────────┐
       │ MySQL session     │           │ Local persistence │
       │ mysql_async       │           │ SQLite + keyring  │
       └──────────────────┘           └───────────────────┘
```

- Expose narrowly typed Tauri commands only; the WebView never receives unrestricted Node/native access (there is no Node runtime in the frontend).
- Keep Tauri capabilities minimal, with no remote content access or unneeded filesystem permissions.
- Use a strict Content Security Policy and avoid loading third-party scripts from the network.

## 3. Folder layout

```text
threshold-sql/
├── src/
│   ├── app/
│   │   ├── core/                 # IPC clients, query state, app errors
│   │   ├── features/
│   │   │   ├── connections/
│   │   │   ├── schema-explorer/
│   │   │   ├── query-workspace/
│   │   │   ├── results-grid/
│   │   │   └── query-history/
│   │   └── shared/ui/            # design-system components and tokens
│   ├── styles/                   # theme tokens, typography, layout
│   └── main.ts
├── src-tauri/
│   ├── src/
│   │   ├── commands/             # validated IPC commands
│   │   ├── db/
│   │   │   ├── connection_manager.rs
│   │   │   ├── query_executor.rs
│   │   │   ├── cancellation.rs
│   │   │   ├── metadata.rs
│   │   │   └── value_codec.rs
│   │   ├── persistence/          # SQLite history/preferences, migrations
│   │   ├── secrets/              # OS credential store adapter
│   │   ├── errors/               # stable error categories and mapping
│   │   └── lib.rs
│   ├── capabilities/
│   └── tauri.conf.json
├── docs/
└── package.json
```

## 4. Connection/session model

- Each query tab owns a dedicated MySQL session in MVP. Do not use a generic pool to dispatch unrelated query-tab operations: session variables, transaction state and temporary tables belong to the session.
- Serialize operations on an individual session. If a query is running, metadata refresh on that session queues or uses an explicitly separate metadata connection; it must not accidentally execute on the busy session.
- Maintain connection/query IDs generated by Threshold SQL and validate them in every command; do not let a stale tab operate on a newly reused session.
- A connection failure marks the session unusable. Do not reuse a session after protocol desynchronisation.
- A separate short-lived or per-session control connection is used for cancellation and administrative status checks; keep it logically separate from the query session.

## 5. Query execution and row streaming

1. Frontend calls `start_query` with the connection/session ID, SQL text and a Tauri `Channel` for row batches/state messages.
2. Rust validates the request, checks protected-profile confirmation metadata, allocates a query ID and starts asynchronous execution.
3. Send a `started` state and, when available, column metadata before sending the first row batch.
4. Stream rows from `mysql_async`; do not collect the whole result set into a `Vec`.
5. Send bounded batches (target: at most ~100 rows or ~64 KiB serialised payload per batch, whichever comes first). Bound in-flight batches and use acknowledgement/credits so a slow renderer cannot create an unbounded queue.
6. Keep row counters and elapsed time in Rust; batch notifications to reduce IPC and rendering overhead.
7. Finish with an authoritative `succeeded`/`failed` event only after the protocol result has been consumed and the server result is known.

### Preserve values

Do not blindly turn every database scalar into a JavaScript `number` or `Date`.

- BIGINT/UNSIGNED BIGINT: transport losslessly as decimal strings when outside the safe integer range.
- DECIMAL: preserve the exact decimal representation as a string.
- Date/time: preserve the server value and fractional precision; format for display separately.
- NULL: distinct from empty string.
- Binary/BLOB: show a bounded preview and type/length; don't inline arbitrarily large binary values in row JSON.
- JSON: preserve raw JSON text and allow a formatted view later.

Use an explicit tagged value representation if needed, so display formatting never mutates the underlying export/copy value.

## 6. Timeout policy

Initial defaults (configurable per connection profile):

| Timeout | Default | Behaviour |
|---|---:|---|
| Connect/authentication | 10 seconds | Stop waiting and report the exact phase. |
| Query execution | 60 seconds | Request server-side cancellation; user can set a different value or `Never`. |
| Cancellation confirmation grace | 5 seconds | If not confirmed, show cancellation unconfirmed and decide whether the query session must be reset. |
| Read-inactivity timeout | None | Do not kill a valid long-running query merely because it has not returned a row recently. |

Important: a client-side deadline does not itself stop a query on the server. On timeout or user Stop, send `KILL QUERY <connection_id>` on a separate control connection, wait for the target session's authoritative response, and model confirmation separately from the request. Test permission errors and MySQL/MariaDB differences. Never claim an execution deadline guarantees rollback of a write or DDL statement.

If a network failure makes a write's outcome unknowable, mark the result as `outcome_unknown`, preserve the SQL and diagnostics, and do not retry it automatically.

## 7. Error contract

Use an app-level error type independent of driver-specific string formatting:

```ts
interface AppError {
  category:
    | 'connection' | 'authentication' | 'tls' | 'timeout'
    | 'cancelled' | 'sql' | 'permission' | 'protocol'
    | 'storage' | 'internal' | 'outcome_unknown';
  summary: string;
  phase: 'connect' | 'authenticate' | 'execute' | 'receive' | 'cancel' | 'persist';
  mysqlCode?: number;
  sqlState?: string;
  driverMessage?: string;
  retrySafety: 'safe' | 'unsafe' | 'unknown';
  queryId?: string;
  elapsedMs?: number;
  suggestion?: string; // include only if grounded in a known category
}
```

The UI owns wording and action availability; Rust owns classification. Never use the raw driver error as the only message, and never infer a fix from arbitrary server text.

## 8. Security and privacy

- Credentials via system keyring; session-only fallback if unavailable.
- Default TLS mode: `VerifyIdentity` for remote connections. Offer less strict modes explicitly with a warning; never silently downgrade a failed TLS connection to plaintext.
- For the first MVP, a protected profile such as Production requires confirmation before every execution. Show connection name/environment and a readable SQL preview; do not rely on a fragile keyword classifier to determine whether arbitrary SQL is safe.
- No telemetry or remote requests in the MVP.
- Do not write passwords, connection URLs containing credentials, bound parameters or SQL body to logs by default.
- User-triggered diagnostic export must redact credentials and explain what it includes.
- Avoid unsafe deserialisation or broad filesystem capabilities at the WebView boundary.

## 9. Local diagnostics

Use structured, rotating logs with query IDs, state transitions, durations, row counts, error category and database driver codes. Keep SQL text and parameters excluded by default. Provide `Copy diagnostics` from a query panel; include only data needed to troubleshoot and redact host/user fields unless the user chooses to include them.

## 10. Technical risks to spike early

1. `mysql_async` dynamic column metadata and value decoding for required MySQL types.
2. Effective `KILL QUERY` flow and connection cleanup for `SELECT SLEEP(30)`, locked queries, network loss and insufficient permissions.
3. Tauri Channel batch throughput/backpressure on WebKitGTK, WKWebView and WebView2.
4. CodeMirror 6 behaviour in each platform webview, including Ctrl/Cmd shortcut mapping on macOS.
5. AG Grid Community performance and keyboard interaction with real wide/mixed-type result sets.
6. System keyring behaviour (Secret Service on common Linux desktop sessions, macOS Keychain, Windows Credential Manager) and a safe session-only fallback.
