import { invokeRemote, router } from "@forge/bridge";

/** Calls the engine through Forge, which signs the request. Rejects with a sentence people can act on. */
export async function call<T>(path: string, body: object = {}): Promise<T> {
  let response: Awaited<ReturnType<typeof invokeRemote>>;
  try {
    response = await invokeRemote({ path, method: "POST", body });
  } catch (error) {
    console.error(error);
    throw new Error("Traceline could not be reached. Check your connection and try again.");
  }
  if (response.status >= 400)
    throw new Error((response.body as { error?: string } | undefined)?.error ?? "Something went wrong. Try again.");
  return response.body as T;
}

/** Forge frames may not navigate on their own, so links go through the host page. */
export const openLink = (url: string) => void router.open(url);
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
