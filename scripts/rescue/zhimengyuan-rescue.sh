#!/bin/bash
set -euo pipefail
RELEASE_ROOT=${RELEASE_ROOT:-data/releases}
CURRENT_LINK=${CURRENT_LINK:-data/current}

valid_releases() {
  local candidate
  for candidate in "$RELEASE_ROOT"/release-*; do
    if [[ -f "$candidate/server.mjs" && -f "$candidate/package.json" ]]; then
      readlink -e "$candidate"
    fi
  done | LC_ALL=C sort -r
}

cmd_releases() {
  local current
  current="$(readlink -e "$CURRENT_LINK")" || { echo "Missing current release" >&2; return 1; }
  if [[ ! -d "$RELEASE_ROOT" || ! -f "$current/server.mjs" || ! -f "$current/package.json" ]]; then
    echo "Missing or incomplete release" >&2
    return 1
  fi
  echo "current=$current"
  valid_releases
}

[[ ${1:-} == releases ]] || exit 2
cmd_releases
