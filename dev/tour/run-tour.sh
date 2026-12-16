#!/usr/bin/env bash
# Visual tour (B25, D036), macOS: runs the dev build's /dev/tour against the compose
# database and saves a screenshot of the app window (only that window) per state.
#   npx tauri build --features ipc-bench --no-bundle
#   dev/tour/run-tour.sh [out-dir]     # default: dev/tour/shots (git-ignored)
# Uses the e2e account (QAPS_E2E_* defaults below) and the real app data dir; the
# tour removes its profile and history afterwards. QAPS_UI_TOUR=set=readme runs the README
# shots instead (dev/tour/readme-shots.sh); QAPS_TOUR_HOME gives the app a throwaway HOME.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
out="${1:-$here/shots}"
mkdir -p "$out"
rm -f "$out"/*.done
app="$root/src-tauri/target/release/qaps"
[[ -x "$app" ]] || { echo "build first: npx tauri build --features ipc-bench --no-bundle"; exit 1; }

# A locked screen gives no window pixels ("could not create image"); stop early.
locked="$(swift -e 'import CoreGraphics; let d = CGSessionCopyCurrentDictionary() as? [String: Any]; print((d?["CGSSessionScreenIsLocked"] as? Int) ?? 0)' 2>/dev/null || echo 0)"
# QAPS_TOUR_ALLOW_LOCKED=1 runs anyway, for the report's checks only (no pictures).
if [[ "$locked" == 1 && "${QAPS_TOUR_ALLOW_LOCKED:-}" != 1 ]]; then
  echo "the screen is locked: unlock it and run again (screenshots need a visible window)"
  echo "or set QAPS_TOUR_ALLOW_LOCKED=1 to run the checks without screenshots"
  exit 3
fi

export QAPS_UI_TOUR="${QAPS_UI_TOUR:-1}" QAPS_TOUR_DIR="$out"
export QAPS_E2E_HOST="${QAPS_E2E_HOST:-127.0.0.1}" QAPS_E2E_PORT="${QAPS_E2E_PORT:-33306}"
export QAPS_E2E_USER="${QAPS_E2E_USER:-qaps_e2e}"
export QAPS_E2E_PASSWORD="${QAPS_E2E_PASSWORD:-e2e-only-Sx7q-pw}"
export QAPS_IPC_BENCH_OUT="$out/report.json" QAPS_BENCH_TIMEOUT_SECS=300

# Every step that could block gets a hard limit: if this loop stalls, the app blocks on
# its full stderr pipe.
limit() { perl -e 'alarm shift; exec { $ARGV[0] } @ARGV or die "exec: $!"' "$@"; }
# Compiled once: `swift script.swift` recompiles on every call.
swiftc -O -o "$out/.winrect" "$here/winid.swift" 2>/dev/null
window_rect() { limit 5 "$out/.winrect" 2>/dev/null | head -1; }

HOME="${QAPS_TOUR_HOME:-$HOME}" caffeinate -d "$app" 2>&1 >/dev/null | while IFS= read -r line; do
  if [[ "$line" =~ shot:([a-z0-9-]+) ]]; then
    name="${BASH_REMATCH[1]}"
    rect="$(window_rect || true)"
    if [[ "$locked" == 1 ]]; then
      echo "shot $name: skipped (screen locked)"
    elif [[ -n "$rect" ]] && limit 15 screencapture -x -R "$rect" "$out/$name.png"; then
      echo "shot $name"
    else
      echo "shot $name: not captured"
    fi
    touch "$out/$name.done"
  fi
done
rm -f "$out"/*.done "$out/.winrect"
cat "$out/report.json"; echo
