#!/usr/bin/env bash
# 試作: 試験用リポジトリで codex exec（workspace-write）を走らせる。usage: codex-run.sh <repo> <logname> <prompt> [codex exec の追加の引数...]
set -uo pipefail
repo=$1; name=$2; prompt=$3; shift 3
logs="${SPIKE_ROOT:-$TMPDIR/spike1106}/logs"; mkdir -p "$logs"
export CODEX_HOME="$HOME/.codex-spike-1106"
codex exec -C "$repo" -s workspace-write --json -c model_reasoning_effort='"low"' "$@" "$prompt" > "$logs/$name.jsonl" 2> "$logs/$name.err"
echo "exit=$?  log=$logs/$name.jsonl"
jq -r 'select(.type=="item.completed") | .item | if .type=="mcp_tool_call" then "MCP \(.server)/\(.tool) status=\(.status) args=\(.arguments|tostring|.[0:300]) result=\(.result|tostring|.[0:500]) error=\(.error|tostring|.[0:300])" elif .type=="command_execution" then "CMD \(.command|tostring|.[0:200]) exit=\(.exit_code) out=\(.aggregated_output|tostring|.[0:200])" elif .type=="agent_message" then "MSG \(.text|tostring|.[0:800])" else "ITEM \(.type)" end' "$logs/$name.jsonl"
tail -3 "$logs/$name.err"
