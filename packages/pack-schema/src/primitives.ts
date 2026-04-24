import { z } from "zod";
import semver from "semver";

export const SLUG_REGEX = /^[a-z][a-z0-9-]{0,62}[a-z0-9]$/;

export const Slug = z
  .string()
  .regex(
    SLUG_REGEX,
    "must be kebab-case, 2-64 chars, starting with a lowercase letter and ending with a lowercase letter or digit",
  );

export const SemverString = z
  .string()
  .refine((v) => semver.valid(v) !== null, {
    message: "must be a valid semver string (e.g., 1.2.3)",
  });

export const SemverRange = z
  .string()
  .refine((v) => semver.validRange(v) !== null, {
    message: "must be a valid semver range (e.g., ^1.0.0)",
  });

export const IsoDateString = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}$/,
    "must be an ISO date string (YYYY-MM-DD)",
  )
  .refine((v) => !Number.isNaN(Date.parse(v)), {
    message: "must be a valid calendar date",
  });

export const AliasRef = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,62}[a-z0-9]\/[a-z][a-z0-9-]{0,62}[a-z0-9]$/,
    "must be <pack-slug>/<kc-slug>",
  );

export type SlugT = z.infer<typeof Slug>;
export type SemverStringT = z.infer<typeof SemverString>;
export type SemverRangeT = z.infer<typeof SemverRange>;
export type IsoDateStringT = z.infer<typeof IsoDateString>;
export type AliasRefT = z.infer<typeof AliasRef>;
