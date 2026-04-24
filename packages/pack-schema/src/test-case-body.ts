import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";

export const TEST_CASE_REQUIRED_HEADINGS = [
  "Brief",
  "Expected grader behavior",
] as const;

export interface TestCaseBodyIssue {
  rule: string;
  message: string;
  line?: number;
}

type MdastNode = {
  type: string;
  depth?: number;
  value?: string;
  children?: MdastNode[];
  position?: { start?: { line?: number } };
};

function toPlainText(node: MdastNode): string {
  if (node.type === "text" && typeof node.value === "string") return node.value;
  if (node.children) return node.children.map(toPlainText).join("");
  return "";
}

export function validateTestCaseBody(source: string): TestCaseBodyIssue[] {
  const issues: TestCaseBodyIssue[] = [];
  const processor = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]);
  const tree = processor.parse(source) as MdastNode;
  const children = tree.children ?? [];

  const topHeadings = children
    .filter((n) => n.type === "heading" && n.depth === 1)
    .map((h) => toPlainText(h).trim());

  for (const required of TEST_CASE_REQUIRED_HEADINGS) {
    if (!topHeadings.includes(required)) {
      issues.push({
        rule: "test-case.heading.missing",
        message: `missing required heading "# ${required}"`,
      });
    }
  }

  return issues;
}
