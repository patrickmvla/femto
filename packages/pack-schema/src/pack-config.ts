import { z } from "zod";
import {
  Slug,
  SemverString,
  SemverRange,
  IsoDateString,
} from "./primitives.js";

const PackStatus = z.enum(["alpha", "stable"]);

const ReadModel = z.enum(["haiku", "sonnet", "opus"]);

export const ReadOutputSchema = z.object({
  required_sections: z.array(z.string()).optional().default([]),
  min_length_chars: z.number().int().min(0).optional().default(50),
  require_source_citations: z.boolean().optional().default(true),
});

export const ReadDecl = z.object({
  id: Slug,
  required: z.boolean().default(true),
  description: z.string().min(1),
  mission: z.string().min(1),
  model: ReadModel.optional().default("haiku"),
  output_schema: ReadOutputSchema.optional().default({}),
});

export const ProbeConfig = z
  .object({
    default_min_turns_per_kc: z.number().int().min(1).default(2),
    per_kc_overrides: z.record(Slug, z.number().int().min(1)).optional().default({}),
  })
  .optional()
  .default({ default_min_turns_per_kc: 2, per_kc_overrides: {} });

export const PackConfig = z
  .object({
    id: Slug,
    version: SemverString,
    measurement_version: z.number().int().min(0),
    last_measured: IsoDateString.optional(),
    pack_schema: SemverRange,
    status: PackStatus,
    kcs: z.array(Slug).min(1),
    required_for_gating: z.array(Slug).min(1),
    threshold: z.number().min(0).max(1),
    measured_fpr: z.number().min(0).max(1).optional(),
    measured_tpr: z.number().min(0).max(1).optional(),
    measured_auc: z.number().min(0).max(1).optional(),
    probe_config: ProbeConfig,
    reads: z.array(ReadDecl).optional().default([]),
  })
  .superRefine((cfg, ctx) => {
    const kcSet = new Set(cfg.kcs);
    for (const requiredKc of cfg.required_for_gating) {
      if (!kcSet.has(requiredKc)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["required_for_gating"],
          message: `"${requiredKc}" is not in kcs`,
        });
      }
    }

    if (cfg.status === "stable") {
      if (cfg.measured_fpr === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["measured_fpr"],
          message: "stable packs must have measured_fpr",
        });
      } else if (cfg.measured_fpr > 0.25) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["measured_fpr"],
          message: `stable packs must have measured_fpr <= 0.25 (got ${cfg.measured_fpr})`,
        });
      }
      if (cfg.measured_tpr === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["measured_tpr"],
          message: "stable packs must have measured_tpr",
        });
      } else if (cfg.measured_tpr < 0.5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["measured_tpr"],
          message: `stable packs must have measured_tpr >= 0.50 (got ${cfg.measured_tpr})`,
        });
      }
    }

    if (cfg.measurement_version > 0 && cfg.last_measured === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["last_measured"],
        message: "last_measured is required when measurement_version > 0",
      });
    }

    const requiredSet = new Set(cfg.required_for_gating);
    for (const overrideKc of Object.keys(cfg.probe_config.per_kc_overrides)) {
      if (!requiredSet.has(overrideKc)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["probe_config", "per_kc_overrides", overrideKc],
          message: `"${overrideKc}" is not in required_for_gating`,
        });
      }
    }

    const seenReadIds = new Set<string>();
    for (let i = 0; i < cfg.reads.length; i++) {
      const r = cfg.reads[i];
      if (seenReadIds.has(r.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["reads", i, "id"],
          message: `duplicate read id "${r.id}"`,
        });
      }
      seenReadIds.add(r.id);
    }
  });

export type ReadDeclT = z.infer<typeof ReadDecl>;
export type ReadOutputSchemaT = z.infer<typeof ReadOutputSchema>;
export type ProbeConfigT = z.infer<typeof ProbeConfig>;
export type PackConfigT = z.infer<typeof PackConfig>;
export type PackStatusT = z.infer<typeof PackStatus>;
export type ReadModelT = z.infer<typeof ReadModel>;
