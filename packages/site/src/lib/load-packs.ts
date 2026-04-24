import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { PackConfig, type PackConfigT } from "@femto/pack-schema";

// Resolve the repo's packs/ directory relative to this file. At build time,
// Astro runs Node, so __dirname-equivalent via import.meta.url is correct.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PACKS_ROOT = path.resolve(__dirname, "../../../../packs");

export interface LoadedPack {
  id: string;
  pack: PackConfigT;
  packDir: string;
  repoPath: string; // e.g., "packs/multi-tenancy"
}

export function loadAllPacks(): LoadedPack[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(PACKS_ROOT, { withFileTypes: true });
  } catch {
    return [];
  }

  const packs: LoadedPack[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const packDir = path.join(PACKS_ROOT, entry.name);
    const packJsonPath = path.join(packDir, "pack.json");
    let raw: string;
    try {
      raw = fs.readFileSync(packJsonPath, "utf-8");
    } catch {
      continue;
    }
    const parsed = PackConfig.safeParse(JSON.parse(raw));
    if (!parsed.success) continue;
    packs.push({
      id: parsed.data.id,
      pack: parsed.data,
      packDir,
      repoPath: `packs/${entry.name}`,
    });
  }

  packs.sort((a, b) => a.id.localeCompare(b.id));
  return packs;
}
