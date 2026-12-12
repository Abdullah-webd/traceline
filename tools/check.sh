#!/bin/bash
# Whole-app check before any push: static gates, then a browser crawl of the production build
# against a throwaway database. Usage: tools/check.sh   (needs Postgres; see TEST_DATABASE_URL)
set -euo pipefail
cd "$(dirname "$0")/.."
npm run typecheck --silent
npm run lint --silent
npm test --silent
npm run build --silent
npm run e2e --silent
set -a; [ -f .env ] && . ./.env; set +a
# Never the real database or the real AI key: this process must not touch live data.
export DATABASE_URL="${TEST_DATABASE_URL:-postgres://traceline@localhost:5544/traceline_test}"
export OPENAI_API_KEY=test PORT=8098 LOG_LEVEL=warn LANGFUSE_PUBLIC_KEY= LANGFUSE_SECRET_KEY=
(cd services/engine && exec node --enable-source-maps dist/index.js) & server=$!
trap 'kill $server 2>/dev/null' EXIT
for _ in $(seq 40); do curl -sf localhost:8098/health >/dev/null && break; sleep 0.5; done
node ~/.claude/skills/ship-verify/scripts/smoke.mjs http://localhost:8098 --out .verify
