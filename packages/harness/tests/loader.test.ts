import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  loadPack,
  PackValidationError,
  TestCaseLoadError,
} from "../src/loader.js";

const REAL_PACK = path.resolve(__dirname, "../../../packs/multi-tenancy");

function stagePackFrom(src: string): string {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), "femto-harness-pack-"));
  fs.cpSync(src, dst, { recursive: true });
  return dst;
}

describe("loadPack", () => {
  it("loads packs/multi-tenancy with 2 KCs and 2 test cases", () => {
    const loaded = loadPack(REAL_PACK);
    expect(loaded.pack.id).toBe("multi-tenancy");
    expect(loaded.pack.kcs.sort()).toEqual(
      ["row-level-security", "tenant-scoping"].sort(),
    );
    expect(loaded.test_cases).toHaveLength(2);
    const ids = loaded.test_cases.map((t) => t.frontmatter.id).sort();
    expect(ids).toEqual(["rls-force-missing", "tenant-pool-leak"]);
  });

  it("orders test cases alphabetically by filename for determinism", () => {
    const loaded = loadPack(REAL_PACK);
    const fileOrder = loaded.test_cases.map((t) =>
      path.basename(t.source_path),
    );
    const sorted = [...fileOrder].sort();
    expect(fileOrder).toEqual(sorted);
  });

  it("throws PackValidationError when pack.json is malformed", () => {
    const staged = stagePackFrom(REAL_PACK);
    fs.writeFileSync(path.join(staged, "pack.json"), '{"id": "not-a-valid-pack"}');
    expect(() => loadPack(staged)).toThrow(PackValidationError);
  });

  it("returns empty test_cases when tests/ is absent", () => {
    const staged = stagePackFrom(REAL_PACK);
    fs.rmSync(path.join(staged, "tests"), { recursive: true });
    const loaded = loadPack(staged);
    expect(loaded.test_cases).toEqual([]);
  });

  it("throws PackValidationError when a test file has no frontmatter (caught by pack-schema)", () => {
    const staged = stagePackFrom(REAL_PACK);
    fs.writeFileSync(path.join(staged, "tests", "bad.md"), "just a body, no frontmatter\n");
    expect(() => loadPack(staged)).toThrow(PackValidationError);
  });

  it("throws PackValidationError when a test's pack_id does not match (caught by pack-schema)", () => {
    const staged = stagePackFrom(REAL_PACK);
    const body = `---
id: wrong-pack-case
pack_id: some-other-pack
kcs_in_scope: [row-level-security]
probe_types: [declarative]
authoring_source: expert
author: tester
created: 2026-04-23
adversarial: false
turns:
  - turn_index: 1
    probe_prompt: q?
    engineer_response: a.
    correctness: 0.5
    kcs_touched: [row-level-security]
---

# Brief

body.

# Expected grader behavior

notes.
`;
    fs.writeFileSync(path.join(staged, "tests", "wrong-pack-case.md"), body);
    expect(() => loadPack(staged)).toThrow(PackValidationError);
  });

  it("throws PackValidationError on duplicate test case IDs via filename-id mismatch", () => {
    const staged = stagePackFrom(REAL_PACK);
    // pack-schema requires filename to equal frontmatter id; cloning a valid
    // test file to a different filename with the original's id triggers
    // test-case.filename.mismatch — the structural guard against id duplicates.
    const existing = fs.readFileSync(
      path.join(staged, "tests", "rls-force-missing.md"),
      "utf-8",
    );
    fs.writeFileSync(path.join(staged, "tests", "zzz-duplicate.md"), existing);
    expect(() => loadPack(staged)).toThrow(PackValidationError);
  });

  // Defensive: TestCaseLoadError surfaces only if validatePack passes but file
  // reads raced or were corrupted mid-operation. Not unit-testable without
  // filesystem mocking; exported type presence is sufficient for the contract.
  it("TestCaseLoadError is exported for defensive post-validatePack callers", () => {
    expect(TestCaseLoadError).toBeDefined();
  });
});
