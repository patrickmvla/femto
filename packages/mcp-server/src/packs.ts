import * as fs from "node:fs";
import * as path from "node:path";
import { PackConfig, type PackConfigT } from "@femto/pack-schema";

/**
 * Pack source — whether a loaded pack shipped with the femto plugin or was
 * authored in the adopter's repository.
 *
 * See [[org-tier-activation-repo-local-pack-loading]]: shipped packs carry
 * the Gate 1 publish-commitment; org-local packs receive only the
 * structural guarantees (no-bypass, probe-before-emit, grader-separated).
 */
export type PackSource = "shipped" | "org_local";

export interface LoadedPack {
  pack: PackConfigT;
  pack_dir: string;
  source: PackSource;
}

/**
 * Return the ordered list of directories to walk when resolving a pack by
 * id. First match wins: shipped packs come first so an adopter cannot
 * accidentally shadow a shipped pack by reusing its id.
 *
 * Order:
 *   1. FEMTO_PACKS_ROOT (explicit dev/test override — used alone, no fallback)
 *   2. CLAUDE_PLUGIN_ROOT/packs (shipped)
 *   3. <cwd>/.femto/packs (org-local — included only when the dir exists)
 */
export function resolvePackRoots(opts?: { cwd?: string }): string[] {
  if (process.env.FEMTO_PACKS_ROOT) {
    return [process.env.FEMTO_PACKS_ROOT];
  }
  const roots: string[] = [];
  if (process.env.CLAUDE_PLUGIN_ROOT) {
    roots.push(path.join(process.env.CLAUDE_PLUGIN_ROOT, "packs"));
  } else {
    roots.push(path.join(opts?.cwd ?? process.cwd(), "packs"));
  }
  const orgLocal = path.join(opts?.cwd ?? process.cwd(), ".femto", "packs");
  if (fs.existsSync(orgLocal)) {
    roots.push(orgLocal);
  }
  return roots;
}

/**
 * Normalize `ctx.pack_roots` / `ctx.packs_root` into a concrete list of
 * directories. Tool handlers call this to keep the ctx shape backward-compat
 * with callers that still pass the legacy single-root field.
 */
export function normalizePackRoots(ctx: {
  pack_roots?: string[];
  packs_root?: string;
}): string[] {
  if (ctx.pack_roots && ctx.pack_roots.length > 0) return ctx.pack_roots;
  if (ctx.packs_root) return [ctx.packs_root];
  return resolvePackRoots();
}

export function packDir(packsRoot: string, packId: string): string {
  return path.join(packsRoot, packId);
}

/**
 * Walk the pack roots looking for `<root>/<packId>/pack.json`. First match
 * wins. Throws if the pack is not found in any root.
 *
 * The returned `source` depends on which root matched: the first root
 * (shipped by convention) → `"shipped"`, any later root → `"org_local"`.
 */
export function loadPack(packsRoots: string[], packId: string): LoadedPack {
  if (packsRoots.length === 0) {
    throw new Error(`No pack roots configured for pack id ${packId}`);
  }
  for (let i = 0; i < packsRoots.length; i++) {
    const root = packsRoots[i];
    const dir = path.join(root, packId);
    const manifest = path.join(dir, "pack.json");
    if (!fs.existsSync(manifest)) continue;
    const raw = fs.readFileSync(manifest, "utf-8");
    const pack = PackConfig.parse(JSON.parse(raw));
    const source: PackSource = i === 0 ? "shipped" : "org_local";
    return { pack, pack_dir: dir, source };
  }
  throw new Error(
    `Pack ${packId} not found in any of: ${packsRoots.join(", ")}`,
  );
}

/**
 * @deprecated Use `resolvePackRoots()` + `loadPack()` instead. Retained so
 * legacy single-root callers compile; returns the first of the resolved roots.
 */
export function resolvePacksRoot(): string {
  return resolvePackRoots()[0] ?? path.join(process.cwd(), "packs");
}
