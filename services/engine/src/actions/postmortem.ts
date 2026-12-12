import type { Dossier, Evidence } from "@traceline/contracts";
import { z } from "zod";
import type { JiraIssue } from "../atlassian/jira.ts";
import { env } from "../config.ts";
import { data, POSTMORTEM } from "../investigation/prompts.ts";
import { ask, Budget } from "../llm/client.ts";

const Postmortem = z.object({
  summary: z.string(),
  impact: z.string(),
  rootCause: z.string(),
  resolution: z.string(),
  wentWell: z.array(z.string()),
  wentBadly: z.array(z.string()),
  followUps: z.array(z.object({ action: z.string(), why: z.string() })),
});
export type Postmortem = z.infer<typeof Postmortem>;

export async function writePostmortem(input: {
  issue: JiraIssue;
  comments: { author: string; at: string; body: string }[];
  dossier: Dossier;
  evidence: Evidence[];
  actions: { label: string; status: string; result: string | null }[];
}): Promise<{ postmortem: Postmortem; costUsd: number }> {
  const budget = new Budget(0.25, 90_000);
  const postmortem = await ask({
    name: "postmortem",
    model: env().MODEL_LEAD,
    effort: "low",
    instructions: POSTMORTEM,
    schema: Postmortem,
    budget,
    input: [
      data("ticket", {
        key: input.issue.key,
        summary: input.issue.summary,
        description: input.issue.description.slice(0, 4_000),
        status: input.issue.status,
        createdAt: input.issue.createdAt,
        resolvedAt: input.issue.resolvedAt,
      }),
      data(
        "comments",
        input.comments.map((c) => ({ at: c.at, body: c.body.slice(0, 1_200) })),
      ),
      data("investigation", input.dossier),
      data(
        "evidence",
        input.evidence.map((e) => ({ id: e.id, kind: e.kind, title: e.title, summary: e.summary })),
      ),
      data("actions taken", input.actions),
    ].join("\n\n"),
  });
  return { postmortem, costUsd: budget.spentUsd };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const list = (items: string[]) =>
  items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "<p>To be confirmed</p>";
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

export function postmortemStorage(p: Postmortem, d: Dossier, issue: JiraIssue, url: string): string {
  const suspect = d.hypotheses[0]?.suspect;
  return [
    `<p><strong>Draft written by Traceline from <a href="${esc(url)}">${esc(issue.key)}</a>. Review before sharing.</strong></p>`,
    `<h2>Summary</h2><p>${esc(p.summary)}</p>`,
    `<h2>Impact</h2><p>${esc(p.impact)}</p>`,
    `<h2>Root cause</h2><p>${esc(p.rootCause)}</p>`,
    suspect?.url
      ? `<p>Related change: <a href="${esc(suspect.url)}">${esc(suspect.prId ? `PR #${suspect.prId}: ${suspect.title}` : suspect.title)}</a></p>`
      : "",
    `<h2>Resolution</h2><p>${esc(p.resolution)}</p>`,
    `<h2>Timeline</h2><table><tbody><tr><th>Time</th><th>Event</th></tr>${d.timeline
      .map((t) => `<tr><td>${when(t.at)}</td><td>${esc(t.label)}</td></tr>`)
      .join(
        "",
      )}${issue.resolvedAt ? `<tr><td>${when(new Date(issue.resolvedAt).toISOString())}</td><td>${esc(issue.key)} resolved</td></tr>` : ""}</tbody></table>`,
    `<h2>What went well</h2>${list(p.wentWell)}`,
    `<h2>What went badly</h2>${list(p.wentBadly)}`,
    `<h2>Follow-up actions</h2><ul>${p.followUps.map((f) => `<li><strong>${esc(f.action)}</strong> ${esc(f.why)}</li>`).join("")}</ul>`,
  ].join("\n");
}
