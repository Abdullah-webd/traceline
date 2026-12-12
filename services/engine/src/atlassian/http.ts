import { setTimeout as sleep } from "node:timers/promises";

export class ApiError extends Error {
  readonly status: number;
  readonly service: string;
  constructor(service: string, status: number, path: string, detail: string) {
    super(`${service} ${status} on ${path}: ${detail}`);
    this.status = status;
    this.service = service;
  }
}

export interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | boolean | string[] | undefined>;
  json?: unknown;
  form?: FormData;
  accept?: string;
  timeoutMs?: number;
}

const MAX_ATTEMPTS = 4;

/** Fetch with timeout and backoff. Writes are retried only on 429, where nothing was applied. */
export async function request(
  service: string,
  base: string,
  token: string,
  path: string,
  options: RequestOptions = {},
): Promise<Response> {
  const method = options.method ?? "GET";
  const url = new URL(base.replace(/\/$/, "") + path);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: options.accept ?? "application/json",
  };
  let body: string | FormData | undefined;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form) body = options.form;

  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      if (method === "GET" && attempt < MAX_ATTEMPTS) {
        await sleep(250 * 2 ** attempt);
        continue;
      }
      throw new ApiError(service, 0, path, error instanceof Error ? error.message : "network error");
    }
    if (response.ok) return response;
    const retryable = response.status === 429 || (response.status >= 500 && method === "GET");
    if (retryable && attempt < MAX_ATTEMPTS) {
      const retryAfter = Number(response.headers.get("retry-after"));
      await response.body?.cancel();
      await sleep(
        Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 400 * 2 ** attempt, 15_000),
      );
      continue;
    }
    throw new ApiError(service, response.status, path, (await response.text()).slice(0, 500));
  }
}

export async function requestJson<T>(
  service: string,
  base: string,
  token: string,
  path: string,
  options?: RequestOptions,
): Promise<T> {
  const response = await request(service, base, token, path, options);
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
