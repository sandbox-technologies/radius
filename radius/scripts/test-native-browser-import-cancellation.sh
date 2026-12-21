#!/bin/bash
# Default: unshown lifecycle checks. To include real standalone modal/delegate
# regressions, run inside virtual-display-run with
# RADIUS_TEST_STANDALONE_IMPORT_CLOSE=1, BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION=1,
# and BROWSER_SHELL_INITIAL_WINDOW_BOUNDS=x,y,width,height from that lease's
# CODEX_VIRTUAL_DISPLAY_BOUNDS_* values.
# The fixture refuses an absent/stale lease.
set -euo pipefail
radius_root="$(cd "$(dirname "$0")/.." && pwd)"
default_headers="$(dirname "$(command -v node)")/../include/node"
headers="${RADIUS_NODE_HEADERS:-$default_headers}"
if [[ ! -f "$headers/node_api.h" ]]; then
  echo 'Set RADIUS_NODE_HEADERS to a directory containing node_api.h.' >&2
  exit 1
fi
output="$(mktemp -d "${TMPDIR:-/tmp}/radius-import-cancel.XXXXXX")"
trap 'rm -rf "$output"' EXIT
clang++ -fobjc-arc -std=c++20 -mmacosx-version-min=13.0 -I"$headers" \
  "$radius_root/native/macos-settings/tests/browser-import-cancellation.mm" -o "$output/test" \
  -framework AppKit -framework CoreImage -framework CoreText -framework QuartzCore \
  -framework Metal -framework Security -framework SecurityInterface -framework UniformTypeIdentifiers \
  -Wl,-undefined,dynamic_lookup
cd "$radius_root"
"$output/test"
