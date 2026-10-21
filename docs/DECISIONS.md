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

## D004 · Toolchain versions — *pending (B01)*
