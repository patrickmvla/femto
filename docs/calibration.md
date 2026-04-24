# Pack calibration with `femto-harness`

The harness measures a pack's grader AUC / FPR / TPR against its test cases and selects a threshold for the gate. It runs on your laptop or on a release-gate runner. It is **not** per-PR CI.

## Prerequisites

1. **Install the Claude Code CLI** if you don't have it already. See https://code.claude.com.
2. **Generate a subscription-bound OAuth token.** Run once:
   ```bash
   claude setup-token
   ```
   Copy the token that prints. This is a persistent credential tied to **your** Claude Code subscription — it is not an Anthropic API key, and it bills your subscription, not a pay-per-token account.
3. **Export the token** in whatever shell will run the harness:
   ```bash
   export CLAUDE_CODE_OAUTH_TOKEN="<paste>"
   ```
4. **Install the femto plugin** in the Claude Code instance the harness will shell into. The harness delegates to the plugin's `femto-grader` subagent; if the plugin isn't installed, delegation cannot resolve.

### Security note

`CLAUDE_CODE_OAUTH_TOKEN` is a personal credential. Do **not**:

- Commit it to a repo.
- Paste it into a shared CI environment where untrusted collaborators can read the secrets.
- Embed it in a plugin distribution.

If you want calibration in CI, provision the CI's own dedicated subscription and its own token — do not reuse your personal one.

## Running

### Dry run (no pack.json changes)

```bash
bunx femto-harness run packs/multi-tenancy
```

Writes `packs/multi-tenancy/.harness/report.json`. This directory is gitignored by default — to publish the report, `git add -f packs/multi-tenancy/.harness/report.json`.

### Full calibration (updates pack.json)

```bash
bunx femto-harness calibrate packs/multi-tenancy
```

Same as `run`, plus updates these fields in `pack.json`:

- `measured_fpr`
- `measured_tpr`
- `measured_auc`
- `threshold`
- `last_measured`
- `measurement_version` (incremented)

### Options

- `--claude-bin <path>` — override the path to the `claude` CLI.
- `--timeout-ms <n>` — per-test-case timeout (default 600000 = 10 minutes).
- `--grader-model <name>` — grader model name recorded in the report (default `claude-opus-4-7`). This field is advisory; it does not change which model the subagent actually uses (that is determined by the subagent's `SKILL.md`).

## The three mandatory conditions

Per vault decision [[harness-grader-invocation-claude-code-oauth-headless]], every harness run honors three disclosure conditions. You cannot opt out; they are load-bearing for the honest-rate commitment in `[[gate-1-strong-with-transparency]]`.

### 1. Disclosure label in report.json

Every report carries:

```json
"grader_invocation": "harness-delegated",
"reads_path": "synthetic_or_empty"
```

When the metrics page renders this report, these labels must sit next to any published FPR/TPR/AUC number. They tell readers the measurement is harness-path, not production-path.

### 2. Fidelity spot-check before first `alpha → stable`

Before promoting a pack from `status: alpha` to `status: stable`, run ≥3 test cases through a real interactive Claude Code session with the plugin installed. Capture each session's `grader.md` (at `.femto/session-<id>/grader.md`). Compare per-turn correctness against what the harness measured.

If the two paths agree to within `|ΔAUC| ≤ 0.05`, record your findings at `packs/<pack-id>/.harness/spot-check.md`. The `calibrate` command warns (does not auto-block) if you try to promote a pack to stable without this file present.

Spot-check template:

```markdown
# Fidelity spot-check — <pack-id>

Date: <YYYY-MM-DD>
Cases checked: <test_case_id>, <test_case_id>, <test_case_id>

## Results

| test_case | turn_index | harness_predicted | real_predicted | delta |
|-----------|------------|-------------------|----------------|-------|
| …         | …          | …                 | …              | …     |

## Aggregate

- Harness AUC: <value>
- Real AUC:    <value>
- |ΔAUC|:       <value>

## Verdict

<pass / investigate>

## Notes

<anything surprising>
```

### 3. Delegation-failure-rate tracking

Every report carries `delegation_failure_rate` — the fraction of test cases where the main agent failed to produce a valid `grader.md`. If this rate exceeds 20%, the report is flagged `"caveat": "high_delegation_failure"`. The harness does not auto-block; read the caveat and decide whether to tune the delegation prompt or retry.

Delegation can fail three ways:

- `no_grader_md` — main agent did not write the file (inline-answered, timed out, errored).
- `malformed_grader_md` — file exists but YAML frontmatter didn't parse or didn't match the Zod schema.
- `ok` — file parsed cleanly.

## Rate-limit awareness

`claude -p` runs bill against the same Claude Code subscription as your interactive work session. Both compete for the same tokens-per-minute and requests-per-minute budget. Schedule calibration runs away from active interactive work — overnight, during a break, or on a release-gate runner.

A single pack calibration run is typically ≥50 test cases × Opus turns each, so expect tens of minutes of wall time and a meaningful slice of your daily usage cap.

## Troubleshooting

### `preflight: CLAUDE_CODE_OAUTH_TOKEN is not set`

Run `claude setup-token`, paste the printed token into `export CLAUDE_CODE_OAUTH_TOKEN=<paste>`, retry.

### `preflight: claude --version did not exit cleanly`

Install the Claude Code CLI (https://code.claude.com) or pass `--claude-bin /abs/path/to/claude` if it isn't on PATH.

### `preflight: could not locate .claude-plugin/plugin.json`

Run the harness from within the femto plugin's working tree (the directory containing `.claude-plugin/plugin.json`). The harness walks up from your pack directory looking for it.

### `delegation_failure_rate: 100%` or high caveat flag

The main agent is answering inline instead of delegating to the `femto-grader` subagent. Likely causes:

1. The plugin isn't installed in the Claude Code instance `claude -p` is using. Install with `/plugin install femto@<marketplace>` and re-run.
2. The delegation prompt is being reformulated by the main agent. Check the harness's delegation prompt in `packages/harness/src/grader-runner.ts` — if it's consistently reinterpreted, tighten its wording.
3. The grader subagent is failing to write to the output path. Check `packs/<pack-id>/.harness/tmp/` for partial files.
