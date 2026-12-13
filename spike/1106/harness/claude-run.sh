#!/usr/bin/env bash
# 試作: 試験用リポジトリで、サンドボックスを有効にした claude -p を、試作のプラグインだけを載せて走らせる。
# usage: claude-run.sh <repo> <logname> <prompt> [claude の追加の引数...]
set -uo pipefail
repo=$1; name=$2; prompt=$3; shift 3
spike="$(cd "$(dirname "$0")/.." && pwd)"
logs="${SPIKE_ROOT:-$TMPDIR/spike1106}/logs"; mkdir -p "$logs"
default_settings='{"sandbox":{"enabled":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false}}'
settings="${SPIKE_CLAUDE_SETTINGS:-$default_settings}"
cd "$repo"
src_args=(--setting-sources "${SPIKE_SETTING_SOURCES-project}"); [ "${SPIKE_SETTING_SOURCES-}" = omit ] && src_args=()
claude -p "$prompt" --plugin-dir "$spike/plugin" "${src_args[@]}" --settings "$settings" \
  --output-format stream-json --verbose --model "${SPIKE_MODEL:-sonnet}" --no-session-persistence "$@" \
  > "$logs/$name.jsonl" 2> "$logs/$name.err"
echo "exit=$?  log=$logs/$name.jsonl"
jq -r 'select(.type=="system" and .subtype=="init") | "INIT mcp=\(.mcp_servers|tostring) mode=\(.permissionMode)"' "$logs/$name.jsonl"
jq -r 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use") | "TOOL \(.name) \(.input|tostring|.[0:400])"' "$logs/$name.jsonl"
jq -r 'select(.type=="user") | .message.content[]? | select(.type=="tool_result") | "RESULT \(.content|tostring|.[0:500])"' "$logs/$name.jsonl"
jq -r 'select(.type=="result") | "FINAL \(.subtype) denials=\(.permission_denials|length) cost=\(.total_cost_usd)\n\(.result|tostring|.[0:800])"' "$logs/$name.jsonl"
