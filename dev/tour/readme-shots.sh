#!/usr/bin/env bash
# README screenshots, macOS: loads dev/demo/shop.sql into the compose MySQL, runs the
# tour's `readme` set with a throwaway HOME (so the sidebar shows only the demo profile)
# and writes 1600 px wide PNGs to docs/screenshots/.
#   docker compose -f dev/docker-compose.yml up -d --wait
#   npx tauri build --features ipc-bench --no-bundle
#   dev/tour/readme-shots.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$root/docs/screenshots"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

docker compose -f "$root/dev/docker-compose.yml" exec -T mysql \
  mysql -uroot -pqaps-root < "$root/dev/demo/shop.sql" 2>/dev/null
mkdir -p "$tmp/home" "$tmp/shots"
QAPS_UI_TOUR=set=readme QAPS_TOUR_HOME="$tmp/home" \
  QAPS_E2E_USER=analyst QAPS_E2E_PASSWORD=analyst-demo \
  "$root/dev/tour/run-tour.sh" "$tmp/shots"
mkdir -p "$out"
for f in "$tmp"/shots/*.png; do
  sips -Z 1600 "$f" --out "$out/$(basename "$f")" >/dev/null
done
ls -l "$out"
