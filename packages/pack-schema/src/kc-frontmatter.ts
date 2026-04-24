import { z } from "zod";
import { Slug, AliasRef } from "./primitives.js";

export const KCFrontmatter = z.object({
  id: Slug,
  aliases: z.array(AliasRef).optional().default([]),
});

export type KCFrontmatterT = z.infer<typeof KCFrontmatter>;
