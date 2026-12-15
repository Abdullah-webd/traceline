import type { ConfluenceClient } from "../atlassian/confluence.ts";
import { type JiraClient, quote, searchTerms } from "../atlassian/jira.ts";
import { sampleChangePort, sampleFor, sampleKnowledgePort } from "../sample/sample.ts";
import { confluenceAs, issueUrl, jiraAs, type Tenant } from "../tenants.ts";
import { changeStore } from "./change-store.ts";
import type { Ports } from "./ports.ts";

const key = (value: string) => `"${value.replace(/[^A-Za-z0-9_~-]/g, "")}"`;
/** JQL reads dates in the caller's time zone; epoch milliseconds avoid the ambiguity. */
const ms = (date: Date) => String(date.getTime());

/**
 * Live Jira, Confluence and change index, read with the permissions of one person or of the app.
 * A sample incident reads its real tickets too, but the sample shop's code and wiki in place of the site's.
 */
export async function livePorts(
  tenant: Tenant,
  accountId: string | null,
  projectKey: string,
  issueId?: string,
): Promise<Ports> {
  const { config } = tenant;
  const sample = issueId ? await sampleFor(tenant.id, issueId) : null;
  const jira: JiraClient = await jiraAs(tenant, accountId);
  const projects = [...new Set([projectKey, ...config.incidentProjects, ...config.supportProjects])];
  let confluence: ConfluenceClient | undefined;
  const wiki = async () => {
    confluence ??= await confluenceAs(tenant, accountId);
    return confluence;
  };
  return {
    issues: {
      issue: (k) => jira.issue(k),
      comments: (k) => jira.comments(k),
      async search({ text, from, to, resolvedOnly, limit = 20 }) {
        const terms = searchTerms(text);
        return jira.search(
          `${[
            `project in (${projects.map(key).join(", ")})`,
            ...(terms ? [`text ~ ${quote(terms)}`] : []),
            `created >= ${ms(from)}`,
            `created <= ${ms(to)}`,
            ...(resolvedOnly ? ["statusCategory = Done"] : []),
          ].join(" AND ")} ORDER BY created DESC`,
          limit,
        );
      },
      url: (k) => issueUrl(tenant, k),
    },
    knowledge: sample
      ? sampleKnowledgePort
      : {
          async search(text, createdBefore) {
            const terms = searchTerms(text);
            if (!terms) return [];
            const spaces = config.knowledgeSpaces.length
              ? ` AND space in (${config.knowledgeSpaces.map(key).join(", ")})`
              : "";
            // CQL dates have day resolution; the day after keeps today's runbooks in.
            const before = new Date(createdBefore.getTime() + 86_400_000).toISOString().slice(0, 10);
            return (await wiki()).search(
              `type = page AND text ~ ${quote(terms)} AND created < "${before}"${spaces}`,
              8,
            );
          },
          page: async (id) => (await wiki()).page(id),
        },
    changes: sample ? sampleChangePort(sample) : changeStore(tenant.bbWorkspaceId, config),
  };
}
