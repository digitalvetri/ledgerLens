#!/bin/sh
# wait-healthy.sh <app url> <commit sha> <seconds>
# Succeeds once <app url>/api/health answers ok (database and Redis reachable) from the image built at <commit sha>.
set -u
url="${1%/}/api/health"; want="$2"; limit="${3:-600}"; waited=0
while [ "$waited" -lt "$limit" ]; do
  body=$(curl -fsS --max-time 10 "$url" 2>/dev/null || true)
  case "$body" in
    *'"ok":true'*"\"version\":\"$want\""*) echo "Healthy on $want after ${waited}s: $body"; exit 0 ;;
  esac
  sleep 15; waited=$((waited + 15))
done
echo "::error::$url did not report a healthy $want within ${limit}s (last answer: ${body:-none})"
exit 1
