interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

const BLOCKS = new Set(["paragraph", "heading", "codeBlock", "listItem", "tableRow", "blockquote", "rule", "panel"]);

/** Atlassian Document Format to plain text. */
export function adfToText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const walk = (n: AdfNode): string => {
    if (n.type === "text") return n.text ?? "";
    if (n.type === "hardBreak") return "\n";
    if (n.type === "mention" || n.type === "emoji") return String(n.attrs?.text ?? "");
    if (n.type === "inlineCard" || n.type === "blockCard") return String(n.attrs?.url ?? "");
    const inner = (n.content ?? []).map(walk).join(n.type === "tableRow" ? " | " : "");
    return BLOCKS.has(n.type ?? "") ? `${inner}\n` : inner;
  };
  return walk(node as AdfNode)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ---- builders ---- */
export const text = (value: string, href?: string): AdfNode => ({
  type: "text",
  text: value || " ",
  ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}),
});
export const strong = (value: string): AdfNode => ({ type: "text", text: value || " ", marks: [{ type: "strong" }] });
export const code = (value: string): AdfNode => ({ type: "text", text: value || " ", marks: [{ type: "code" }] });
export const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
export const h = (level: number, value: string): AdfNode => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
export const ul = (items: AdfNode[][]): AdfNode => ({
  type: "bulletList",
  content: items.map((content) => ({ type: "listItem", content: [p(...content)] })),
});
export const codeBlock = (value: string, language = "diff"): AdfNode => ({
  type: "codeBlock",
  attrs: { language },
  content: [text(value)],
});
export const doc = (...content: AdfNode[]) => ({ type: "doc", version: 1, content });
/** Plain text with blank-line paragraphs to ADF. */
export const textDoc = (value: string) => doc(...value.split(/\n{2,}/).map((block) => p(text(block.trim()))));
