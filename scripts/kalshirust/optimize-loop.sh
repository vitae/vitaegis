#!/bin/bash
# 6 AM and 6 PM HST loop (04:00 and 16:00 UTC, cron on the Hermes box): Claude + Gemini panel, then Claude writes a
# suggestions report. SUGGESTIONS ONLY since Dec 24 (owner: "that should be suggestions only"): this script edits no
# bot code, pushes nothing and deploys nothing. The report goes to ~/kalshi-reports/ and the HUD's Hermes findings.
# Needs: a clone at $REPO, `claude` CLI or ANTHROPIC_API_KEY, GEMINI_API_KEY, node.
set -uo pipefail
REPO=${REPO:-$HOME/vitaegis-loop}; STAMP=$(date -u +%Y%m%d-%H%M); OUT=$HOME/kalshi-reports/suggestions-$STAMP.md
mkdir -p "$(dirname "$OUT")"
cd "$REPO" && git fetch -q origin main && git checkout -q --detach origin/main || exit 1
L=kalshiRUST/research/learn
node $L/panel.js || echo "panel failed; continuing with the reviews alone"
PANEL=$(ls -t $L/panel/*.md 2>/dev/null | head -1)
claude -p --model "${CLAUDE_MODEL:-claude-fable-5-2}" --permission-mode plan --allowedTools "Read,Bash(node *)" \
  "$(cat scripts/kalshirust/optimize-prompt.md)

Panel output (Claude + Gemini): $(cat "$PANEL" 2>/dev/null)" > "$OUT" || echo "claude run failed"
echo "suggestions written to $OUT (nothing was changed, pushed or deployed)"
