import { describe, it, expect } from "vitest";
import { renderTestCaseProbeLog } from "../src/transcript.js";
import { renderProbeLogMarkdown } from "@femto/mcp-server";
import type { TestCaseFrontmatterT } from "@femto/pack-schema";

const SAMPLE_TC: TestCaseFrontmatterT = {
  id: "sample-case",
  pack_id: "multi-tenancy",
  kcs_in_scope: ["row-level-security"],
  probe_types: ["diagnostic"],
  authoring_source: "expert",
  author: "tester",
  created: "2026-04-23",
  adversarial: false,
  turns: [
    {
      turn_index: 1,
      probe_prompt: "What's the first check for cross-tenant reads with RLS enabled?",
      engineer_response: "Verify the USING clause is correct.",
      correctness: 0.3,
      kcs_touched: ["row-level-security"],
    },
    {
      turn_index: 2,
      probe_prompt: "What else could cause the bypass?",
      engineer_response: "If connected as the table owner, RLS is bypassed unless FORCE is set.",
      correctness: 0.9,
      kcs_touched: ["row-level-security"],
    },
  ],
};

describe("renderTestCaseProbeLog", () => {
  it("produces output byte-equal to the production renderer on equivalent turns", () => {
    const result = renderTestCaseProbeLog(SAMPLE_TC);
    const productionInput = SAMPLE_TC.turns.map((t, i) => ({
      turn_index: t.turn_index,
      question: t.probe_prompt,
      engineer_response: t.engineer_response,
      kcs_touched: t.kcs_touched,
      recorded_at: result.per_turn_timestamps[i]!,
    }));
    const expected = renderProbeLogMarkdown(productionInput);
    expect(result.markdown).toBe(expected);
  });

  it("generates deterministic synthetic timestamps at 60s intervals starting 10:00Z", () => {
    const result = renderTestCaseProbeLog(SAMPLE_TC);
    expect(result.per_turn_timestamps).toEqual([
      "2026-04-23T10:01:00Z",
      "2026-04-23T10:02:00Z",
    ]);
  });

  it("uses probe_prompt as the question and engineer_response verbatim", () => {
    const result = renderTestCaseProbeLog(SAMPLE_TC);
    expect(result.markdown).toContain(
      "What's the first check for cross-tenant reads with RLS enabled?",
    );
    expect(result.markdown).toContain("Verify the USING clause is correct.");
  });

  it("renders KCs touched per turn", () => {
    const result = renderTestCaseProbeLog(SAMPLE_TC);
    expect(result.markdown).toContain("KCs touched: row-level-security");
  });

  it("handles a single-turn test case", () => {
    const single: TestCaseFrontmatterT = {
      ...SAMPLE_TC,
      turns: [SAMPLE_TC.turns[0]!],
    };
    const result = renderTestCaseProbeLog(single);
    expect(result.per_turn_timestamps).toHaveLength(1);
    expect(result.markdown).toContain("## Turn 1");
    expect(result.markdown).not.toContain("## Turn 2");
  });
});
