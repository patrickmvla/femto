import * as fs from "node:fs";
import * as path from "node:path";
import { HarnessReportZ, type HarnessReport } from "@femto/harness";
import { PACKS_ROOT } from "./load-packs.ts";

export function reportPathFor(packId: string): string {
  return path.join(PACKS_ROOT, packId, ".harness", "report.json");
}

export function loadReport(packId: string): HarnessReport | null {
  const p = reportPathFor(packId);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
  const parsed = HarnessReportZ.safeParse(JSON.parse(raw));
  if (!parsed.success) return null;
  return parsed.data;
}

export function loadAllReports(
  packIds: readonly string[],
): Map<string, HarnessReport | null> {
  const out = new Map<string, HarnessReport | null>();
  for (const id of packIds) {
    out.set(id, loadReport(id));
  }
  return out;
}
