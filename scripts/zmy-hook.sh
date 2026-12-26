#!/usr/bin/env bash
# 执梦园外部 CLI 钩子脚本：回合前记录 Git 树快照，回合后将代码改动收据推送到执梦园收件箱。
# 用法：
#   bash scripts/zmy-hook.sh pre  [cwd]
#   bash scripts/zmy-hook.sh post [cwd] [title] [provider]
# 环境变量：ZHIMENGYUAN_URL（默认 http://127.0.0.1:3210/zhimengyuan）、ZHIMENGYUAN_COOKIE 或 ZHIMENGYUAN_TOKEN
set -euo pipefail

ACTION="${1:-}"
CWD="${2:-$PWD}"
TITLE="${3:-外部 CLI 代码改动}"
PROVIDER="${4:-hook}"
BASE_URL="${ZHIMENGYUAN_URL:-http://127.0.0.1:3210/zhimengyuan}"
STATE_FILE="${TMPDIR:-/tmp}/zmy-hook-base-$(printf '%s' "$CWD" | sha256sum | cut -c1-12).tree"

snapshot_tree() {
  local root idx
  root="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || return 1
  idx="$(mktemp)"
  trap 'rm -f "$idx"' RETURN
  git -C "$root" -c core.hooksPath=/dev/null -c core.fsmonitor=false rev-parse --verify -q HEAD >/dev/null 2>&1 && \
    GIT_INDEX_FILE="$idx" git -C "$root" -c core.hooksPath=/dev/null read-tree HEAD
  GIT_INDEX_FILE="$idx" git -C "$root" -c core.hooksPath=/dev/null add -A
  GIT_INDEX_FILE="$idx" git -C "$root" -c core.hooksPath=/dev/null write-tree
}

case "$ACTION" in
  pre)
    snapshot_tree "$CWD" > "$STATE_FILE"
    ;;
  post)
    [[ -f "$STATE_FILE" ]] || exit 0
    BASE_TREE="$(tr -d '[:space:]' < "$STATE_FILE")"
    rm -f "$STATE_FILE"
    [[ "$BASE_TREE" =~ ^[0-9a-fA-F]{40}$ ]] || exit 0
    HEAD_TREE="$(snapshot_tree "$CWD" || true)"
    [[ -n "$HEAD_TREE" && "$HEAD_TREE" != "$BASE_TREE" ]] || exit 0
    PAYLOAD="$(node -e 'console.log(JSON.stringify({cwd:process.argv[1],baseTree:process.argv[2],title:process.argv[3],provider:process.argv[4]}))' "$CWD" "$BASE_TREE" "$TITLE" "$PROVIDER")"
    AUTH_ARGS=()
    [[ -n "${ZHIMENGYUAN_TOKEN:-}" ]] && AUTH_ARGS+=(-H "Authorization: Bearer ${ZHIMENGYUAN_TOKEN}")
    [[ -n "${ZHIMENGYUAN_COOKIE:-}" ]] && AUTH_ARGS+=(-H "Cookie: ${ZHIMENGYUAN_COOKIE}")
    curl -fsS -X POST "${BASE_URL%/}/api/receipts/hook" \
      -H "Content-Type: application/json" \
      "${AUTH_ARGS[@]}" \
      -d "$PAYLOAD" >/dev/null
    ;;
  *)
    echo "Usage: $0 {pre|post} [cwd] [title] [provider]" >&2
    exit 2
    ;;
esac
