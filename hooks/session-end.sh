#!/usr/bin/env bash
# SessionEnd hook: best-effort cleanup of the cc_session_id bookkeeping.
# Reaper sweep (MCP server) backstops any missed cleanup.
#
# Contract: hook.md § C3. Always exit 0.
set -euo pipefail

if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

payload=$(cat)
cc_session_id=$(printf '%s' "$payload" | jq -r '.session_id // empty')

if [ -z "$cc_session_id" ]; then
  exit 0
fi

data_root="${CLAUDE_PLUGIN_DATA:-$PWD/.femto/.cc-sessions-fallback}"
target="$data_root/cc-sessions/$cc_session_id"

if [ -d "$target" ]; then
  rm -rf "$target" 2>/dev/null || true
fi

exit 0
