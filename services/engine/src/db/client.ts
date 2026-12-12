import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { env } from "../config.ts";
import { log } from "../lib/log.ts";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;

let pool: pg.Pool | undefined;
let database: Db | undefined;

export function db(): Db {
  if (!database) {
    pool = new pg.Pool({ connectionString: env().DATABASE_URL, max: 12 });
    pool.on("error", (error) => log.error({ err: error.message }, "idle database client failed"));
    database = drizzle(pool, { schema });
  }
  return database;
}

export async function runMigrations(): Promise<void> {
  // dist/index.js sits one level below the package root, src/db/client.ts two.
  const folder = ["../drizzle", "../../drizzle"]
    .map((path) => resolve(import.meta.dirname, path))
    .find((path) => existsSync(path));
  if (!folder) throw new Error("Migrations folder not found");
  await migrate(db(), { migrationsFolder: folder });
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  database = undefined;
}

export { schema };
