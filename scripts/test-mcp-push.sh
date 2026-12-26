#!/usr/bin/env bash
# Push a live HTML artboard straight onto Paper for iPad over authenticated local Paper MCP (port 4318).
# Usage:
#   ./scripts/test-mcp-push.sh <IPAD_LAN_IP_OR_URL> <SESSION_BEARER_TOKEN>
# Example:
#   ./scripts/test-mcp-push.sh 172.31.3.159 paper_a1b2c3d4e5f6
set -euo pipefail

RAW="${1:-127.0.0.1}"
TOKEN="${2:-${PAPER_MCP_TOKEN:-}}"

if [[ -z "$TOKEN" ]]; then
  echo "Usage: $0 <IPAD_IP_OR_URL> <SESSION_BEARER_TOKEN>"
  echo "Tip: Tap 'MCP live' in Paper for iPad to view the per-session Bearer token."
  exit 1
fi

CLEAN="${RAW#http://}"
CLEAN="${CLEAN#https://}"
CLEAN="${CLEAN%%/*}"

if [[ "$CLEAN" == *:* ]]; then
  HOST="${CLEAN%:*}"
  PORT="${CLEAN##*:}"
else
  HOST="$CLEAN"
  PORT="4318"
fi

TARGET="http://${HOST}:${PORT}/mcp/write_html"
echo "Pushing live HTML card -> ${TARGET}"

curl -fsS --max-time 10 -X POST "$TARGET" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${TOKEN}" \
  -d '{
    "id": "mcp-live-card",
    "name": "Claude MCP · Live Card",
    "html": "<div style=\"display:flex;flex-direction:column;gap:10px;\"><span style=\"font-family:monospace;font-size:10px;color:#4C8EEF;font-weight:600;\">STREAMED VIA PAPER MCP</span><h2 style=\"font-size:22px;font-weight:700;letter-spacing:-0.03em;margin:0;color:#181818;\">Live from Claude Code</h2><p style=\"font-size:12px;color:#555;margin:0;line-height:1.45;\">Plain HTML &amp; CSS Flexbox pushed straight onto your M2 iPad Pro over authenticated local Wi-Fi.</p><div style=\"display:flex;gap:8px;margin-top:4px;\"><span style=\"padding:6px 12px;border-radius:999px;background:#181818;color:#FFF;font-size:11px;font-weight:600;\">Inspect with Pencil 2</span><span style=\"padding:6px 12px;border-radius:999px;border:1px solid #DDD;font-size:11px;color:#333;\">120Hz</span></div></div>"
  }'
echo ""
