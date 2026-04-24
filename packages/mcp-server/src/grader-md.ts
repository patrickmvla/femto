import * as fs from "node:fs";
import { z } from "zod";
import YAML from "yaml";
import { Slug } from "@femto/pack-schema";

const PerKcMastery = z.object({
  mastery_probability: z.number().min(0).max(1),
  contributing_turns: z.array(z.number().int()).optional(),
});

export const GraderFrontmatter = z.object({
  session_id: z.string(),
  pack_id: Slug,
  pack_version: z.string(),
  plugin_version: z.string().optional(),
  graded_at: z.string(),
  grader_model: z.string().optional(),
  per_turn: z.array(z.unknown()).optional(),
  per_kc_mastery: z.record(Slug, PerKcMastery),
});

export type GraderFrontmatterT = z.infer<typeof GraderFrontmatter>;

export type GraderReadOutcome =
  | { state: "missing" }
  | { state: "malformed"; error: string }
  | { state: "ok"; data: GraderFrontmatterT };

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function readGraderMd(filePath: string): GraderReadOutcome {
  let source: string;
  try {
    source = fs.readFileSync(filePath, "utf-8");
  } catch {
    return { state: "missing" };
  }

  const match = FRONTMATTER_RE.exec(source);
  if (!match) {
    return {
      state: "malformed",
      error: "missing YAML frontmatter (file must start with ---)",
    };
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(match[1]);
  } catch (e) {
    return { state: "malformed", error: `frontmatter YAML parse error: ${String(e)}` };
  }

  const result = GraderFrontmatter.safeParse(parsed);
  if (!result.success) {
    return {
      state: "malformed",
      error: `frontmatter schema validation failed: ${result.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    };
  }

  return { state: "ok", data: result.data };
}
