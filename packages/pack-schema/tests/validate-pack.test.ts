import { describe, it, expect } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { validatePack } from "../src/validate-pack.js";

const FIXTURE_DIR = path.join(__dirname, "fixtures");

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), "utf-8");
}

function makeTempPack(mutations: Record<string, string>): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "femto-pack-"));
  const base = path.join(FIXTURE_DIR, "valid-pack");
  function copyDir(src: string, dst: string): void {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, entry.name);
      const d = path.join(dst, entry.name);
      if (entry.isDirectory()) copyDir(s, d);
      else fs.copyFileSync(s, d);
    }
  }
  copyDir(base, tmp);
  for (const [rel, contents] of Object.entries(mutations)) {
    const target = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  return tmp;
}

describe("validatePack — happy path", () => {
  it("accepts the valid-pack fixture", () => {
    const result = validatePack(path.join(FIXTURE_DIR, "valid-pack"));
    if (!result.ok) {
      console.error("unexpected errors:", result.errors);
    }
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

describe("validatePack — pack.json failures", () => {
  it("errors when pack.json is missing", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "femto-empty-"));
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.rule === "pack.missing")).toBe(true);
  });

  it("errors when required_for_gating contains a KC not in kcs", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.1.0",
        measurement_version: 0,
        pack_schema: "^1.0.0",
        status: "alpha",
        kcs: ["row-level-security"],
        required_for_gating: ["row-level-security", "ghost-kc"],
        threshold: 0.6,
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some(
        (e) =>
          e.rule.startsWith("zod") &&
          e.message.includes("ghost-kc") &&
          e.message.includes("not in kcs"),
      ),
    ).toBe(true);
  });

  it("errors when status=stable but measured_fpr is missing", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.1.0",
        measurement_version: 1,
        last_measured: "2026-04-22",
        pack_schema: "^1.0.0",
        status: "stable",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.message.includes("measured_fpr")),
    ).toBe(true);
  });

  it("errors when status=stable and measured_fpr > 0.25", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.1.0",
        measurement_version: 1,
        last_measured: "2026-04-22",
        pack_schema: "^1.0.0",
        status: "stable",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
        measured_fpr: 0.3,
        measured_tpr: 0.7,
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) =>
        e.message.includes("measured_fpr <= 0.25"),
      ),
    ).toBe(true);
  });

  it("errors when measurement_version > 0 but last_measured absent", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.1.0",
        measurement_version: 5,
        pack_schema: "^1.0.0",
        status: "alpha",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.message.includes("last_measured")),
    ).toBe(true);
  });
});

describe("validatePack — KC file failures", () => {
  it("errors when a KC bullet in an evidence section lacks a markdown link", () => {
    const sourceWithoutLink = readFixture(
      "valid-pack/kcs/row-level-security.md",
    ).replace(
      /- Forgetting `ALTER TABLE \.\.\. FORCE ROW LEVEL SECURITY`.*/,
      "- Forgetting ALTER TABLE FORCE ROW LEVEL SECURITY leaves owners bypassing.",
    );
    const tmp = makeTempPack({
      "kcs/row-level-security.md": sourceWithoutLink,
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.rule === "kc.bullet.no-link"),
    ).toBe(true);
  });

  it("errors when a KC file is missing a required heading", () => {
    const source = `---\nid: row-level-security\naliases: []\n---\n\n# Concept\n\nstub\n\n# Invariants\n\n- a ([src](https://example.org))\n`;
    const tmp = makeTempPack({
      "kcs/row-level-security.md": source,
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some(
        (e) => e.rule === "kc.heading.missing-or-out-of-order",
      ),
    ).toBe(true);
  });

  it("errors when a KC file's frontmatter id mismatches the filename", () => {
    const source = readFixture(
      "valid-pack/kcs/row-level-security.md",
    ).replace("id: row-level-security", "id: different-id");
    const tmp = makeTempPack({
      "kcs/row-level-security.md": source,
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.rule === "kc.filename.mismatch"),
    ).toBe(true);
  });
});

describe("validatePack — pack-schema v2 (probe_config + reads)", () => {
  it("accepts a pack with explicit probe_config and reads[]", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.2.0",
        measurement_version: 0,
        pack_schema: "^1.0.0",
        status: "alpha",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
        probe_config: {
          default_min_turns_per_kc: 3,
          per_kc_overrides: { "row-level-security": 4 },
        },
        reads: [
          {
            id: "schema",
            required: true,
            description: "Extract CREATE TABLE statements",
            mission: "Search for CREATE TABLE statements and write to reads/schema.md",
            model: "haiku",
            output_schema: { required_sections: ["Tables"], min_length_chars: 100, require_source_citations: true },
          },
        ],
      }),
    });
    const result = validatePack(tmp);
    if (!result.ok) console.error("unexpected errors:", result.errors);
    expect(result.ok).toBe(true);
  });

  it("errors when probe_config.per_kc_overrides keys not in required_for_gating", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.2.0",
        measurement_version: 0,
        pack_schema: "^1.0.0",
        status: "alpha",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
        probe_config: {
          default_min_turns_per_kc: 2,
          per_kc_overrides: { "tenant-scoping": 3 },
        },
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some(
        (e) =>
          e.message.includes("tenant-scoping") &&
          e.message.includes("not in required_for_gating"),
      ),
    ).toBe(true);
  });

  it("errors when reads[] contains duplicate ids", () => {
    const tmp = makeTempPack({
      "pack.json": JSON.stringify({
        id: "multi-tenancy",
        version: "0.2.0",
        measurement_version: 0,
        pack_schema: "^1.0.0",
        status: "alpha",
        kcs: ["row-level-security", "tenant-scoping"],
        required_for_gating: ["row-level-security"],
        threshold: 0.6,
        reads: [
          { id: "schema", description: "first", mission: "do thing 1" },
          { id: "schema", description: "duplicate", mission: "do thing 2" },
        ],
      }),
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.message.includes("duplicate read id")),
    ).toBe(true);
  });

  it("applies defaults when probe_config and reads omitted (v1 packs remain valid)", () => {
    const result = validatePack(path.join(FIXTURE_DIR, "valid-pack"));
    expect(result.ok).toBe(true);
  });
});

describe("validatePack — test case failures", () => {
  it("errors when test case pack_id mismatches containing pack", () => {
    const source = readFixture(
      "valid-pack/tests/rls-force-missing.md",
    ).replace("pack_id: multi-tenancy", "pack_id: some-other-pack");
    const tmp = makeTempPack({
      "tests/rls-force-missing.md": source,
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((e) => e.rule === "test-case.pack-id.mismatch"),
    ).toBe(true);
  });

  it("warns when kcs_in_scope contains an entry no turn touches", () => {
    const source = readFixture(
      "valid-pack/tests/rls-force-missing.md",
    ).replace(
      "kcs_in_scope:\n  - row-level-security",
      "kcs_in_scope:\n  - row-level-security\n  - tenant-scoping",
    );
    const tmp = makeTempPack({
      "tests/rls-force-missing.md": source,
    });
    const result = validatePack(tmp);
    expect(result.ok).toBe(true);
    expect(
      result.warnings.some((w) => w.rule === "test-case.kc.scope-unused"),
    ).toBe(true);
  });
});
