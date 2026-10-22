#!/usr/bin/env bash
# Install → smoke → uninstall for a Linux package (B20, D030). Package commands use sudo
# unless already root (containers); the app runs as the calling user:
#   dev/release/smoke-linux.sh deb      path/to/*.deb       # Debian/Ubuntu, via apt
#   dev/release/smoke-linux.sh rpm      path/to/*.rpm       # Fedora/RHEL, via dnf
#   dev/release/smoke-linux.sh appimage path/to/*.AppImage  # any distro, no install
# Needs Xvfb (xvfb-run) for the window. Checks the installed app's own report
# (THRESHOLD_SMOKE_OUT) and that uninstalling leaves no binary behind.
set -euo pipefail

kind="${1:?usage: smoke-linux.sh deb|rpm|appimage <file>}"
file="$(realpath "${2:?missing package file}")"
work="$(mktemp -d)"
report="$work/smoke.json"
trap 'rm -rf "$work"' EXIT
as_root() { if [[ $EUID -eq 0 ]]; then "$@"; else sudo "$@"; fi; }
# Software rendering under Xvfb: WebKitGTK's GPU paths are not available there.
export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1

smoke() {
  echo "== smoke: $*"
  set +e
  THRESHOLD_SMOKE_OUT="$report" timeout 180 xvfb-run -a -s "-screen 0 1280x800x24" "$@" >"$work/app.log" 2>&1
  local code=$?
  set -e
  if [[ ! -s "$report" ]]; then
    echo "smoke failed: no report (exit $code)"; tail -40 "$work/app.log"; exit 1
  fi
  cat "$report"; echo
  grep -q '"ok": true' "$report" && [[ $code -eq 0 ]] || { echo "smoke failed (exit $code)"; exit 1; }
}

case "$kind" in
  deb)
    echo "== install"
    as_root apt-get install -y "$file"
    dpkg -s threshold-sql | grep -E '^(Version|Depends):'
    bin="$(command -v threshold-sql)"
    smoke "$bin"
    echo "== uninstall"
    as_root apt-get remove -y threshold-sql
    [[ ! -e "$bin" ]] || { echo "$bin still present"; exit 1; }
    ;;
  rpm)
    echo "== install"
    as_root dnf install -y "$file"
    rpm -q threshold-sql
    bin="$(command -v threshold-sql)"
    smoke "$bin"
    echo "== uninstall"
    as_root dnf remove -y threshold-sql
    [[ ! -e "$bin" ]] || { echo "$bin still present"; exit 1; }
    ;;
  appimage)
    cp "$file" "$work/app.AppImage"
    chmod +x "$work/app.AppImage"
    # No FUSE needed: the runtime unpacks to a temporary directory.
    export APPIMAGE_EXTRACT_AND_RUN=1
    smoke "$work/app.AppImage"
    ;;
  *)
    echo "unknown kind: $kind"; exit 2 ;;
esac
echo "ok: $kind installed, smoke-tested and removed"
