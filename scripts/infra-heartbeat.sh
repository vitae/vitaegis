#!/usr/bin/env bash
# usage: infra-heartbeat.sh <component> <host> <ok|warn|down> ['{"json":"detail"}']
# needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (root-only env file on each box)
set -euo pipefail
: "${SUPABASE_URL:?}" "${SUPABASE_SERVICE_ROLE_KEY:?}"
detail="${4:-}"; [ -n "$detail" ] || detail="{}"
body=$(printf '{"component":"%s","host":"%s","status":"%s","detail":%s,"updated_at":"%s"}' \
  "$1" "$2" "${3:-ok}" "$detail" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
curl -fsS -X POST "$SUPABASE_URL/rest/v1/infra_heartbeat?on_conflict=component" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: resolution=merge-duplicates,return=minimal" -d "$body"
