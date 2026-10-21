# Progress

**Current batch:** B02 — CI skeleton (3-OS matrix)
**Next step:** B02, first task: add a GitHub Actions workflow with an ubuntu-22.04 / macos-latest / windows-latest matrix (this needs a GitHub remote, and none is configured yet)

Batch definitions and task checklists are in [docs/WORK_PLAN.md](docs/WORK_PLAN.md).

## Status
| Batch | Title | Milestone | Status | Commit |
|---|---|---|---|---|
| B00 | Repo setup | — | done | 8aac013 |
| B01 | Scaffold Tauri 2 + Angular | M0 | done | (B01 commit) |
| B02 | CI skeleton (3-OS matrix) | M0 | todo | |
| B03 | Driver + value codec spike | M0 | todo | |
| B04 | Cancellation spike | M0 | todo | |
| B05 | IPC batching + backpressure spike | M0 | todo | |
| B06 | Editor + grid in webviews spike | M0 | todo | |
| B07 | Keyring spike + M0 exit review | M0 | todo | |
| B08 | Design system + app layout | M1 | todo | |
| B09 | Persistence + error contract | M1 | todo | |
| B10 | Connection profiles | M1 | todo | |
| B11 | Sessions + schema explorer | M1 | todo | |
| B12 | Query tabs + editor | M2 | todo | |
| B13 | Query executor + state machine | M2 | todo | |
| B14 | Stop, timeouts, failure modes | M2 | todo | |
| B15 | Results grid + export | M2 | todo | |
| B16 | Query history | M3 | todo | |
| B17 | Messages, error details, diagnostics, logs | M3 | todo | |
| B18 | Accessibility + polish | M3 | todo | |
| B19 | Integration test suite | M4 | todo | |
| B20 | Packaging + release | M4 | todo | |

Statuses are `todo`, `in-progress`, `blocked` and `done`.

## Blockers / open questions
- There is no git remote yet. B02's Verify step (a green CI run on 3 OSes) needs a GitHub repository.
- Is the name "Cairn" free to use? A trademark/name check is needed before any public release (README).
- macOS notarisation and Windows code signing need certificates. Decide in B20.

## Session log
### 2026-10-21 — B01
- Installed Rust 1.99.1 with rustup (`~/.cargo/bin`). Generated Angular 22 and added Tauri 2.12. Layout, CSP, capabilities and the `app_version` IPC command are in place (D004, D005).
- Verify passed (details in WORK_PLAN B01). The dev window was checked by hand because the terminal has no macOS screen-recording permission, so screenshots aren't possible.
- Dev commands: `npm start` (browser only), `npx tauri dev`, `npm test`, `npm run lint`, `npm run typecheck`, `cargo clippy --all-targets -- -D warnings` (in `src-tauri/`).
- Left for the next session: B02 needs a GitHub remote before CI can actually run.

### 2026-10-21 — B00
- Moved the README and docs from `cairn-mvp/` to the repo root and updated the docs for the Linux + macOS + Windows scope.
- Created the work plan, progress, decisions, benchmarks and CLAUDE.md files.
- Left for the next session: start B01.
