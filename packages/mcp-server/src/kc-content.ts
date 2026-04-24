import * as fs from "node:fs";
import * as path from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkStringify from "remark-stringify";

export interface KCContent {
  concept: string;
  invariants: string;
  mechanisms: string;
  common_failures: string;
  diagnostic_heuristics: string;
}

const SECTION_TITLES = {
  concept: "Concept",
  invariants: "Invariants",
  mechanisms: "Mechanisms",
  common_failures: "Common failures",
  diagnostic_heuristics: "Diagnostic heuristics",
} as const;

type MdastNode = {
  type: string;
  depth?: number;
  value?: string;
  children?: MdastNode[];
};

function toPlainText(node: MdastNode): string {
  if (node.type === "text" && typeof node.value === "string") return node.value;
  if (node.children) return node.children.map(toPlainText).join("");
  return "";
}

export function kcMarkdownPath(packDir: string, kcId: string): string {
  return path.join(packDir, "kcs", `${kcId}.md`);
}

export function loadKCContent(packDir: string, kcId: string): KCContent {
  const fullPath = kcMarkdownPath(packDir, kcId);
  const source = fs.readFileSync(fullPath, "utf-8");

  const processor = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ["yaml"])
    .use(remarkStringify);
  const tree = processor.parse(source) as MdastNode;
  const children = tree.children ?? [];

  // Group nodes under each H1 heading.
  const sections = new Map<string, MdastNode[]>();
  let currentTitle: string | null = null;
  let currentBody: MdastNode[] = [];
  for (const node of children) {
    if (node.type === "heading" && node.depth === 1) {
      if (currentTitle !== null) sections.set(currentTitle, currentBody);
      currentTitle = toPlainText(node).trim();
      currentBody = [];
    } else if (currentTitle !== null) {
      currentBody.push(node);
    }
  }
  if (currentTitle !== null) sections.set(currentTitle, currentBody);

  function stringifySection(title: string): string {
    const body = sections.get(title);
    if (!body || body.length === 0) return "";
    const fakeRoot = { type: "root", children: body } as MdastNode;
    return processor.stringify(fakeRoot as never).trim();
  }

  return {
    concept: stringifySection(SECTION_TITLES.concept),
    invariants: stringifySection(SECTION_TITLES.invariants),
    mechanisms: stringifySection(SECTION_TITLES.mechanisms),
    common_failures: stringifySection(SECTION_TITLES.common_failures),
    diagnostic_heuristics: stringifySection(SECTION_TITLES.diagnostic_heuristics),
  };
}
