import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import pg from "pg";
import { env } from "../config.ts";
import { db } from "../db/client.ts";
import { log } from "./log.ts";

const CHANNEL = "traceline";
const emitter = new EventEmitter().setMaxListeners(0);
let listener: pg.Client | undefined;
let stopping = false;

/** Announce that a row changed. Works across engine instances. */
export async function announce(id: string): Promise<void> {
  await db().execute(sql`select pg_notify(${CHANNEL}, ${id})`);
}

export function onChange(id: string, handler: () => void): () => void {
  emitter.on(id, handler);
  return () => emitter.off(id, handler);
}

/**
 * Subscribe first, then read state, then wait: a change that lands between the read and the
 * wait is remembered. `next` also returns after `ms`, so a lost notification only costs a delay.
 */
export function watch(ids: string[], signal?: AbortSignal) {
  let dirty = false;
  let wake: (() => void) | undefined;
  const notice = () => {
    dirty = true;
    wake?.();
  };
  for (const id of ids) emitter.on(id, notice);
  signal?.addEventListener("abort", notice);
  return {
    async next(ms: number): Promise<void> {
      if (!dirty)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      dirty = false;
      wake = undefined;
    },
    close() {
      for (const id of ids) emitter.off(id, notice);
      signal?.removeEventListener("abort", notice);
    },
  };
}

export async function startEvents(): Promise<void> {
  stopping = false;
  const client = new pg.Client({ connectionString: env().DATABASE_URL });
  client.on("notification", (message) => message.payload && emitter.emit(message.payload));
  client.on("error", (error) => log.warn({ err: error.message }, "notification listener failed"));
  client.on("end", () => {
    if (!stopping) setTimeout(() => startEvents().catch(() => client.emit("end")), 2_000);
  });
  await client.connect();
  await client.query(`listen ${CHANNEL}`);
  listener = client;
}

export async function stopEvents(): Promise<void> {
  stopping = true;
  await listener?.end();
  listener = undefined;
}
