import { describe, it, expect, beforeAll } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const SITE_ROOT = path.resolve(__dirname, "..");
const DIST = path.join(SITE_ROOT, "dist");

const EXPECTED_ROUTES: { route: string; titleContains: string }[] = [
  { route: "index.html", titleContains: "femto" },
  { route: "quickstart/index.html", titleContains: "Quickstart" },
  { route: "concepts/index.html", titleContains: "Concepts" },
  { route: "packs/index.html", titleContains: "Packs" },
  { route: "metrics/index.html", titleContains: "Metrics" },
  { route: "contributing/index.html", titleContains: "Contributing" },
];

beforeAll(() => {
  if (fs.existsSync(DIST)) {
    fs.rmSync(DIST, { recursive: true });
  }
  const build = spawnSync("bun", ["run", "build"], {
    cwd: SITE_ROOT,
    stdio: "inherit",
    timeout: 120_000,
  });
  if (build.status !== 0) {
    throw new Error(`build failed with status ${build.status}`);
  }
}, 180_000);

describe("build smoke", () => {
  it("produces a dist/ directory", () => {
    expect(fs.existsSync(DIST)).toBe(true);
  });

  for (const { route, titleContains } of EXPECTED_ROUTES) {
    it(`renders ${route} with title containing "${titleContains}"`, () => {
      const full = path.join(DIST, route);
      expect(fs.existsSync(full)).toBe(true);
      const html = fs.readFileSync(full, "utf-8");
      const titleMatch = /<title>([^<]*)<\/title>/.exec(html);
      expect(titleMatch).not.toBeNull();
      expect(titleMatch![1]).toContain(titleContains);
    });
  }

  it("ships zero client-side JavaScript (no .js in dist/)", () => {
    const jsFiles: string[] = [];
    function walk(dir: string): void {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js")) jsFiles.push(full);
      }
    }
    walk(DIST);
    expect(jsFiles).toEqual([]);
  });

  it("renders the /packs page with a card for the multi-tenancy pack", () => {
    const html = fs.readFileSync(path.join(DIST, "packs/index.html"), "utf-8");
    expect(html).toMatch(/MULTI-TENANCY/);
    // Inline KC list (improvement A) — both KC ids show as tags.
    expect(html).toMatch(/ROW-LEVEL-SECURITY/);
    expect(html).toMatch(/TENANT-SCOPING/);
    // Legend (improvement B).
    expect(html).toMatch(/Legend/);
    // Thin-sample flag (improvement C) — current 5-turn run is below the floor.
    expect(html).toMatch(/thin sample/);
    // Measurement version sourced from the report (v1), not pack.json (v0).
    expect(html).toMatch(/measurement v1/);
    // The old contradictory "measurement v0 · never measured" line must not appear.
    expect(html).not.toMatch(/measurement v0/);
  });

  it("renders the /metrics page against the real calibration report", () => {
    const html = fs.readFileSync(path.join(DIST, "metrics/index.html"), "utf-8");
    expect(html).toMatch(/MULTI-TENANCY/);
    // Contract C6: every published number sits next to its disclosure label.
    expect(html).toMatch(/harness-delegated/);
    expect(html).toMatch(/synthetic_or_empty/);
    // Operating point from the calibration run is rendered.
    expect(html).toMatch(/meets_stable_bar|below_stable_bar/);
    // Per-KC mastery table (improvement A): each KC from per_kc_mastery appears.
    expect(html).toMatch(/Per-KC mastery/);
    expect(html).toMatch(/ROW-LEVEL-SECURITY/);
    expect(html).toMatch(/TENANT-SCOPING/);
    // Legend (improvement B).
    expect(html).toMatch(/Legend/);
    // Thin-sample flag (improvement C): current run is n=5, under the floor.
    expect(html).toMatch(/thin sample|thin</);
  });

  it("ships prose on the four MDX pages (Tier 2)", () => {
    const landing = fs.readFileSync(path.join(DIST, "index.html"), "utf-8");
    expect(landing).toMatch(/plugin marketplace add/);
    expect(landing).toMatch(/strong with transparency|strong-with-transparency/i);

    const quickstart = fs.readFileSync(path.join(DIST, "quickstart/index.html"), "utf-8");
    expect(quickstart).toMatch(/plugin marketplace add/);
    expect(quickstart).toMatch(/femto_start_session/);

    const concepts = fs.readFileSync(path.join(DIST, "concepts/index.html"), "utf-8");
    expect(concepts).toMatch(/Knowledge Component/);
    expect(concepts).toMatch(/Socratic/);

    const contributing = fs.readFileSync(path.join(DIST, "contributing/index.html"), "utf-8");
    expect(contributing).toMatch(/pack\.json/);
    expect(contributing).toMatch(/citation/i);
  });

  it("documents the three content tiers and org-local authoring (option 2)", () => {
    const concepts = fs.readFileSync(path.join(DIST, "concepts/index.html"), "utf-8");
    expect(concepts).toMatch(/Three content tiers/);
    expect(concepts).toMatch(/ORG-SPECIFIC TIER/);
    expect(concepts).toMatch(/\.femto\/packs/);

    const quickstart = fs.readFileSync(path.join(DIST, "quickstart/index.html"), "utf-8");
    expect(quickstart).toMatch(/Adding your own pack/);
    expect(quickstart).toMatch(/org-local/i);

    const contributing = fs.readFileSync(path.join(DIST, "contributing/index.html"), "utf-8");
    expect(contributing).toMatch(/Authoring an org-local pack/);
    expect(contributing).toMatch(/HIPAA|PCI|NIST/);

    const metrics = fs.readFileSync(path.join(DIST, "metrics/index.html"), "utf-8");
    expect(metrics).toMatch(/Shipped packs only/);
    expect(metrics).toMatch(/\.femto\/packs/);
  });
});
