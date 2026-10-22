#!/bin/bash
# Linux Secret Service check for the keyring adapter (B07), runnable from macOS via Docker:
#
#   docker run --rm -v "$PWD":/repo -v threshold-linux-target:/target -v threshold-linux-cargo:/root/.cargo \
#     debian:bookworm /repo/dev/linux/keyring-check.sh
#
# Scenarios: no D-Bus session (unavailable), gnome-keyring unlocked (round trip),
# gnome-keyring started but locked.
set -u
export DEBIAN_FRONTEND=noninteractive CARGO_TARGET_DIR=/target PATH=/root/.cargo/bin:$PATH
if ! dpkg -s gnome-keyring >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends curl ca-certificates build-essential pkg-config \
    libwebkit2gtk-4.1-dev libsoup-3.0-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
    libxdo-dev libssl-dev dbus dbus-x11 gnome-keyring >/dev/null
fi
command -v rustup >/dev/null ||
  curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none >/dev/null
cd /repo/src-tauri
cargo test --locked --test os_keyring --no-run 2>&1 | tail -1

run() {
  timeout 60 cargo test --locked --test os_keyring -- --nocapture 2>&1 |
    grep -E "^test |reported as|panicked|got |result:"
}
export -f run

echo "== 1. no D-Bus session"
env -u DBUS_SESSION_BUS_ADDRESS THRESHOLD_TEST_NO_KEYRING=1 bash -c run
echo "== 2. gnome-keyring, unlocked login keyring"
dbus-run-session -- bash -c 'printf test-password | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; sleep 1; THRESHOLD_TEST_KEYRING=1 run'
echo "== 3. gnome-keyring started, keyring locked (no unlock)"
dbus-run-session -- bash -c 'gnome-keyring-daemon --start --components=secrets >/dev/null 2>&1; sleep 1; THRESHOLD_TEST_NO_KEYRING=1 run'
