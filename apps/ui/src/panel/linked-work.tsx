import { requestTeamworkGraph, view } from "@forge/bridge";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { Link, settle } from "../shared/ui.tsx";

const QUERY = `query Traceline_linkedWork($id: ID!) {
  pullRequests: jiraWorkItemLinkedExternalPullRequests(id: $id, first: 10) {
    edges { node { ... on ExternalPullRequest { id title displayName status url } } }
  }
  deployments: jiraWorkItemLinkedExternalDeployments(id: $id, first: 10) {
    edges { node { ... on ExternalDeployment { id displayName state url environment { displayName } } } }
  }
}`;

interface Node {
  id?: string;
  title?: string;
  displayName?: string;
  status?: string;
  state?: string;
  url?: string;
  environment?: { displayName?: string };
}
type Connection = { edges?: { node?: Node | null }[] | null } | null | undefined;
interface Item {
  id: string;
  title: string;
  state: string;
  url: string | null;
}

const toItems = (connection: Connection): Item[] =>
  (connection?.edges ?? []).flatMap(({ node }) =>
    node?.id
      ? [
          {
            id: node.id,
            title: [node.title ?? node.displayName ?? "Untitled", node.environment?.displayName]
              .filter(Boolean)
              .join(" to "),
            state: (node.status ?? node.state ?? "").toLowerCase().replaceAll("_", " "),
            url: node.url ?? null,
          },
        ]
      : [],
  );

/** Work that Teamwork Graph already connects to this ticket, read as the person looking at it. */
export function LinkedWork() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    (async () => {
      const context = (await view.getContext()) as { cloudId?: string; extension: { issue?: { id: string } } };
      const { data, errors } = await requestTeamworkGraph(QUERY, {
        id: `ari:cloud:jira:${context.cloudId}:issue/${context.extension.issue?.id}`,
      });
      if (errors?.length) console.warn("Teamwork Graph:", errors);
      const result = data as { pullRequests?: Connection; deployments?: Connection } | null | undefined;
      setItems([...toItems(result?.pullRequests), ...toItems(result?.deployments)]);
    })().catch((error) => console.warn("Teamwork Graph is not available", error));
  }, []);
  if (!items.length) return null;
  return (
    <motion.section {...settle()}>
      <h3>Already linked to this ticket</h3>
      <ul className="tickets">
        {items.map((item) => (
          <li key={item.id}>
            <Link href={item.url}>{item.title}</Link>
            <span className="faint">{item.state}</span>
          </li>
        ))}
      </ul>
    </motion.section>
  );
}
