# Product specification

## 1. Product vision

**QAPS is a focused MySQL client for developers who want to inspect data and run SQL without fighting their tools.** It prioritises speed of interaction, predictable behaviour and high-quality failure feedback over breadth of database support.

### Product promise

- Show what is happening now, including elapsed time and rows received.
- Keep editing and navigation responsive while database work is in progress.
- Make errors understandable without hiding diagnostic detail.
- Never automatically repeat a statement whose outcome may be uncertain.
- Keep credentials and query history local; send no telemetry in the MVP.

## 2. Target user and jobs to be done

### Primary user

A developer on Linux, macOS or Windows who connects to one or more MySQL instances, writes ad-hoc SQL, browses schemas and inspects result sets throughout the day.

### Core jobs

1. Connect to a known database quickly and safely.
2. Navigate databases, tables, views and columns without losing context.
3. Write and run a query with minimal friction.
4. Understand immediately whether a query is running, returning rows, failing, timing out or being cancelled.
5. Inspect and copy result data without the UI freezing on large results.
6. Recover safely from a connection loss or failed operation.

## 3. Product principles

1. **Responsive first:** no database I/O or row transformation on the UI thread.
2. **Truthful status:** no fake progress percentages and no false certainty.
3. **Safe by default:** no automatic retries; protected connections require an explicit run confirmation.
4. **Details on demand:** plain-language summary first, technical diagnostics in a collapsible detail panel.
5. **Local-first:** no account, cloud backend, telemetry or remote query processing.
6. **Keyboard capable:** important actions must be usable without a mouse.
7. **Focused scope:** ship a polished MySQL workflow before adding other database engines.

## 4. MVP scope

### P0 — required for MVP

- Create, edit, test, connect and remove saved connection profiles.
- Profile metadata: label, host, port, username, default schema, TLS policy, environment label and protected-connection flag.
- Store credentials in the OS credential manager; never store plaintext passwords in QAPS's SQLite state DB or logs.
- Connect to MySQL and report connection/authentication/TLS failures as distinct phases where possible.
- Explore schemas, tables, views and column metadata; refresh the tree on demand.
- Open a table in a table tab: its first rows, or its columns, indexes, outgoing foreign keys
  and `CREATE TABLE`. Structure changes open as an `ALTER TABLE` in a SQL tab (D047).
- Open multiple SQL tabs, each associated with an explicit connection/session.
- Edit SQL with syntax highlighting, basic completion, selection-based execution and keyboard shortcuts.
- Execute a single statement and stream results in bounded batches.
- Display result metadata, row count received, elapsed time, affected rows and warnings when available.
- Cancel a running query through a separate control connection; report whether cancellation was confirmed.
- Configurable connection timeout and query execution deadline.
- Query history stored locally, with clear/delete controls and a setting to disable SQL text retention.
- Copy cell/row/selected visible rows; export currently loaded results to CSV with a clear indication when results are truncated.
- User-facing error summary with expandable MySQL code, SQLSTATE, execution phase, elapsed time and raw driver message.
- Light/dark/system themes; keyboard navigation; accessible focus indicators and labels.
- Packaging for Linux, macOS and Windows and a repeatable release build.

### P1 — only after P0 is stable

- Schema-aware completion for tables, columns and aliases.
- Full-result CSV export by streaming directly to a file, independent of the grid's memory limit.
- Table data viewer with filtering, sorting and pagination.
- Query formatting, query plans (`EXPLAIN`) and richer schema metadata.
- SSH tunnel support.
- Tested MariaDB compatibility.

### Explicit non-goals for the first MVP

- PostgreSQL, SQLite or other database engines.
- Inline editing of rows, or schema changes through a visual designer (D047); table/view create, rename or drop.
- Migration management, backups, dump/restore or database modelling/ER diagrams.
- Multi-statement script execution, stored routines using custom `DELIMITER`, or a full SQL IDE.
- AI-generated SQL, cloud sync, user accounts, collaboration, telemetry or plugin marketplace.
- Automatic reconnection followed by automatic statement replay.

## 5. Core flows

### First connection

1. User chooses **New connection**.
2. Enters connection details and chooses an explicit TLS policy.
3. Tests the connection. The UI shows the active phase and elapsed time.
4. Saves the profile. Password is written to the system keyring, while non-secret profile metadata goes to the local state DB.
5. Connects and sees the database tree; a failed test preserves the form and field values.

### Run a query

1. User selects SQL or leaves no selection to run the entire editor content as one statement.
2. QAPS validates that the request is a single supported statement for MVP.
3. The query tab enters `running`; Run becomes Stop; elapsed time starts.
4. Column metadata and row batches arrive incrementally; the editor remains responsive.
5. The result ends as success, failure, cancelled, timed out, or outcome unknown. Each state is distinct.

### Cancel a query

1. User presses Stop.
2. State changes to `cancellation requested`; the UI does not claim the query has stopped.
3. QAPS sends `KILL QUERY` over a separate control connection.
4. On server confirmation, state becomes `cancelled`. If confirmation is unavailable, show `cancellation unconfirmed` and the connection state honestly.
5. If the connection becomes desynchronised, discard it and require reconnection rather than silently reusing it.

### Recover from connection loss

- Preserve the editor text and any already received result rows.
- Show the failing phase and whether the statement was read-only/known safe or its outcome is unknown.
- Offer Reconnect as a separate action.
- Never offer an unqualified Retry for a write whose outcome is unknown.

## 6. Success criteria

The MVP is successful when a developer can connect, inspect a schema, run an ordinary query and understand all major outcomes without reading a log file or guessing what the application is doing.

Operational goals (measure on a documented reference machine; treat as targets, not promises):

- No UI freeze when a query takes tens of seconds or streams a large result.
- Connection attempts terminate at the configured timeout; no indefinite spinner.
- Result data crosses IPC in batches with bounded in-flight memory.
- The UI can render and scroll at least 50,000 simple rows with virtualisation while retaining only the configured result-memory budget.
- In a local test using `SELECT SLEEP(30)`, Stop should be reflected immediately in the UI and server cancellation should normally be confirmed within 5 seconds. Failure to confirm must be shown rather than hidden.
- On connection loss during a write, the UI must not claim success or definite failure unless the server response establishes it.
- Credentials and SQL text are absent from diagnostic logs by default.
