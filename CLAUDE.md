# QAPS — working notes for Claude

QAPS is a MySQL desktop client for Linux, macOS and Windows, built with Tauri 2, Angular, Rust and `mysql_async`. The specs live in `docs/`; start from `docs/README.md`. The root `README.md` is the public, user-facing page.

## Resume protocol (do this first every session)
1. Read `docs/PROGRESS.md` to get the **Current batch** and **Next step**.
2. Open that batch in `docs/WORK_PLAN.md` and continue from its first unchecked task.
3. Check `docs/DECISIONS.md` for any decision that affects the batch.

## While working
- After each task, tick it in `docs/WORK_PLAN.md` and update the **Next step** line in `docs/PROGRESS.md`.
- Any new decision, or any change to the stack or specs, goes in `docs/DECISIONS.md` (next D-number).
- Measurements go in `docs/BENCHMARKS.md`.
- If a batch grows too large, split it in WORK_PLAN (e.g. `B13a`/`B13b`) and in the PROGRESS table.

## Finishing a batch
1. Run the batch's **Verify** section and report the real results. A failing or skipped check goes in PROGRESS → Blockers.
2. Set the batch to `done` in the PROGRESS table, move **Current batch** and **Next step** forward, and add a dated entry to the session log.
3. Make one commit per batch, with a message starting `B<nn>: …`. Write the commit hash into the status table in the following commit, or leave it blank.

## Non-negotiables from the specs
- No database I/O on the UI thread. Stream results and never collect a full result set into a Vec or array.
- No automatic SQL retries. `outcome_unknown` is a real state.
- No passwords in SQLite or logs, and no SQL text in logs by default.
- Keep exact values: DECIMAL and big BIGINT as strings, fractional time preserved, NULL distinct from an empty string.
