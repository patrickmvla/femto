import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";

export const KC_REQUIRED_HEADINGS = [
  "Concept",
  "Invariants",
  "Mechanisms",
  "Common failures",
  "Diagnostic heuristics",
  "References",
] as const;

export const KC_EVIDENCE_SECTIONS: ReadonlySet<string> = new Set([
  "Invariants",
  "Mechanisms",
  "Common failures",
  "Diagnostic heuristics",
]);

export interface KCBodyIssue {
  rule: string;
  message: string;
  line?: number;
}

type MdastNode = {
  type: string;
  depth?: number;
  value?: string;
  url?: string;
  children?: MdastNode[];
  position?: { start?: { line?: number } };
};

function toPlainText(node: MdastNode): string {
  if (node.type === "text" && typeof node.value === "string") return node.value;
  if (node.children) return node.children.map(toPlainText).join("");
  return "";
}

interface Section {
  title: string;
  line: number;
  content: MdastNode[];
}

function splitByTopHeading(children: MdastNode[]): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const node of children) {
    if (node.type === "heading" && node.depth === 1) {
      if (current) sections.push(current);
      current = {
        title: toPlainText(node).trim(),
        line: node.position?.start?.line ?? 0,
        content: [],
      };
    } else if (current) {
      current.content.push(node);
    }
  }
  if (current) sections.push(current);
  return sections;
}

function containsLink(node: MdastNode): boolean {
  if (node.type === "link") return true;
  if (node.children) return node.children.some(containsLink);
  return false;
}

function collectLinks(node: MdastNode, out: MdastNode[]): void {
  if (node.type === "link") out.push(node);
  if (node.children) for (const child of node.children) collectLinks(child, out);
}

export function validateKCBody(source: string): KCBodyIssue[] {
  const issues: KCBodyIssue[] = [];
  const processor = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]);
  const tree = processor.parse(source) as MdastNode;

  const children = tree.children ?? [];
  const sections = splitByTopHeading(children);
  const actualTitles = sections.map((s) => s.title);

  // Rule 2: six required headings, in order.
  for (let i = 0; i < KC_REQUIRED_HEADINGS.length; i++) {
    const expected = KC_REQUIRED_HEADINGS[i];
    const actual = actualTitles[i];
    if (actual !== expected) {
      issues.push({
        rule: "kc.heading.missing-or-out-of-order",
        message: `expected heading "# ${expected}" at position ${i + 1}, got "${actual ?? "(nothing)"}"`,
        line: sections[i]?.line,
      });
      break;
    }
  }

  // Rule 3: every top-level bullet in evidence sections must contain at least one link.
  for (const section of sections) {
    if (!KC_EVIDENCE_SECTIONS.has(section.title)) continue;
    for (const node of section.content) {
      if (node.type !== "list" || !node.children) continue;
      for (const item of node.children) {
        if (item.type !== "listItem") continue;
        if (!containsLink(item)) {
          issues.push({
            rule: "kc.bullet.no-link",
            message: `bullet in # ${section.title} has no markdown link; every evidence-section bullet must cite an authoritative source`,
            line: item.position?.start?.line,
          });
        }
      }
    }
  }

  // Rule 4: every URL in any link is parseable.
  const allLinks: MdastNode[] = [];
  collectLinks(tree, allLinks);
  for (const link of allLinks) {
    const url = link.url;
    if (typeof url !== "string") continue;
    try {
      new URL(url);
    } catch {
      issues.push({
        rule: "kc.url.invalid",
        message: `invalid URL: ${url}`,
        line: link.position?.start?.line,
      });
    }
  }

  return issues;
}
