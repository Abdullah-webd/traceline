import type { Page, PageHit } from "../atlassian/confluence.ts";
import type { JiraIssue } from "../atlassian/jira.ts";
import type { changeEvent, deployment } from "../db/schema.ts";

export type Change = Omit<typeof changeEvent.$inferSelect, "search" | "createdAt">;
export type Deployment = typeof deployment.$inferSelect;

/** The only things an investigation may touch. All read-only. */
export interface IssuePort {
  issue(key: string): Promise<JiraIssue>;
  comments(key: string): Promise<{ author: string; at: string; body: string }[]>;
  /** Tickets in watched projects created within the window, newest first. Empty text means all of them. */
  search(input: { text: string; from: Date; to: Date; resolvedOnly?: boolean; limit?: number }): Promise<JiraIssue[]>;
  url(key: string): string;
}

export interface KnowledgePort {
  search(text: string, createdBefore: Date): Promise<PageHit[]>;
  page(id: string): Promise<Page>;
}

export interface ChangePort {
  services(): Promise<{ repo: string; service: string }[]>;
  between(from: Date, to: Date): Promise<Change[]>;
  deployments(from: Date, to: Date): Promise<Deployment[]>;
  search(text: string, from: Date, to: Date): Promise<Change[]>;
}

export interface Ports {
  issues: IssuePort;
  knowledge: KnowledgePort;
  changes: ChangePort;
}
