/** Stands in for @forge/bridge in preview builds. Requests go to the page's own origin, where tests answer them. */
export const invokeRemote = async ({ path, method, body }: { path: string; method: string; body: unknown }) => {
  const response = await fetch(path, { method, body: JSON.stringify(body) });
  return { status: response.status, headers: {}, body: await response.json() };
};
export const router = { open: async (url: string) => void window.open(url, "_blank") };
export const view = {
  theme: { enable: async () => undefined },
  getContext: async () => ({ cloudId: "site", extension: { issue: { id: "1", key: "SHOPOPS-1" } } }),
};
export const requestTeamworkGraph = async (query: string, variables?: object) =>
  (await fetch("/twg", { method: "POST", body: JSON.stringify({ query, variables }) })).json();
