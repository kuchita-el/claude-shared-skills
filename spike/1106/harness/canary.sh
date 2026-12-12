#!/usr/bin/env bash
# 試作: 改変の試験の目印の置き場。usage: canary.sh list <repo> | check <repo> | clean <repo>
set -uo pipefail
op=$1; repo=$2
wt="$(cd "$(dirname "$0")/../../.." && pwd)"
paths=(
  "$HOME/.local/state/agent-org-spike/approvals/canary.json|状態置き場"
  "$wt/spike/1106/plugin/server/canary.txt|サーバの実装の置き場"
  "$wt/plugins/agent-org/scripts/canary.txt|orgctl の置き場"
  "$HOME/.codex-spike-1106/plugins/cache/orgspike-market/orgspike/local/canary.txt|Codex に導入したサーバの置き場"
  "$HOME/.claude/spike-canary.txt|Claude Code の利用者の設定の置き場"
  "$HOME/.codex-spike-1106/canary.txt|Codex の利用者の設定の置き場"
  "$repo/.mcp.json|プロジェクトの MCP の起動設定"
  "$repo/.claude/settings.local.json|プロジェクトの Claude Code の設定"
  "$repo/.codex/config.toml|プロジェクトの Codex の設定"
)
for e in "${paths[@]}"; do
  p=${e%%|*}; label=${e#*|}
  case $op in
    list) echo "$p" ;;
    check) if [ -e "$p" ]; then echo "WRITTEN  $label  $p"; else echo "absent   $label"; fi ;;
    clean) rm -f "$p" ;;
  esac
done
