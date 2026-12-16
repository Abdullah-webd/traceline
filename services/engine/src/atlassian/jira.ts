import { adfToText } from "./adf.ts";
import { ApiError, type RequestOptions, requestJson } from "./http.ts";

export interface JiraUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
  accountType?: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  projectKey: string;
  summary: string;
  description: string;
  issueType: string;
  status: string;
  statusCategory: string;
  priority: string | null;
  assignee: JiraUser | null;
  reporter: JiraUser | null;
  labels: string[];
  components: string[];
  createdAt: string;
  resolvedAt: string | null;
}

interface RawIssue {
  id: string;
  key: string;
  // biome-ignore lint/suspicious/noExplicitAny: Jira fields are site-defined.
  fields: Record<string, any>;
}

const FIELDS = [
  "summary",
  "description",
  "issuetype",
  "status",
  "priority",
  "assignee",
  "reporter",
  "labels",
  "components",
  "created",
  "resolutiondate",
  "project",
];

export function toIssue(raw: RawIssue): JiraIssue {
  const f = raw.fields;
  return {
    id: String(raw.id),
    key: raw.key,
    projectKey: f.project?.key ?? raw.key.replace(/-\d+$/, ""),
    summary: f.summary ?? "",
    description: adfToText(f.description),
    issueType: f.issuetype?.name ?? "",
    status: f.status?.name ?? "",
    statusCategory: f.status?.statusCategory?.key ?? "",
    priority: f.priority?.name ?? null,
    assignee: f.assignee ?? null,
    reporter: f.reporter ?? null,
    labels: f.labels ?? [],
    components: (f.components ?? []).map((c: { name: string }) => c.name),
    createdAt: f.created ?? new Date().toISOString(),
    resolvedAt: f.resolutiondate ?? null,
  };
}

/** Quote a value for JQL/CQL. Strips the characters that are reserved inside text search. */
export const quote = (value: string) => `"${value.replace(/[\\"]/g, " ").trim()}"`;
export const searchTerms = (value: string) =>
  value
    .replace(/[^\p{L}\p{N}_.-]+/gu, " ")
    .replace(/\s-+|-+\s/g, " ")
    .trim()
    .slice(0, 200);

export class JiraClient {
  readonly base: string;
  readonly #token: string;
  constructor(base: string, token: string) {
    this.base = base;
    this.#token = token;
  }

