import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";
import { ZodError, type ZodIssue } from "zod";
import { PackConfig, type PackConfigT } from "./pack-config.js";
import {
  KCFrontmatter,
  type KCFrontmatterT,
} from "./kc-frontmatter.js";
import { validateKCBody } from "./kc-body.js";
import {
  TestCaseFrontmatter,
  type TestCaseFrontmatterT,
} from "./test-case-frontmatter.js";
import { validateTestCaseBody } from "./test-case-body.js";

export interface ValidationIssue {
  file: string;
  line?: number;
  rule: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

interface Frontmatter {
  yaml: string;
  body: string;
  bodyStartLine: number;
}

function extractFrontmatter(source: string): Frontmatter | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!match) return null;
  const yaml = match[1];
  const body = match[2] ?? "";
  // Compute the line on which the body starts (1-indexed).
  const frontmatterLines = source.slice(0, match[0].length - body.length).split("\n").length;
  return { yaml, body, bodyStartLine: frontmatterLines };
}

function zodIssueToRule(issue: ZodIssue): string {
  return `zod.${issue.path.join(".") || "root"}`;
}

function zodIssuesToValidationIssues(
  err: ZodError,
  file: string,
): ValidationIssue[] {
  return err.issues.map((issue) => ({
    file,
    rule: zodIssueToRule(issue),
    message: `${issue.path.join(".") || "root"}: ${issue.message}`,
  }));
}

function readFileOrNull(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
}

function listFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export function validatePack(packDir: string): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  // 1. Read pack.json
  const packJsonPath = path.join(packDir, "pack.json");
  const packJsonRaw = readFileOrNull(packJsonPath);
  if (packJsonRaw === null) {
    errors.push({
      file: "pack.json",
      rule: "pack.missing",
      message: `pack.json not found at ${packJsonPath}`,
    });
    return { ok: false, errors, warnings };
  }

  let packConfig: PackConfigT;
  try {
    const parsed = JSON.parse(packJsonRaw);
    packConfig = PackConfig.parse(parsed);
  } catch (e) {
    if (e instanceof ZodError) {
      errors.push(...zodIssuesToValidationIssues(e, "pack.json"));
    } else if (e instanceof SyntaxError) {
      errors.push({
        file: "pack.json",
        rule: "pack.json.parse",
        message: `invalid JSON: ${e.message}`,
      });
    } else {
      errors.push({
        file: "pack.json",
        rule: "pack.json.unknown",
        message: String(e),
      });
    }
    return { ok: false, errors, warnings };
  }

  const kcSet = new Set(packConfig.kcs);

  // 2. Read every kcs/<kc-id>.md; validate frontmatter + body.
  const kcsDir = path.join(packDir, "kcs");
  const kcFiles = listFiles(kcsDir).filter((f) => f.endsWith(".md"));
  const seenKCIds = new Set<string>();

  for (const file of kcFiles) {
    const relativePath = `kcs/${file}`;
    const fullPath = path.join(kcsDir, file);
    const source = readFileOrNull(fullPath);
    if (source === null) {
      errors.push({
        file: relativePath,
        rule: "kc.read",
        message: "could not read file",
      });
      continue;
    }

    const fm = extractFrontmatter(source);
    if (fm === null) {
      errors.push({
        file: relativePath,
        rule: "kc.frontmatter.missing",
        message: "missing YAML frontmatter (expected file to start with ---)",
      });
      continue;
    }

    let kcFm: KCFrontmatterT;
    try {
      const parsed = YAML.parse(fm.yaml);
      kcFm = KCFrontmatter.parse(parsed);
    } catch (e) {
      if (e instanceof ZodError) {
        errors.push(...zodIssuesToValidationIssues(e, relativePath));
      } else {
        errors.push({
          file: relativePath,
          rule: "kc.frontmatter.parse",
          message: `frontmatter parse error: ${String(e)}`,
        });
      }
      continue;
    }

    // Filename must match id.
    const expectedFilename = `${kcFm.id}.md`;
    if (file !== expectedFilename) {
      errors.push({
        file: relativePath,
        rule: "kc.filename.mismatch",
        message: `frontmatter id "${kcFm.id}" does not match filename "${file}" (expected "${expectedFilename}")`,
      });
    }

    // Cross-check: kc id must be in pack's kcs list.
    if (!kcSet.has(kcFm.id)) {
      errors.push({
        file: relativePath,
        rule: "kc.id.not-in-pack",
        message: `id "${kcFm.id}" is not declared in pack.json kcs`,
      });
    }
    seenKCIds.add(kcFm.id);

    // Validate body.
    const bodyIssues = validateKCBody(fm.body);
    for (const issue of bodyIssues) {
      const absoluteLine =
        issue.line !== undefined ? fm.bodyStartLine + issue.line - 1 : undefined;
      errors.push({
        file: relativePath,
        line: absoluteLine,
        rule: issue.rule,
        message: issue.message,
      });
    }
  }

  // Every id in pack.json kcs must have a corresponding file.
  for (const kcId of packConfig.kcs) {
    if (!seenKCIds.has(kcId)) {
      errors.push({
        file: `kcs/${kcId}.md`,
        rule: "kc.file.missing",
        message: `pack.json declares kc "${kcId}" but no kcs/${kcId}.md exists`,
      });
    }
  }

  // 3. Read every tests/<slug>.md; validate frontmatter + body.
  const testsDir = path.join(packDir, "tests");
  const testFiles = listFiles(testsDir).filter((f) => f.endsWith(".md"));

  for (const file of testFiles) {
    const relativePath = `tests/${file}`;
    const fullPath = path.join(testsDir, file);
    const source = readFileOrNull(fullPath);
    if (source === null) {
      errors.push({
        file: relativePath,
        rule: "test-case.read",
        message: "could not read file",
      });
      continue;
    }

    const fm = extractFrontmatter(source);
    if (fm === null) {
      errors.push({
        file: relativePath,
        rule: "test-case.frontmatter.missing",
        message: "missing YAML frontmatter (expected file to start with ---)",
      });
      continue;
    }

    let tcFm: TestCaseFrontmatterT;
    try {
      const parsed = YAML.parse(fm.yaml);
      tcFm = TestCaseFrontmatter.parse(parsed);
    } catch (e) {
      if (e instanceof ZodError) {
        errors.push(...zodIssuesToValidationIssues(e, relativePath));
      } else {
        errors.push({
          file: relativePath,
          rule: "test-case.frontmatter.parse",
          message: `frontmatter parse error: ${String(e)}`,
        });
      }
      continue;
    }

    // Filename must match id.
    const expectedFilename = `${tcFm.id}.md`;
    if (file !== expectedFilename) {
      errors.push({
        file: relativePath,
        rule: "test-case.filename.mismatch",
        message: `frontmatter id "${tcFm.id}" does not match filename "${file}" (expected "${expectedFilename}")`,
      });
    }

    // Cross-check: pack_id must match containing pack's id.
    if (tcFm.pack_id !== packConfig.id) {
      errors.push({
        file: relativePath,
        rule: "test-case.pack-id.mismatch",
        message: `pack_id "${tcFm.pack_id}" does not match containing pack's id "${packConfig.id}"`,
      });
    }

    // Cross-check: every kcs_in_scope entry must be in pack's kcs.
    for (const kc of tcFm.kcs_in_scope) {
      if (!kcSet.has(kc)) {
        errors.push({
          file: relativePath,
          rule: "test-case.kc.not-in-pack",
          message: `kcs_in_scope entry "${kc}" is not declared in pack.json kcs`,
        });
      }
    }

    // Warning: kcs_in_scope entries never touched by any turn.
    const allTouched = new Set<string>();
    for (const turn of tcFm.turns) {
      for (const kc of turn.kcs_touched) allTouched.add(kc);
    }
    for (const kc of tcFm.kcs_in_scope) {
      if (!allTouched.has(kc)) {
        warnings.push({
          file: relativePath,
          rule: "test-case.kc.scope-unused",
          message: `kcs_in_scope entry "${kc}" is never touched by any turn's kcs_touched`,
        });
      }
    }

    // Validate body.
    const bodyIssues = validateTestCaseBody(fm.body);
    for (const issue of bodyIssues) {
      errors.push({
        file: relativePath,
        line: issue.line,
        rule: issue.rule,
        message: issue.message,
      });
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}
