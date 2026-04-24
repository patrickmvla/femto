import { renderProbeLogMarkdown } from "@femto/mcp-server";
import type { TestCaseFrontmatterT } from "@femto/pack-schema";

export interface SyntheticProbeLog {
  markdown: string;
  per_turn_timestamps: string[];
}

function syntheticTimestamp(createdDate: string, turnIndex: number): string {
  // Test case `created` is an ISO date like "2026-04-23". Synthesize
  // deterministic per-turn timestamps at 60s intervals starting at 10:00 UTC
  // so output is stable across runs.
  const base = new Date(`${createdDate}T10:00:00Z`);
  const ts = new Date(base.getTime() + turnIndex * 60_000);
  return ts.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function renderTestCaseProbeLog(
  tc: TestCaseFrontmatterT,
): SyntheticProbeLog {
  const timestamps: string[] = [];
  const turns = tc.turns.map((t) => {
    const recorded_at = syntheticTimestamp(tc.created, t.turn_index);
    timestamps.push(recorded_at);
    return {
      turn_index: t.turn_index,
      question: t.probe_prompt,
      engineer_response: t.engineer_response,
      kcs_touched: t.kcs_touched,
      recorded_at,
    };
  });
  return {
    markdown: renderProbeLogMarkdown(turns),
    per_turn_timestamps: timestamps,
  };
}
