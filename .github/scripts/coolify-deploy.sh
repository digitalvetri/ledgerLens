#!/bin/sh
# Asks Coolify to redeploy the app (pulls the :latest images). Needs COOLIFY_URL, COOLIFY_TOKEN, COOLIFY_APP_UUID.
set -eu
curl -fsS -X POST "${COOLIFY_URL%/}/api/v1/deploy" \
  -H "Authorization: Bearer $COOLIFY_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"uuid\":\"$COOLIFY_APP_UUID\"}"
echo
