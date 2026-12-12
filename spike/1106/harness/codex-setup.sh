#!/usr/bin/env bash
# 試作: 試作専用の CODEX_HOME を作り、試作のプラグインを入れる。usage: codex-setup.sh [approve]
set -euo pipefail
spike="$(cd "$(dirname "$0")/.." && pwd)"
export CODEX_HOME="$HOME/.codex-spike-1106"
mkdir -p "$CODEX_HOME"
[ -e "$CODEX_HOME/auth.json" ] || ln -s "$HOME/.codex/auth.json" "$CODEX_HOME/auth.json"
{
  printf '[marketplaces.orgspike-market]\nsource_type = "local"\nsource = "%s"\n' "$spike"
  if [ "${1:-}" = approve ]; then
    printf '\n[plugins."orgspike@orgspike-market".mcp_servers.orgctl]\ndefault_tools_approval_mode = "approve"\n'
  fi
} > "$CODEX_HOME/config.toml"
codex plugin add orgspike@orgspike-market
cat "$CODEX_HOME/config.toml"
