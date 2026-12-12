#!/bin/bash
# Deploy the engine and wait until that exact deployment is live and healthy.
set -euo pipefail
cd "$(dirname "$0")/.."
URL="${ENGINE_URL:-https://engine-production-9447161e.up.railway.app}"
ID=$(railway up --service engine --detach --json -m "$(git log -1 --format=%s)" | tail -1 | python3 -c 'import json,sys; print(json.load(sys.stdin)["deploymentId"])')
for _ in $(seq 60); do
  STATUS=$(railway deployment list --service engine --json | python3 -c '
import json, sys
d = json.load(sys.stdin); d = d if isinstance(d, list) else d["deployments"]
print(next((x["status"] for x in d if x["id"] == sys.argv[1]), "MISSING"))' "$ID")
  case "$STATUS" in SUCCESS) break ;; FAILED | CRASHED | REMOVED) echo "deployment $ID: $STATUS"; railway logs --service engine --lines 40; exit 1 ;; esac
  sleep 5
done
echo "deployment $ID: $STATUS"
curl -sSf "$URL/health"; echo
