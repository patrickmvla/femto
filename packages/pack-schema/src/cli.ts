#!/usr/bin/env bun
import { validatePack, type ValidationIssue } from "./validate-pack.js";

function formatIssue(issue: ValidationIssue): string {
  const location =
    issue.line !== undefined ? `${issue.file}:${issue.line}` : issue.file;
  return `  ${location}  [${issue.rule}]  ${issue.message}`;
}

function main(): number {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const positional = args.filter((a) => !a.startsWith("--"));

  if (positional.length !== 1) {
    console.error("usage: femto-validate-pack <pack-dir> [--strict]");
    return 2;
  }

  const packDir = positional[0];
  const result = validatePack(packDir);

  if (result.errors.length > 0) {
    console.error(`Errors (${result.errors.length}):`);
    for (const issue of result.errors) console.error(formatIssue(issue));
  }
  if (result.warnings.length > 0) {
    console.warn(`Warnings (${result.warnings.length}):`);
    for (const issue of result.warnings) console.warn(formatIssue(issue));
  }

  if (!result.ok) return 1;
  if (strict && result.warnings.length > 0) return 2;
  console.log(`OK: pack at ${packDir} passed validation.`);
  return 0;
}

process.exit(main());
