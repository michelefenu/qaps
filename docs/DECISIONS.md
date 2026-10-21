# Decision log

Newest last. Format: date · ID · decision · reason · consequences. The baseline stack decisions are in [README](../README.md#decisions-at-a-glance) and [TECHNICAL_ARCHITECTURE](TECHNICAL_ARCHITECTURE.md); this log records changes and spike outcomes.

## 2026-10-21 · D001 · Cross-platform MVP
- **Decision:** Target Linux, macOS and Windows in the MVP. Linux stays the primary dev/test target.
- **Reason:** Product owner's request.
- **Consequences:** CI uses a 3-OS matrix. The webview spikes cover WebKitGTK, WKWebView and WebView2. The keyring adapter covers Secret Service, Keychain and Credential Manager. Packaging produces deb/AppImage/rpm, dmg and msi/NSIS. Signing and notarisation need a decision in B20. Docs updated to match.

## 2026-10-21 · D002 · Repo layout
- **Decision:** The app lives at the repo root (`src/`, `src-tauri/`, `docs/`), and the original `cairn-mvp/` folder was removed.
- **Reason:** Product owner's request; the layout follows TECHNICAL_ARCHITECTURE §3.

## 2026-10-21 · D003 · Work organisation
- **Decision:** Work is split into session-sized batches (B00–B20) in [WORK_PLAN](WORK_PLAN.md), with status tracked in [PROGRESS](../PROGRESS.md). Each finished batch gets one commit.

## 2026-10-21 · D004 · Toolchain versions (B01)
- **Decision:** These versions are pinned. Exact versions are fixed by `package-lock.json`, `src-tauri/Cargo.lock` and `src-tauri/rust-toolchain.toml`.
  - Node 24.16.0 (`engines` ≥ 24.16.0) and npm 11.13.0 (`packageManager`). We use npm, not pnpm.
  - Angular 22.2.3, with standalone components, zoneless (the default), SCSS, no SSR and the Vitest test runner. TypeScript 6.0.3 with `strict: true` set explicitly.
  - angular-eslint 22.6.0, ESLint 10.13, typescript-eslint 8.71 and Prettier 3.8.
  - Rust 1.99.1, pinned in `rust-toolchain.toml`. Edition 2024, and the MSRV field is 1.90.
  - Tauri 2.12.5 (crate), with `@tauri-apps/cli` and `@tauri-apps/api` pinned exactly at 2.12.4.
- **Reason:** These were the stable releases when the project started. The README asks for pinned toolchains.
- **Consequences:** Upgrades are deliberate and each one gets a new D-entry. CI (B02) reads the Rust version from `rust-toolchain.toml`.

## 2026-10-21 · D005 · App shell security baseline (B01)
- **Decision:**
  - The bundle identifier is `it.associazioneproxy.cairn`. It can be changed until the first public release.
  - The production CSP is `default-src 'self'`, with `connect-src` limited to `ipc:`/`http://ipc.localhost`, `object-src 'none'`, and no remote origins. `devCsp` adds only `ws://localhost:4200` for the dev server.
  - `style-src` allows `'unsafe-inline'` because Angular component styles and CodeMirror inject `<style>` elements. Revisit this in B06 or B08.
  - `freezePrototype` is turned on.
  - Capabilities are only `core:app:default` and `core:event:default`. App commands are exposed through `invoke_handler`.
  - The `tauri-plugin-log` dependency from the template was removed. Logging is designed in B17.
  - `unsafe_code = "forbid"` is set for the crate.
- **Consequences:** Any new plugin permission or CSP relaxation needs a D-entry.

## 2026-10-21 · D006 · CI layout (B02)
- **Decision:** One GitHub Actions workflow, `.github/workflows/ci.yml`, runs on pushes to `main`, on pull requests and by hand. It has three jobs, each on `ubuntu-22.04`, `macos-latest` and `windows-latest`:
  - `frontend`: `npm ci`, lint, typecheck, Prettier check, Vitest (jsdom, headless).
  - `rust`: `cargo fmt --check`, `clippy --all-targets --locked -D warnings`, `cargo test --locked`. It builds the frontend first because `tauri::generate_context!` needs `frontendDist` to exist.
  - `build`: runs after the other two and does an unsigned `tauri build --ci`. It uploads `cairn-linux` (deb, AppImage, rpm), `cairn-macos` (dmg) and `cairn-windows` (msi, NSIS) with 14-day retention.
- Node comes from `actions/setup-node` with the npm cache. Rust comes from `rustup toolchain install`, which reads `src-tauri/rust-toolchain.toml`. `Swatinem/rust-cache` caches `src-tauri/target`, with separate keys for check and bundle builds.
- The Linux job installs the Tauri 2 prerequisites: WebKitGTK 4.1, libsoup 3, GTK 3, ayatana-appindicator, librsvg, libxdo, OpenSSL.
- Workflow permissions are `contents: read`. A newer push to the same ref cancels the run in progress.
- **Reason:** It covers the B02 checklist with the fewest moving parts. Each OS fails on its own (`fail-fast: false`), so one platform's breakage doesn't hide another's.
- **Consequences:** Signing and notarisation stay out of CI until B20. `macos-latest` is arm64, so the CI dmg is aarch64 only.
- **Amendment (first CI run):** Windows checked files out with CRLF and `format:check` failed. `.gitattributes` now sets `* text=auto eol=lf`, and icons are marked binary.
