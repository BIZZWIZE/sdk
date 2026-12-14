#!/bin/sh
# Create a scorecard, then list the workspace's scorecards. Needs BIZZWIZE_API_TOKEN.
set -eu
curl -s --max-time 180 https://us.bizzwize.cc/api/v1/scorecards \
  -H "Authorization: Bearer $BIZZWIZE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"domain\": \"${1:-example.com}\"}"
echo
curl -s https://us.bizzwize.cc/api/v1/workspace/scorecards \
  -H "Authorization: Bearer $BIZZWIZE_API_TOKEN"
echo
