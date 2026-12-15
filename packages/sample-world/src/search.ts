import { pages, type WorldPage } from "./knowledge.ts";

export const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [];

/** Like Jira and Confluence: every query word must appear, or a prefix of it. */
export const matches = (query: string, text: string) => {
  const have = words(text);
  const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");
  return words(query).every((q) => have.some((w) => stem(w) === stem(q)));
};

export const searchPages = (text: string): WorldPage[] => pages.filter((p) => matches(text, `${p.title} ${p.body}`));

/** A diff mentions any of the words: the loose search an engineer would run over recent changes. */
export const diffMentions = (text: string, diff: string) => {
  const lower = diff.toLowerCase();
  return words(text).some((w) => lower.includes(w));
};
