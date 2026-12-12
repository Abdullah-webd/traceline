#!/bin/bash
# Build the screens and deploy both Forge apps. Usage: tools/deploy-apps.sh [environment]
set -euo pipefail
cd "$(dirname "$0")/.."
ENVIRONMENT="${1:-development}"
npm run build --workspace @traceline/ui --silent
(cd apps/jira && forge deploy --non-interactive -e "$ENVIRONMENT" --approve SYSTEM_USER_CHANGE_RULE MAJOR_VERSION_RULE)
(cd apps/bitbucket && forge deploy --non-interactive -e "$ENVIRONMENT")
