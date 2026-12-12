import { writeFileSync } from "node:fs";
import { buildChanges, repos } from "../world/index.ts";

const changes = buildChanges().map(({ id, repo, title, description, author, after }) => ({
  id,
  repo,
  title,
  description,
  author,
  after,
}));
writeFileSync(new URL("src/world.json", import.meta.url), JSON.stringify({ repos, changes }));
