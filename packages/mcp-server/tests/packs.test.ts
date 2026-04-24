import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadPack, normalizePackRoots, resolvePackRoots } from "../src/packs.js";

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "femto-packs-"));
}

function writePack(
  root: string,
  packId: string,
  overrides: Record<string, unknown> = {},
): string {
  const dir = path.join(root, packId);
  fs.mkdirSync(dir, { recursive: true });
  const pack = {
    id: packId,
    version: "0.1.0",
    measurement_version: 0,
    pack_schema: "^1.0.0",
    status: "alpha",
    kcs: ["dummy-kc"],
    required_for_gating: ["dummy-kc"],
    threshold: 0.6,
    probe_config: { default_min_turns_per_kc: 2, per_kc_overrides: {} },
    reads: [],
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(pack, null, 2));
  return dir;
}

describe("resolvePackRoots", () => {
  const ORIG_FEMTO_PACKS_ROOT = process.env.FEMTO_PACKS_ROOT;
  const ORIG_CLAUDE_PLUGIN_ROOT = process.env.CLAUDE_PLUGIN_ROOT;

  beforeEach(() => {
    delete process.env.FEMTO_PACKS_ROOT;
    delete process.env.CLAUDE_PLUGIN_ROOT;
  });

  afterEach(() => {
    if (ORIG_FEMTO_PACKS_ROOT === undefined) delete process.env.FEMTO_PACKS_ROOT;
    else process.env.FEMTO_PACKS_ROOT = ORIG_FEMTO_PACKS_ROOT;
    if (ORIG_CLAUDE_PLUGIN_ROOT === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
    else process.env.CLAUDE_PLUGIN_ROOT = ORIG_CLAUDE_PLUGIN_ROOT;
  });

  it("FEMTO_PACKS_ROOT wins alone when set (test/dev override semantics)", () => {
    process.env.FEMTO_PACKS_ROOT = "/explicit/packs";
    process.env.CLAUDE_PLUGIN_ROOT = "/plugin";
    const cwd = makeRoot();
    fs.mkdirSync(path.join(cwd, ".femto", "packs"), { recursive: true });
    const roots = resolvePackRoots({ cwd });
    expect(roots).toEqual(["/explicit/packs"]);
  });

  it("returns plugin packs only when no org-local .femto/packs/ exists", () => {
    process.env.CLAUDE_PLUGIN_ROOT = "/plugin";
    const cwd = makeRoot(); // no .femto/packs/ inside
    const roots = resolvePackRoots({ cwd });
    expect(roots).toEqual(["/plugin/packs"]);
  });

  it("adds <cwd>/.femto/packs when that directory exists, shipped-first order", () => {
    process.env.CLAUDE_PLUGIN_ROOT = "/plugin";
    const cwd = makeRoot();
    const orgLocal = path.join(cwd, ".femto", "packs");
    fs.mkdirSync(orgLocal, { recursive: true });
    const roots = resolvePackRoots({ cwd });
    expect(roots).toEqual(["/plugin/packs", orgLocal]);
  });

  it("falls back to <cwd>/packs when CLAUDE_PLUGIN_ROOT is unset", () => {
    const cwd = makeRoot();
    const roots = resolvePackRoots({ cwd });
    expect(roots).toEqual([path.join(cwd, "packs")]);
  });
});

describe("loadPack multi-root", () => {
  it("loads from first root when present", () => {
    const shipped = makeRoot();
    writePack(shipped, "shipped-pack");
    const result = loadPack([shipped, "/nonexistent"], "shipped-pack");
    expect(result.pack.id).toBe("shipped-pack");
    expect(result.source).toBe("shipped");
    expect(result.pack_dir).toBe(path.join(shipped, "shipped-pack"));
  });

  it("falls through to second root when pack isn't in the first", () => {
    const shipped = makeRoot();
    const orgLocal = makeRoot();
    writePack(orgLocal, "org-only");
    const result = loadPack([shipped, orgLocal], "org-only");
    expect(result.pack.id).toBe("org-only");
    expect(result.source).toBe("org_local");
    expect(result.pack_dir).toBe(path.join(orgLocal, "org-only"));
  });

  it("shipped wins on id collision — an org pack cannot shadow a shipped one", () => {
    const shipped = makeRoot();
    const orgLocal = makeRoot();
    writePack(shipped, "collision-id", { threshold: 0.7 });
    writePack(orgLocal, "collision-id", { threshold: 0.1 });
    const result = loadPack([shipped, orgLocal], "collision-id");
    expect(result.source).toBe("shipped");
    expect(result.pack.threshold).toBe(0.7);
  });

  it("throws when the pack is not found in any root", () => {
    const r1 = makeRoot();
    const r2 = makeRoot();
    expect(() => loadPack([r1, r2], "missing")).toThrow(/not found in any of/);
  });

  it("throws when no roots are configured", () => {
    expect(() => loadPack([], "anything")).toThrow(/No pack roots/);
  });
});

describe("normalizePackRoots", () => {
  it("prefers pack_roots when both are present", () => {
    const roots = normalizePackRoots({
      pack_roots: ["/a", "/b"],
      packs_root: "/legacy",
    });
    expect(roots).toEqual(["/a", "/b"]);
  });

  it("wraps packs_root into a single-element array for legacy callers", () => {
    const roots = normalizePackRoots({ packs_root: "/legacy" });
    expect(roots).toEqual(["/legacy"]);
  });

  it("treats empty pack_roots as absent and falls through to packs_root", () => {
    const roots = normalizePackRoots({ pack_roots: [], packs_root: "/legacy" });
    expect(roots).toEqual(["/legacy"]);
  });
});
