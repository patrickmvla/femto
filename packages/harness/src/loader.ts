import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";
import {
  PackConfig,
  TestCaseFrontmatter,
  validatePack,
  type PackConfigT,
  type TestCaseFrontmatterT,
} from "@femto/pack-schema";

export interface LoadedTestCase {
  frontmatter: TestCaseFrontmatterT;
  body: string;
  source_path: string;
}

export interface LoadedPack {
  pack_dir: string;
  pack: PackConfigT;
  test_cases: LoadedTestCase[];
}

export class PackValidationError extends Error {
  constructor(
    message: string,
    public readonly errors: { file: string; line?: number; rule: string; message: string }[],
  ) {
    super(message);
    this.name = "PackValidationError";
  }
}

export class TestCaseLoadError extends Error {
  constructor(message: string, public readonly file: string) {
    super(message);
    this.name = "TestCaseLoadError";
  }
}

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

function parseTestCaseFile(filePath: string): LoadedTestCase {
  const raw = fs.readFileSync(filePath, "utf-8");
  const m = raw.match(FRONTMATTER_RE);
  if (!m) {
    throw new TestCaseLoadError(
      `test case file has no YAML frontmatter: ${filePath}`,
      filePath,
    );
  }
  const [, yamlBlock, body] = m;
  let parsed: unknown;
  try {
    parsed = YAML.parse(yamlBlock!);
  } catch (err) {
    throw new TestCaseLoadError(
      `YAML frontmatter is not parseable in ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      filePath,
    );
  }
  const result = TestCaseFrontmatter.safeParse(parsed);
  if (!result.success) {
    throw new TestCaseLoadError(
      `test case frontmatter schema violation in ${filePath}: ${result.error.message}`,
      filePath,
    );
  }
  return { frontmatter: result.data, body: body!, source_path: filePath };
}

export function loadPack(packDir: string): LoadedPack {
  const validation = validatePack(packDir);
  if (!validation.ok) {
    throw new PackValidationError(
      `pack at ${packDir} failed validation with ${validation.errors.length} error(s)`,
      validation.errors,
    );
  }
  const packJsonPath = path.join(packDir, "pack.json");
  const pack = PackConfig.parse(
    JSON.parse(fs.readFileSync(packJsonPath, "utf-8")),
  );

  const testsDir = path.join(packDir, "tests");
  const testCases: LoadedTestCase[] = [];
  let entries: string[];
  try {
    entries = fs
      .readdirSync(testsDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
  } catch {
    entries = [];
  }

  const seenIds = new Set<string>();
  for (const file of entries) {
    const full = path.join(testsDir, file);
    const tc = parseTestCaseFile(full);
    if (seenIds.has(tc.frontmatter.id)) {
      throw new TestCaseLoadError(
        `duplicate test case id "${tc.frontmatter.id}" (conflicts with an earlier file)`,
        full,
      );
    }
    seenIds.add(tc.frontmatter.id);
    if (tc.frontmatter.pack_id !== pack.id) {
      throw new TestCaseLoadError(
        `test case pack_id "${tc.frontmatter.pack_id}" does not match pack "${pack.id}"`,
        full,
      );
    }
    testCases.push(tc);
  }

  return { pack_dir: packDir, pack, test_cases: testCases };
}