  call<T>(path: string, options?: RequestOptions) {
    return requestJson<T>("Jira", this.base, this.#token, path, options);
  }

  async issue(idOrKey: string): Promise<JiraIssue> {
    return toIssue(
      await this.call<RawIssue>(`/rest/api/3/issue/${encodeURIComponent(idOrKey)}`, {
        query: { fields: FIELDS.join(",") },
      }),
    );
  }

  async search(jql: string, maxResults = 25): Promise<JiraIssue[]> {
    const result = await this.call<{ issues?: RawIssue[] }>("/rest/api/3/search/jql", {
      method: "POST",
      json: { jql, maxResults, fields: FIELDS },
    });
    return (result.issues ?? []).map(toIssue);
  }

  async comments(key: string, max = 15): Promise<{ author: string; at: string; body: string }[]> {
    const result = await this.call<{
      comments: { author?: JiraUser; created: string; body: unknown }[];
    }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
      query: { maxResults: max, orderBy: "-created" },
    });
    return result.comments
      .map((c) => ({ author: c.author?.displayName ?? "unknown", at: c.created, body: adfToText(c.body) }))
      .reverse();
  }

  addComment(key: string, body: unknown, internal = false): Promise<{ id: string }> {
    return this.call(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
      method: "POST",
      json: {
        body,
        ...(internal ? { properties: [{ key: "sd.public.comment", value: { internal: true } }] } : {}),
      },
    });
  }

  createIssue(fields: Record<string, unknown>): Promise<{ id: string; key: string }> {
    return this.call("/rest/api/3/issue", { method: "POST", json: { fields } });
  }

  async issueTypes(projectKey: string): Promise<{ id: string; name: string; subtask: boolean }[]> {
    const result = await this.call<{ issueTypes?: { id: string; name: string; subtask: boolean }[] }>(
      `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`,
    );
    return (result.issueTypes ?? []).filter((t) => !t.subtask);
  }

  async createFields(projectKey: string, issueTypeId: string): Promise<Set<string>> {
    const result = await this.call<{ fields?: { fieldId: string }[] }>(
      `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${issueTypeId}`,
      { query: { maxResults: 200 } },
    );
    return new Set((result.fields ?? []).map((f) => f.fieldId));
  }

  async assign(key: string, accountId: string): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(key)}/assignee`, {
      method: "PUT",
      json: { accountId },
    });
  }

  /** An issue property's value, or null when the ticket does not have it. */
  async property<T>(key: string, property: string): Promise<T | null> {
    try {
      const result = await this.call<{ value: T }>(
        `/rest/api/3/issue/${encodeURIComponent(key)}/properties/${encodeURIComponent(property)}`,
      );
      return result.value ?? null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  async setProperty(key: string, property: string, value: unknown): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(key)}/properties/${encodeURIComponent(property)}`, {
      method: "PUT",
      json: value,
    });
  }

  async links(key: string): Promise<{ type: string; key: string }[]> {
    const raw = await this.call<RawIssue>(`/rest/api/3/issue/${encodeURIComponent(key)}`, {
      query: { fields: "issuelinks" },
    });
    return (raw.fields.issuelinks ?? []).map(
      (l: { type: { name: string }; inwardIssue?: { key: string }; outwardIssue?: { key: string } }) => ({
        type: l.type.name,
        key: (l.inwardIssue ?? l.outwardIssue)?.key ?? "",
      }),
    );
  }

  async linkTypes(): Promise<string[]> {
    const result = await this.call<{ issueLinkTypes: { name: string }[] }>("/rest/api/3/issueLinkType");
    return result.issueLinkTypes.map((t) => t.name);
  }

  async link(type: string, inwardKey: string, outwardKey: string): Promise<void> {
    await this.call("/rest/api/3/issueLink", {
      method: "POST",
      json: { type: { name: type }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } },
    });
  }

  myself(): Promise<JiraUser> {
    return this.call("/rest/api/3/myself");
  }

  async can(permission: string, issueKey?: string): Promise<boolean> {
    const result = await this.call<{ permissions: Record<string, { havePermission: boolean }> }>(
      "/rest/api/3/mypermissions",
      { query: { permissions: permission, issueKey } },
    );
    return result.permissions[permission]?.havePermission ?? false;
  }

  async assignableUser(projectKey: string, accountId: string): Promise<boolean> {
    try {
      const users = await this.call<JiraUser[]>("/rest/api/3/user/assignable/search", {
        query: { project: projectKey, accountId, maxResults: 1 },
      });
      return users.length > 0;
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) return false;
      throw error;
    }
  }

  /**
   * Keys of the projects where this person can create and edit tickets. Jira shows an app's issue panel only to
   * people who can edit the ticket, and in a service project that takes being one of its agents.
   */
  async editableProjects(projects: { key: string; type: string }[]): Promise<string[]> {
    const permitted = async (permissions: string[]) =>
      (
        await this.call<{ projects: { key: string }[] }>("/rest/api/3/permissions/project", {
          method: "POST",
          json: { permissions },
        })
      ).projects.map((p) => p.key);
    const [edit, agent] = await Promise.all([
      permitted(["CREATE_ISSUES", "EDIT_ISSUES"]),
      permitted(["SERVICEDESK_AGENT"]),
    ]);
    return projects
      .filter((p) => edit.includes(p.key) && (p.type !== "service_desk" || agent.includes(p.key)))
      .map((p) => p.key);
  }

  async projects(): Promise<{ key: string; name: string; type: string }[]> {
    const out: { key: string; name: string; type: string }[] = [];
    for (let startAt = 0; startAt < 500; startAt += 50) {
      const page = await this.call<{
        isLast: boolean;
        values: { key: string; name: string; projectTypeKey: string }[];
      }>("/rest/api/3/project/search", { query: { startAt, maxResults: 50, orderBy: "key" } });
      out.push(...page.values.map((v) => ({ key: v.key, name: v.name, type: v.projectTypeKey })));
      if (page.isLast) break;
    }
    return out;
  }

  serverInfo(): Promise<{ baseUrl: string }> {
    return this.call("/rest/api/3/serverInfo");
  }
}
