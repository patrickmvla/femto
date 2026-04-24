#!/usr/bin/env bash
# PreToolUse hook: evaluate the femto gate. Fail-closed — exit 2 blocks.
#
# Contract: hook.md § C4–C8. Matcher: Edit|Write|MultiEdit|NotebookEdit|Bash.
# Inner timeout: 60s (via python signal.alarm). Outer backstop: 90s in hooks.json.
set -euo pipefail

for dep in jq python3; do
  if ! command -v "$dep" >/dev/null 2>&1; then
    printf '[femto] BLOCKED — gate evaluation missing dependency: %s\n\nTo recover: install %s (see quickstart).\n' "$dep" "$dep" >&2
    exit 2
  fi
done
if ! python3 -c 'import yaml' >/dev/null 2>&1; then
  printf '[femto] BLOCKED — gate evaluation missing Python dependency: PyYAML\n\nTo recover: pip install pyyaml\n' >&2
  exit 2
fi

payload=$(cat)
cc_session_id=$(printf '%s' "$payload" | jq -r '.session_id // empty')
cwd=$(printf '%s' "$payload" | jq -r '.cwd // empty')

if [ -z "$cc_session_id" ] || [ -z "$cwd" ]; then
  exit 0
fi

data_root="${CLAUDE_PLUGIN_DATA:-$cwd/.femto/.cc-sessions-fallback}"
active_file="$data_root/cc-sessions/$cc_session_id/active-femto-session-id"

if [ ! -f "$active_file" ]; then
  exit 0
fi

femto_session_id=$(cat "$active_file")
export FEMTO_SESSION_ID="$femto_session_id"
export FEMTO_CWD="$cwd"
export FEMTO_PLUGIN_ROOT="${CLAUDE_PLUGIN_ROOT:-}"

python3 <<'PY_EOF'
import json, os, signal, sys
from pathlib import Path
import yaml

def timeout_handler(signum, frame):
    print("[femto] BLOCKED — gate evaluation timed out after 60s; recovery: check filesystem, restart Claude Code if persistent", file=sys.stderr)
    sys.exit(2)

signal.signal(signal.SIGALRM, timeout_handler)
signal.alarm(60)

sid = os.environ["FEMTO_SESSION_ID"]
cwd = os.environ["FEMTO_CWD"]
plugin_root = os.environ.get("FEMTO_PLUGIN_ROOT", "")

def fmt_non_gate(reason, skill):
    msg = (
        "[femto] BLOCKED — session not in gradable state.\n\n"
        f"{reason}\n\n"
        "To recover:\n"
        f"  {skill}\n"
        "  /femto:status        — show what's missing\n"
    )
    print(msg, end="", file=sys.stderr)
    sys.exit(2)

def fmt_gate_failure(failing, pack_id, sid):
    lines = [f"[femto] BLOCKED — gate not yet satisfied for pack `{pack_id}`.", ""]
    for kc, mastery, threshold in failing:
        if mastery is None:
            lines.append(f"Required KC `{kc}` missing grader verdict; recovery: /femto:retry-probe")
        else:
            lines.append(f"Required KC `{kc}` measured mastery {mastery:.2f}, below threshold {threshold:.2f}.")
    lines += ["", f"Per-KC reasoning: .femto/session-{sid}/grader.md", "",
              "To recover:",
              "  /femto:retry-probe   — re-engage with new probe questions",
              "  /femto:status        — show full session state", ""]
    print("\n".join(lines), end="", file=sys.stderr)
    sys.exit(2)

state_path = Path(cwd) / ".femto" / f"session-{sid}" / "state.json"
try:
    state = json.loads(state_path.read_text())
except Exception:
    print("[femto] BLOCKED — session state unreadable; recovery: /femto:status", file=sys.stderr)
    sys.exit(2)

phase = state.get("phase", "")
pack_id = state.get("pack_id", "")

if phase == "reads_pending":
    rid = next((r for r, rs in (state.get("reads_status") or {}).items()
                if (rs or {}).get("state") in ("missing", "malformed")), None)
    reason = (f"Required read `{rid}` is missing or malformed (retries exhausted)."
              if rid else "Required reads not yet fulfilled.")
    fmt_non_gate(reason, "/femto:retry-reads   — re-run reads validation")
elif phase in ("probe_active", "grader_pending"):
    fmt_non_gate(
        "grader.md absent — probe not yet completed or grader subagent has not been invoked.",
        "/femto:retry-probe   — re-engage with probe questions",
    )
elif phase == "failed":
    reason = state.get("failure_reason", "unknown")
    fmt_non_gate(
        f"Session marked failed: {reason}.",
        "/femto:retry-probe   — re-engage with probe questions",
    )
elif phase != "graded":
    fmt_non_gate(
        f"Session in unrecognized phase: {phase}.",
        "/femto:status        — inspect state",
    )

pack_json_path = Path(plugin_root) / "packs" / pack_id / "pack.json"
try:
    pack = json.loads(pack_json_path.read_text())
except Exception:
    print(f"[femto] BLOCKED — pack {pack_id} not found at plugin root", file=sys.stderr)
    sys.exit(2)

threshold = pack.get("threshold")
required = pack.get("required_for_gating", []) or []

grader_md_path = Path(cwd) / ".femto" / f"session-{sid}" / "grader.md"
if not grader_md_path.exists():
    fmt_non_gate(
        "grader.md absent — probe not yet completed or grader subagent has not been invoked.",
        "/femto:retry-probe   — re-engage with probe questions",
    )

raw = grader_md_path.read_text()
if not raw.startswith("---"):
    fmt_non_gate(
        "grader.md unparseable after retry. Re-running probe is the recovery path.",
        "/femto:retry-probe   — re-engage with probe questions",
    )
parts = raw.split("---", 2)
if len(parts) < 3:
    fmt_non_gate(
        "grader.md unparseable after retry. Re-running probe is the recovery path.",
        "/femto:retry-probe   — re-engage with probe questions",
    )
try:
    frontmatter = yaml.safe_load(parts[1]) or {}
except Exception:
    fmt_non_gate(
        "grader.md unparseable after retry. Re-running probe is the recovery path.",
        "/femto:retry-probe   — re-engage with probe questions",
    )

per_kc = (frontmatter.get("per_kc_mastery") or {}) if isinstance(frontmatter, dict) else {}
failing = []
for kc in required:
    entry = per_kc.get(kc) or {}
    m = entry.get("mastery_probability") if isinstance(entry, dict) else None
    if m is None:
        failing.append((kc, None, threshold))
    elif isinstance(threshold, (int, float)) and m < threshold:
        failing.append((kc, m, threshold))

if failing:
    fmt_gate_failure(failing, pack_id, sid)

sys.exit(0)
PY_EOF
