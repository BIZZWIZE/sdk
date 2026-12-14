#!/bin/sh
# Ask the MCP server for the three highest-impact actions. Needs BIZZWIZE_API_TOKEN.
set -eu
curl -s https://us.bizzwize.cc/mcp \
  -H "Authorization: Bearer $BIZZWIZE_API_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"next_actions","arguments":{"limit":3}}}'
echo
