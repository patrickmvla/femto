#!/usr/bin/env bash
# bump-version.sh — keep femto's three version fields in lockstep.
#
# Updates:
#   .claude-plugin/plugin.json           .version
#   .claude-plugin/marketplace.json      .plugins[0].version
#   .mcp.json                            .mcpServers.femto.env.FEMTO_PLUGIN_VERSION
#
# Usage:
#   scripts/bump-version.sh <semver>        # e.g. 0.2.0
#   scripts/bump-version.sh --show          # print current versions, no writes
#
# Does NOT commit, tag, or push. Print the follow-up commands on success.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN_JSON="$REPO_ROOT/.claude-plugin/plugin.json"
MARKETPLACE_JSON="$REPO_ROOT/.claude-plugin/marketplace.json"
MCP_JSON="$REPO_ROOT/.mcp.json"

require() {
  command -v "$1" >/dev/null 2>&1 || { echo "bump-version: missing dependency '$1'" >&2; exit 2; }
}
require jq

for f in "$PLUGIN_JSON" "$MARKETPLACE_JSON" "$MCP_JSON"; do
  [[ -f "$f" ]] || { echo "bump-version: file not found: $f" >&2; exit 2; }
done

current_plugin() { jq -r '.version' "$PLUGIN_JSON"; }
current_marketplace() { jq -r '.plugins[0].version' "$MARKETPLACE_JSON"; }
current_mcp() { jq -r '.mcpServers.femto.env.FEMTO_PLUGIN_VERSION' "$MCP_JSON"; }

show_versions() {
  printf '%-40s %s\n' ".claude-plugin/plugin.json"          "$(current_plugin)"
  printf '%-40s %s\n' ".claude-plugin/marketplace.json"     "$(current_marketplace)"
  printf '%-40s %s\n' ".mcp.json (FEMTO_PLUGIN_VERSION)"    "$(current_mcp)"
}

if [[ $# -eq 0 ]]; then
  echo "bump-version: no version supplied" >&2
  echo "Usage: $0 <semver> | $0 --show" >&2
  exit 2
fi

if [[ "$1" == "--show" || "$1" == "-s" ]]; then
  show_versions
  exit 0
fi

NEW_VERSION="$1"

# Loose semver guard: N.N.N with optional prerelease/build. Good enough to
# catch typos; intentionally not a strict PEG.
if ! [[ "$NEW_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]]; then
  echo "bump-version: '$NEW_VERSION' does not look like semver (N.N.N[-pre][+build])" >&2
  exit 2
fi

echo "before:"
show_versions
echo

write_json() {
  # Atomic-ish: jq to tmp, mv over original.
  local path="$1"; shift
  local tmp
  tmp="$(mktemp "${path}.XXXXXX")"
  jq "$@" "$path" > "$tmp"
  mv "$tmp" "$path"
}

write_json "$PLUGIN_JSON"       --arg v "$NEW_VERSION" '.version = $v'
write_json "$MARKETPLACE_JSON"  --arg v "$NEW_VERSION" '.plugins[0].version = $v'
write_json "$MCP_JSON"          --arg v "$NEW_VERSION" '.mcpServers.femto.env.FEMTO_PLUGIN_VERSION = $v'

echo "after:"
show_versions
echo
echo "next:"
echo "  git add .claude-plugin/plugin.json .claude-plugin/marketplace.json .mcp.json"
echo "  git commit -m \"chore: bump femto to v$NEW_VERSION\""
echo "  git tag v$NEW_VERSION"
echo "  git push origin main v$NEW_VERSION"
