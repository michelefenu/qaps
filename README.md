<p align="center">
  <img src="design/logo/final/app-icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">QAPS</h1>

<p align="center">
  <strong>A simple, honest MySQL client for Linux, macOS and Windows.</strong>
</p>

<p align="center">
  <a href="https://github.com/michelefenu/qaps/releases/latest"><img src="https://img.shields.io/github/v/release/michelefenu/qaps?include_prereleases&label=download" alt="Latest release"></a>
  <a href="https://github.com/michelefenu/qaps/actions/workflows/ci.yml"><img src="https://github.com/michelefenu/qaps/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <img src="docs/screenshots/hero.png" alt="QAPS: schema tree, SQL editor and results grid, dark theme" width="800">
</p>

QAPS is a lightweight desktop client for everyday MySQL and MariaDB work: connect, write a query, browse the schema and read the results, without the weight of a full database IDE. It is built with [Tauri 2](https://tauri.app), Rust and Angular, so it starts fast and stays small.

One rule drives the design: **the interface describes what really happened.** "Cancellation requested" is not "query cancelled", and a connection lost in the middle of a write is not a failed write. When QAPS can't know the final state of the database, it says so instead of guessing, and it never retries a statement on its own.

## Features

- **Connection profiles** with an environment label (local, development, staging, production). A *protected* profile asks for confirmation before every statement. TLS modes from *verify identity* (the default) to *disabled*, and passwords kept in the OS keychain (macOS Keychain, Secret Service, Windows Credential Manager) or only for the session.
- **Schema explorer** for databases, tables, views and columns, with a filter. Double-click a table to open it in its own tab, with **Data** and **Structure** views (columns, indexes, foreign keys, `CREATE TABLE`). Changes from the Structure view open as an `ALTER TABLE` you can read before running it.
- **SQL editor** (CodeMirror 6) with schema-aware completion: tables, columns, aliases, `*` expansion, `INSERT` column lists and `JOIN … ON` conditions from foreign keys.
- **Streaming results grid** that stays responsive on large results. Values are shown exactly as the server sent them: `DECIMAL` and big `BIGINT` never pass through a JavaScript number, fractional seconds are kept, and `NULL` is never confused with an empty string. Statements that return several result sets (such as `CALL`) get one grid each.
- **Stop that tells the truth.** Stop sends `KILL QUERY` on a separate connection and reports whether the server confirmed it. Query and connect timeouts are per profile.
- **Export**: copy cells, rows or a selection, export the loaded rows to CSV, or run a query straight into a CSV file with no row limit.
- **Safety nets**: an open transaction is shown in the toolbar; closing a tab, switching connection or quitting with an open transaction, a running statement or unsaved text asks first. Tabs saved with `Ctrl+S` / `⌘S` come back after a restart, and quitting offers to save the rest.
- **Query history** with search, kept locally, with retention settings and the option not to store SQL text at all.
- **Light and dark themes**, full keyboard use (`Ctrl+/` or `⌘/` lists the shortcuts) and screen-reader labels.
- **No telemetry.** Nothing leaves your machine except the connections you open.

<table>
  <tr>
    <td><img src="docs/screenshots/autocomplete.png" alt="Completion suggesting the join condition from a foreign key"></td>
    <td><img src="docs/screenshots/table-structure.png" alt="Table tab, Structure view, light theme"></td>
  </tr>
  <tr>
    <td align="center"><sub>Completion knows your foreign keys</sub></td>
    <td align="center"><sub>Table structure, light theme</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/production-confirm.png" alt="Confirmation before running a statement on a protected production connection"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Protected connections confirm every statement</sub></td>
  </tr>
</table>

## Download

Get the latest build from the [Releases page](https://github.com/michelefenu/qaps/releases). Each release lists `SHA256SUMS.txt` for checking the downloads.

| System | File | Install |
|---|---|---|
| Ubuntu / Debian | `QAPS_<version>_amd64.deb` | `sudo apt install ./QAPS_<version>_amd64.deb` |
| Fedora / RHEL | `QAPS-<version>-1.x86_64.rpm` | `sudo dnf install ./QAPS-<version>-1.x86_64.rpm` |
| Other Linux | `QAPS_<version>_amd64.AppImage` | `chmod +x QAPS_*.AppImage`, then run it |
| macOS 11+ | `QAPS_<version>_universal.dmg` | Open the `.dmg` and drag QAPS to Applications |
| Windows 10/11 | `QAPS_<version>_x64_en-US.msi` or `QAPS_<version>_x64-setup.exe` | Run the installer |

**The builds are not signed yet**, so the OS warns the first time:

- **macOS:** Control-click QAPS in Applications → Open, or run `xattr -dr com.apple.quarantine /Applications/QAPS.app`.
- **Windows:** SmartScreen says the publisher is unknown: More info → Run anyway.

**On Linux** QAPS needs WebKitGTK 4.1 and GTK 3; the `.deb` and `.rpm` install them for you. The AppImage expects them on the system, plus FUSE 2 (or set `APPIMAGE_EXTRACT_AND_RUN=1`). To remember passwords, a Secret Service provider such as GNOME Keyring or KWallet must be running; without one, passwords are kept for the session only.

## Supported

| | |
|---|---|
| **Servers** | MySQL 8.0 and 8.4; MariaDB 11.4 LTS |
| **Linux** | Ubuntu 22.04+, Debian 12+, Fedora 40+ (x86_64) |
| **macOS** | 11 Big Sur or later, Apple silicon and Intel (one universal build) |
| **Windows** | 10 (with WebView2) and 11, x64 |

Every package is installed, started and uninstalled by CI before it is published.

## Known limitations

- **One statement per run.** Scripts, `DELIMITER` and multi-statement batches are refused before anything runs.
- **Results are capped** in the grid (100,000 rows or 32 MiB by default, configurable); use *Run to CSV file* for more. Long text and binary values show a preview.
- **No editing of result data**, no visual table designer, no import.
- **Completion** reads the schema and scans `FROM`/`JOIN`; it doesn't fully parse SQL.
- **Stop** relies on `KILL QUERY`: if the account may not use it or the network drops, QAPS says the cancel couldn't be confirmed rather than pretending it worked.
- **MariaDB:** `JSON` columns arrive as text, exactly as stored.

## Build from source

You need the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS, Node.js 24 and Rust through `rustup` (the toolchain is pinned in `src-tauri/rust-toolchain.toml`).

```sh
npm ci
npx tauri dev      # run in development
npx tauri build    # build the installers for your OS into src-tauri/target/release/bundle/
```

On Debian or Ubuntu the system packages are:

```sh
sudo apt install libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev \
  libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev \
  build-essential curl wget file
```

### Tests

```sh
npm test                    # frontend unit tests
npm run lint && npm run typecheck
cd src-tauri && cargo test  # backend; the MySQL suites skip themselves without a server
```

For the integration suites, start MySQL 8.4, MariaDB 11.4 and toxiproxy with Docker:

```sh
docker compose -f dev/docker-compose.yml up -d --wait
cd src-tauri
QAPS_TEST_MYSQL_URL=mysql://qaps:qaps@127.0.0.1:33306/qaps_test \
QAPS_TEST_TOXIPROXY=127.0.0.1:8474 cargo test
```

## Documentation

The specs and design notes are in [`docs/`](docs/README.md): product and UX specifications, technical architecture, the decision log and benchmarks.

## License

[MIT](LICENSE)
