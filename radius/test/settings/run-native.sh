#!/bin/bash
# Default: unshown lifecycle checks. To include real standalone modal/delegate
# regressions, run inside virtual-display-run with
# RADIUS_TEST_STANDALONE_IMPORT_CLOSE=1, BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION=1,
# and BROWSER_SHELL_INITIAL_WINDOW_BOUNDS=x,y,width,height from that lease's
# CODEX_VIRTUAL_DISPLAY_BOUNDS_* values. This also exercises the real Settings
# host with nested import waits. The fixture refuses an absent/stale lease.
set -euo pipefail
cd "$(dirname "$0")/../.."
headers="${RADIUS_NODE_HEADERS:-$(dirname "$(command -v node)")/../include/node}"
if [[ ! -f "$headers/node_api.h" ]]; then
  echo 'Set RADIUS_NODE_HEADERS to a directory containing node_api.h.' >&2
  exit 1
fi
output="$(mktemp -d "${TMPDIR:-/tmp}/radius-settings.XXXXXX")"
trap 'rm -rf "$output"' EXIT

tests=(settings-design-system nux-import-navigation browser-import-cancellation settings-import-presentation)
run_test() {
  local name="$1"
  shift
  echo "=== $name"
  clang++ -fobjc-arc -std=c++20 -mmacosx-version-min=13.0 -I"$headers" \
    "native/macos-settings/tests/$name.mm" -o "$output/$name" \
    -framework AppKit -framework CoreImage -framework CoreText -framework QuartzCore \
    -framework Metal -framework Security -framework SecurityInterface -framework UniformTypeIdentifiers \
    -Wl,-undefined,dynamic_lookup || return 1
  "$output/$name" "$@"
}

if [[ "${1:-all}" == all ]]; then
  result=0
  for name in "${tests[@]}"; do run_test "$name" || result=1; done
  exit "$result"
else
  for name in "${tests[@]}"; do
    if [[ "$name" == "$1" ]]; then run_test "$@"; exit 0; fi
  done
  echo "Expected all or one of: ${tests[*]}" >&2
  exit 2
fi
