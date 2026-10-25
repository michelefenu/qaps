# UX specification

## 1. Experience direction

**Quiet, precise, dense where useful, never noisy.** QAPS should resemble a focused developer tool rather than a generic admin dashboard. Use restrained surfaces, clear hierarchy, visible keyboard affordances and stable layout. Avoid ornamental gradients, large empty cards and modal dialogs for routine actions.

### Visual language

- Colour scheme: the **Nur** theme (Dark and Light, [nur-theme.fenu.dev](https://nur-theme.fenu.dev/)), with lightness adjusted to WCAG AA (D016). **Laguna** is the single primary accent (focus, selection, primary actions). Corallo is kept for errors and the Production environment. Brand personality and typography are in [BRAND](BRAND.md).
- Theme modes: System, Light and Dark.
- Environment identity is explicit text plus colour/icon, never colour alone: Local, Development, Staging, Production.
- Production is the strongest warning colour and uses a persistent label in the header.
- Use one spacing scale based on 4 px, with an 8 px rhythm for major gaps.
- UI typography should be compact but readable: Inter for the UI, JetBrains Mono for SQL and code, both bundled. Monospace text never uses ligatures, so SQL shows exactly what was typed.
- Motion is functional, brief and respects reduced-motion preferences.
- All interactive controls have visible keyboard focus and meaningful accessible names.

## 2. Main workspace layout

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ◆ QAPS   [PRODUCTION • db-prod]                                           │
├──┬──────────────────┬────────────────────────────────────────────────────────────┤
│▣ │ ▾ db-local       │ [ query-1.sql ] [ users.sql ] [+]                            │
│◷ │   ▾ app_db       ├────────────────────────────────────────────────────────────┤
│  │     Tables       │ [Run Ctrl+Enter] [Stop]  schema: app_db   00:00.42           │
│  │       users      │                                                            │
│  │       orders     │ SELECT id, email FROM users WHERE active = 1;               │
│  │     Views        │                                                            │
│  │                  ├────────────────────────────────────────────────────────────┤
│  │ ▾ db-staging     │ [Results] [Messages] [Query info]                            │
│  │                  │ id      email                         ...                  │
│⌨ │ + New connection │ 101     ...                                                  │
│⚙ │                  │ 102     ...                                                  │
├──┴──────────────────┴────────────────────────────────────────────────────────────┤
│ Connected · MySQL 8.x · 2,451 rows received · 0.42 s · TLS verified                │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Regions

- **Activity bar (B30):** fixed 40 px bar on the left, always visible. Top: the sidebar's views (Connections, History); the shown view is pressed and marked on the bar's edge. Clicking it hides the sidebar, another view shows it. Bottom: Keyboard shortcuts and Settings. A vertical toolbar: one tab stop, arrows between buttons.
- **Connection sidebar:** collapsible, searchable tree, profile labels and environment identity. Target width 240–280 px; resizable and collapsible. Each profile has an always-visible connect/disconnect (plug) button; clicking the row never connects, and Enter on a disconnected profile does. A live connection shows a green dot on its icon (plus the plug state and hidden ", connected" text, never colour alone) (D046).
- **Workspace tabs:** one query tab per working context. Each tab owns its draft, result history and database session context.
- **Editor toolbar:** Run, Stop, connection/schema context, elapsed time and execution status. Disable contradictory actions while busy. A tab without a connection keeps Run enabled: Run focuses and opens the connection select, which is outlined; a hint shows only when there are no profiles. The schema list loads as soon as the tab has a connection; loading and failures show in the toolbar (B31, D044).
- **SQL editor:** CodeMirror 6, selectable text, line numbers, syntax highlighting, bracket matching, basic SQL keyword completion. Add schema-aware completion only after metadata state is reliable.
- **Results panel:** resizable lower panel, virtualised grid, stable column headers, horizontal/vertical scroll, cell/row copy and a persistent truncation notice if only a subset is retained.
- **Status bar:** connection health, active schema, elapsed time, rows received/affected and TLS status where known.

## 3. Query states and labels

Use an explicit state machine; do not derive state only from whether a spinner is visible.

- `idle` — no active operation.
- `connecting` — connection/authentication in progress; show phase and elapsed time.
- `ready` — connected and available.
- `running` — query has been sent and is in progress.
- `receiving` — result metadata/rows are arriving. Do not present a percentage unless the server actually provides one.
- `cancellation_requested` — Stop was requested; query may still be running.
- `cancelled` — cancellation confirmed by the server/driver.
- `timed_out` — execution deadline expired; include cancellation outcome separately.
- `succeeded` — final successful server response received.
- `failed` — an authoritative server/driver failure was received.
- `disconnected` — connection is no longer usable.
- `outcome_unknown` — connection was lost and the client cannot establish whether an operation completed.

A cancellation or timeout request is not itself proof that work stopped. Keep the final state and cancellation certainty as separate fields where needed.

## 4. Error feedback pattern

Show a concise summary as the primary message, then place implementation detail behind an expandable section. Do not put speculative fixes in the headline.

### Example: query timeout

**Query exceeded the 60-second execution limit**  
QAPS requested cancellation. Waiting for confirmation from MySQL…

Details (collapsed):
- Phase: Query execution
- Elapsed: 60.0 s
- Cancellation: Pending
- MySQL code / SQLSTATE: shown if returned
- Copy diagnostics

If confirmed, replace the pending status with **Query cancelled by MySQL**. If not confirmed, show **Cancellation could not be confirmed** and explain whether the connection must be reset.

### Example: lost connection during a write

**Connection lost before the operation could be confirmed**  
The database may have completed some or all of the operation. QAPS has not retried it. Reconnect and inspect the affected data before running it again.

Actions: `Reconnect` · `Copy diagnostics`  
Do not show a one-click Retry action in this state.

### Example: authentication error

**Could not authenticate with this account**  
Check the username, password and permissions, then test the connection again.

Details: MySQL error code, SQLSTATE, server message and failed phase. Only show suggestions that are grounded in a known error category.

## 5. Progress and feedback rules

- Show elapsed time immediately; use a monotonic clock for duration measurement.
- When metadata arrives, display it without waiting for all rows.
- Batch row updates; never re-render the complete result grid for every row.
- Show `N rows received` as a count, not a prediction of total result size.
- After the result memory cap is reached, keep draining the response safely where possible, stop retaining extra rows, and display a durable banner. State explicitly that export covers loaded rows only in MVP.
- Distinguish connection timeout, query execution timeout and user cancellation.
- Do not automatically retry SQL statements.
- Error detail panels and toasts must not disappear before the user can read/copy them; important query failures persist in the Messages panel.

## 6. Keyboard interaction baseline

Shortcuts as built (B18; the in-app list is `Mod+/`, from `features/workspace/shortcuts.ts`). `Mod` is Cmd on macOS and Ctrl on Linux and Windows.

| Keys | Action |
|---|---|
| `Mod+Enter` | Run the selection; if no selection, the whole editor as one statement |
| `Mod+Shift+Enter` | Run to a CSV file: every row, no result limit (B28) |
| `Mod+.` | Stop the running statement |
| `Mod+S` | Save the tab as a local draft |
| `Mod+T` | New query tab |
| `Mod+L` | Focus the editor |
| `Mod+B` | Show or hide the sidebar |
| `F6` / `Shift+F6` | Next / previous region (header, activity bar, sidebar, editor, results, status) |
| `←` `→` `Home` `End` | Move between tabs in a tab strip; `Delete` (or a middle-click) closes the focused query tab |
| Arrow keys | Move in the schema tree and the results grid |
| `Enter` / double-click on a table | In the schema tree: open its table tab on its first 1,000 rows (B29, D047); again selects the open one |
| `Mod+C` / `Mod+Shift+C` | In results: copy the selected rows (else the focused cell) / the focused row |
| `Escape` | Close a dialog or popup; never stops a query |
| `Mod+/` | Show the shortcut list |

- `Ctrl+K` stays reserved for a later command palette.
- Shortcuts don't clash with CodeMirror's default keymap. They still need a real-key check on each OS (D010).

## 7. Dialogs and confirmations

- New/edit connection: modal dialog is appropriate; preserve entered values when testing fails.
- Production/protected profile: every execution requires confirmation in MVP. Show the exact profile/environment and SQL preview; do not rely on fragile SQL keyword heuristics to determine whether an arbitrary statement is harmless.
- Delete a connection profile: confirm only when necessary; never delete the referenced keyring entry until profile deletion succeeds.
- Query cancellation: do not show a second confirmation after the explicit Stop action. Replace button state with “Cancelling…” and report the final outcome.

## 8. Accessibility and resilience

- All actions work by keyboard and have visible focus.
- Status updates should be announced accessibly without announcing every row batch.
- Use text and icon in addition to colour for query/environment states.
- Respect system theme and reduced motion; retain readable contrast in both themes.
- On a renderer crash/reload, preserve editor text and last known safe metadata where possible, but never claim a running query finished if final state was not received.
