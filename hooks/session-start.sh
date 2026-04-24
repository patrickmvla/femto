#!/usr/bin/env bash
# SessionStart hook: record cc_session_id bookkeeping so the MCP server
# can bind a femto session to the current Claude Code tab.
#
# Contract: hook.md § C2. Fail-open: never exit non-zero here (blocking
# SessionStart would block Claude Code from starting).
set -euo pipefail

if ! command -v jq >/dev/null 2>&1; then
  printf '[femto] jq not found; install jq before using femto plugin (see quickstart)\n' >&2
  exit 0
fi

payload=$(cat)
cc_session_id=$(printf '%s' "$payload" | jq -r '.session_id // empty')
cwd=$(printf '%s' "$payload" | jq -r '.cwd // empty')

if [ -z "$cc_session_id" ] || [ -z "$cwd" ]; then
  printf '[femto] session-start: missing session_id or cwd in payload; skipping bookkeeping\n' >&2
  exit 0
fi

data_root="${CLAUDE_PLUGIN_DATA:-$cwd/.femto/.cc-sessions-fallback}"
target="$data_root/cc-sessions/$cc_session_id"

if ! mkdir -p "$target" 2>/dev/null; then
  printf '[femto] session-start: failed to create %s; bookkeeping unavailable\n' "$target" >&2
  exit 0
fi

printf '%s\n' "$cwd" > "$target/cwd" 2>/dev/null || true
date -u +%Y-%m-%dT%H:%M:%SZ > "$target/started" 2>/dev/null || true

exit 0
