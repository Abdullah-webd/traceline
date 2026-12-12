import type { Dossier, Hypothesis } from "@traceline/contracts";
import { code, codeBlock, doc, h, p, strong, text, ul } from "../atlassian/adf.ts";

const CONFIDENCE = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" } as const;
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const md = (value: string) =>
  value
    .replace(/([\\`*_[\]<>])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim();

const suspectLine = (hy: Hypothesis) => {
  const s = hy.suspect;
  if (!s) return null;
  const label = s.prId ? `PR #${s.prId}: ${s.title}` : s.title;
  return {
    label,
    url: s.url,
    rest: `in ${s.repo}, merged ${when(s.mergedAt)}${s.authorName ? ` by ${s.authorName}` : ""}`,
  };
};

/** What the agent says in Jira and Rovo. */
export function dossierMarkdown(d: Dossier): string {
  const top = d.hypotheses[0];
  const out: string[] = [`**${top ? CONFIDENCE[top.confidence] : "No cause found"}.** ${md(d.summary)}`];
  if (top) {
    const s = suspectLine(top);
    if (s) out.push(`**Suspect change:** ${s.url ? `[${md(s.label)}](${s.url})` : md(s.label)} ${md(s.rest)}`);
    const ref = top.codeReferences[0];
    if (ref) out.push(`\`${ref.path.replace(/`/g, "")}\`\n\`\`\`\n${ref.snippet.replace(/```/g, "'''")}\n\`\`\``);
    if (top.reasons.length) out.push(`**Why**\n${top.reasons.map((r) => `- ${md(r.text)}`).join("\n")}`);
    if (top.counterEvidence.length)
      out.push(`**What does not fit**\n${top.counterEvidence.map((r) => `- ${md(r.text)}`).join("\n")}`);
  }
  if (d.knownFix) out.push(`**Known fix:** ${md(d.knownFix.text)}`);
  out.push(`**Impact:** ${md(d.impact)}`);
  if (d.hypotheses.length > 1)
    out.push(
      `<details><summary>Other possibilities</summary>\n\n${d.hypotheses
        .slice(1)
        .map((hy) => `- **${md(hy.title)}** (${CONFIDENCE[hy.confidence].toLowerCase()}): ${md(hy.mechanism)}`)
        .join("\n")}\n</details>`,
    );
  const gaps = d.sources.filter((s) => s.status === "unavailable").map((s) => `${s.source}: ${s.detail}`);
  if (gaps.length || d.notes.length) out.push([...gaps, ...d.notes].map((n) => `_${md(n)}_`).join("\n\n"));
  out.push("The full evidence, timeline and actions are in the Traceline panel on this ticket.");
  return out.join("\n\n");
}

/** The comment everyone on the ticket can read. */
export function dossierComment(d: Dossier) {
  const top = d.hypotheses[0];
  const s = top ? suspectLine(top) : null;
  const ref = top?.codeReferences[0];
  return doc(
    h(3, "Traceline investigation"),
    p(strong(`${top ? CONFIDENCE[top.confidence] : "No cause found"}. `), text(d.summary)),
    ...(s ? [p(strong("Suspect change: "), text(s.label, s.url ?? undefined), text(` ${s.rest}`))] : []),
    ...(ref ? [p(code(ref.path)), codeBlock(ref.snippet, "text")] : []),
    ...(top?.reasons.length ? [ul(top.reasons.slice(0, 4).map((r) => [text(r.text)]))] : []),
    ...(d.knownFix ? [p(strong("Known fix: "), text(d.knownFix.text))] : []),
    p(strong("Impact: "), text(d.impact)),
    ...(d.aiAvailable ? [] : [p(text("AI was unavailable. Suspects are ranked by the evidence score only."))]),
    p(text("Open the Traceline panel on this ticket for the evidence, the timeline and the actions.")),
  );
}
