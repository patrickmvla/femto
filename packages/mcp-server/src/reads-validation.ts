import * as fs from "node:fs";
import { unified } from "unified";
import remarkParse from "remark-parse";
import type { ReadOutputSchemaT } from "@femto/pack-schema";

export type ReadValidationOutcome =
  | { state: "missing"; errors: string[] }
  | { state: "malformed"; errors: string[] }
  | { state: "ok"; errors: never[] };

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

function collectLinks(node: MdastNode, out: MdastNode[]): void {
  if (node.type === "link") out.push(node);
  if (node.children) for (const child of node.children) collectLinks(child, out);
}

interface SectionView {
  title: string;
  body: MdastNode[];
}

function splitByTopHeading(children: MdastNode[]): SectionView[] {
  const sections: SectionView[] = [];
  let current: SectionView | null = null;
  for (const node of children) {
    if (node.type === "heading" && node.depth === 1) {
      if (current) sections.push(current);
      current = { title: toPlainText(node).trim(), body: [] };
    } else if (current) {
      current.body.push(node);
    }
  }
  if (current) sections.push(current);
  return sections;
}

export function validateReadOutput(
  filePath: string,
  schema: ReadOutputSchemaT,
): ReadValidationOutcome {
  let source: string;
  try {
    source = fs.readFileSync(filePath, "utf-8");
  } catch {
    return { state: "missing", errors: ["file does not exist"] };
  }

  const errors: string[] = [];

  if (source.length < schema.min_length_chars) {
    errors.push(
      `body length ${source.length} chars < min_length_chars ${schema.min_length_chars}`,
    );
  }

  const tree = unified().use(remarkParse).parse(source) as MdastNode;
  const children = tree.children ?? [];
  const sections = splitByTopHeading(children);
  const sectionTitles = new Set(sections.map((s) => s.title));

  for (const required of schema.required_sections) {
    if (!sectionTitles.has(required)) {
      errors.push(`missing required section "# ${required}"`);
    }
  }

  if (schema.require_source_citations) {
    if (schema.required_sections.length > 0) {
      for (const required of schema.required_sections) {
        const section = sections.find((s) => s.title === required);
        if (!section) continue;
        const links: MdastNode[] = [];
        for (const node of section.body) collectLinks(node, links);
        if (links.length === 0) {
          errors.push(
            `section "# ${required}" requires at least one source citation (markdown link)`,
          );
        }
      }
    } else {
      const allLinks: MdastNode[] = [];
      for (const node of children) collectLinks(node, allLinks);
      if (allLinks.length === 0) {
        errors.push(
          "require_source_citations is true but the file contains no markdown links",
        );
      }
    }
  }

  if (errors.length > 0) {
    return { state: "malformed", errors };
  }
  return { state: "ok", errors: [] as never[] };
}
