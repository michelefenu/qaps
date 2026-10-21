# Progress

**Current batch:** B01 — Scaffold Tauri 2 + Angular
**Next step:** B01, first task: record the pinned toolchain versions in docs/DECISIONS.md (D004)

Batch definitions and task checklists are in [docs/WORK_PLAN.md](docs/WORK_PLAN.md).

## Status
| Batch | Title | Milestone | Status | Commit |
|---|---|---|---|---|
| B00 | Repo setup | — | done | (initial commit) |
| B01 | Scaffold Tauri 2 + Angular | M0 | todo | |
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
- Is the name "Cairn" free to use? A trademark/name check is needed before any public release (README).
- macOS notarisation and Windows code signing need certificates. Decide in B20.

## Session log
### 2026-10-21 — B00
- Moved the README and docs from `cairn-mvp/` to the repo root and updated the docs for the Linux + macOS + Windows scope.
- Created the work plan, progress, decisions, benchmarks and CLAUDE.md files.
- Left for the next session: start B01.
