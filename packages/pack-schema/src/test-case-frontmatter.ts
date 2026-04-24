import { z } from "zod";
import { Slug, IsoDateString } from "./primitives.js";

export const ProbeType = z.enum([
  "declarative",
  "procedural",
  "causal",
  "diagnostic",
]);

export const AuthoringSource = z.enum(["expert", "community", "adopter"]);

const Turn = z.object({
  turn_index: z.number().int().min(1),
  probe_prompt: z.string().min(1),
  engineer_response: z.string().min(1),
  correctness: z.number().min(0).max(1),
  kcs_touched: z.array(Slug).min(1),
  notes: z.string().optional(),
});

export const TestCaseFrontmatter = z
  .object({
    id: Slug,
    pack_id: Slug,
    kcs_in_scope: z.array(Slug).min(1),
    probe_types: z.array(ProbeType).min(1),
    authoring_source: AuthoringSource,
    author: z.string().min(1),
    created: IsoDateString,
    adversarial: z.boolean().default(false),
    turns: z.array(Turn).min(1),
  })
  .superRefine((tc, ctx) => {
    const scopeSet = new Set(tc.kcs_in_scope);
    for (let i = 0; i < tc.turns.length; i++) {
      const turn = tc.turns[i];
      for (const kc of turn.kcs_touched) {
        if (!scopeSet.has(kc)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["turns", i, "kcs_touched"],
            message: `"${kc}" is not in kcs_in_scope`,
          });
        }
      }
    }
  });

export type TurnT = z.infer<typeof Turn>;
export type TestCaseFrontmatterT = z.infer<typeof TestCaseFrontmatter>;
export type ProbeTypeT = z.infer<typeof ProbeType>;
export type AuthoringSourceT = z.infer<typeof AuthoringSource>;
