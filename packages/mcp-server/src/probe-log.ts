import * as fs from "node:fs";
import * as path from "node:path";
import { sessionDir } from "./state-io.js";
import type { TurnT } from "./state.js";

export function renderProbeLogMarkdown(turns: TurnT[]): string {
  const header = "# Femto probe transcript\n";
  if (turns.length === 0) {
    return `${header}\n_No turns recorded yet._\n`;
  }
  const blocks = turns.map((t) => {
    const kcsLine = `KCs touched: ${t.kcs_touched.join(", ")}`;
    return [
      `## Turn ${t.turn_index}`,
      "",
      `_Recorded at ${t.recorded_at}_`,
      "",
      kcsLine,
      "",
      "**Probe:**",
      "",
      t.question.trim(),
      "",
      "**Engineer:**",
      "",
      t.engineer_response.trim(),
      "",
    ].join("\n");
  });
  return `${header}\n${blocks.join("\n---\n\n")}`;
}

export function writeProbeLog(
  femtoRoot: string,
  sessionId: string,
  turns: TurnT[],
): void {
  const dir = sessionDir(femtoRoot, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "probe-log.md"),
    renderProbeLogMarkdown(turns),
    "utf-8",
  );
}
