import { z } from "zod";
import { Slug, ReadOutputSchema, ReadDecl } from "@femto/pack-schema";

export const ReadSpec = z.object({
  id: Slug,
  description: z.string(),
  mission: z.string(),
  model: z.enum(["haiku", "sonnet", "opus"]),
  output_path: z.string(),
  output_schema: ReadOutputSchema,
});

export type ReadSpecT = z.infer<typeof ReadSpec>;

export function readSpecFromDecl(
  decl: z.infer<typeof ReadDecl>,
  outputPath: string,
): ReadSpecT {
  return {
    id: decl.id,
    description: decl.description,
    mission: decl.mission,
    model: decl.model,
    output_path: outputPath,
    output_schema: decl.output_schema,
  };
}
