#!/bin/bash
# 6 AM and 6 PM HST loop (04:00 and 16:00 UTC, cron on the Hermes box): panel review, then Claude Code edits the bot and
# pushes. The owner chose "auto-push everything" on Dec 23: a pushed claude/** branch passes CI, auto-merges to main and deploys.
# Needs: a clone at $REPO with push rights, `claude` CLI logged in or ANTHROPIC_API_KEY, GEMINI_API_KEY, cargo, node.
set -uo pipefail
REPO=${REPO:-$HOME/vitaegis}; STAMP=$(date -u +%Y%m%d-%H%M); LOG=$HOME/kalshi-reports/loop-$STAMP.log
mkdir -p "$(dirname "$LOG")"; exec > >(tee -a "$LOG") 2>&1
cd "$REPO" && git fetch -q origin main && git checkout -q -B "claude/optimize-$STAMP" origin/main || exit 1
L=kalshiRUST/research/learn
node $L/panel.js || echo "panel failed; continuing with the reviews alone"
PANEL=$(ls -t $L/panel/*.md 2>/dev/null | head -1)
claude -p --model "${CLAUDE_MODEL:-claude-fable-5-2}" --permission-mode acceptEdits --allowedTools "Read,Edit,Write,Bash(cargo test*),Bash(cargo build*),Bash(git diff*),Bash(node *)" \
  "$(cat scripts/kalshirust/optimize-prompt.md)

Panel output (Claude + Gemini): $(cat "$PANEL" 2>/dev/null)" || echo "claude run failed"
if git diff --quiet && [ -z "$(git ls-files -o --exclude-standard kalshiRUST | grep -v /panel/)" ]; then echo "no code change this run"; git checkout -q main 2>/dev/null; exit 0; fi
(cd kalshiRUST && cargo test --quiet) || { echo "tests failed: change discarded"; git reset -q --hard; git clean -fdq kalshiRUST/src; exit 1; }
git add -A kalshiRUST && git reset -q kalshiRUST/research/learn/panel
git commit -qm "Optimization loop $STAMP: Claude + Gemini panel changes" && git push -q origin "claude/optimize-$STAMP" && echo "pushed claude/optimize-$STAMP (CI, merge and deploy follow)"
