#!/usr/bin/env bash
# pr-demo agent — films important PR features and holds each video until a person approves it.
#
# The flow is in lib/pr-demo/pipeline.js; this wrapper keeps the agent contract (report.md + result.json),
# the ai_allowed gate and the lock. The lock is GLOBAL, not per target: one app boot and one render at a
# time on this machine, whatever the number of repos.
#
# Inputs (env): RUN_DIR TARGET TARGET_PATH AI_ALLOWED. PR_DEMO_ONLY_DECISIONS=1 handles decisions and stops.
. "$SENTINEL_HOME/lib/common.sh"
rd="$RUN_DIR"
skip(){ echo "# pr-demo — $1" > "$rd/report.md"; jq -n --arg s "$1" '{verdict:"skipped",summary:$s,findings:0,cost:"",skipped:true,sha:""}' > "$rd/result.json"; exit 0; }

[ "$AI_ALLOWED" = "true" ] || skip "ai_allowed is false"
lock_acquire pr-demo || skip "another pr-demo run is in progress"
finish(){ node "$SENTINEL_HOME/bin/pr-demo.js" reap || true; find "$rd" -type d -name render-tmp -prune -exec rm -rf {} +; lock_release pr-demo; }
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

DRY_RUN="$DRY_RUN" node "$SENTINEL_HOME/bin/pr-demo.js" tick "$TARGET"
