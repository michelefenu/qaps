#!/usr/bin/env bash
# Install → smoke → uninstall for the macOS .dmg (B20, D030).
#   dev/release/smoke-macos.sh path/to/Threshold\ SQL_*.dmg
# Installs into a temporary folder (never /Applications), runs the installed app with
# THRESHOLD_SMOKE_OUT, checks its report, then removes it and checks nothing is left.
set -euo pipefail

dmg="${1:?usage: smoke-macos.sh <file.dmg>}"
work="$(mktemp -d)"
mount="$work/mnt"
apps="$work/Applications"
report="$work/smoke.json"
mkdir -p "$mount" "$apps"
cleanup() { hdiutil detach "$mount" -quiet 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT

echo "== install"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount" -quiet
app="$(find "$mount" -maxdepth 1 -name '*.app' -print -quit)"
[[ -n "$app" ]] || { echo "no .app in the image"; exit 1; }
cp -R "$app" "$apps/"
hdiutil detach "$mount" -quiet
installed="$apps/$(basename "$app")"
binary="$installed/Contents/MacOS/threshold-sql"
[[ -x "$binary" ]] || { echo "missing $binary"; exit 1; }
plutil -extract CFBundleIdentifier raw "$installed/Contents/Info.plist"
plutil -extract LSMinimumSystemVersion raw "$installed/Contents/Info.plist"

echo "== smoke"
set +e
THRESHOLD_SMOKE_OUT="$report" perl -e 'alarm 120; exec { $ARGV[0] } @ARGV or die "exec: $!"' "$binary" >/dev/null 2>&1
code=$?
set -e
[[ -s "$report" ]] || { echo "smoke failed: no report (exit $code)"; exit 1; }
cat "$report"; echo
grep -q '"ok": true' "$report" && [[ $code -eq 0 ]] || { echo "smoke failed (exit $code)"; exit 1; }

echo "== uninstall"
rm -rf "$installed"
[[ ! -e "$installed" ]] || { echo "app still present"; exit 1; }
echo "ok: installed, smoke-tested and removed"
