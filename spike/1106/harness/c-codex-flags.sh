#!/usr/bin/env bash
# 試作: C 案の Codex の統括の起動引数（1行に1つ）。-s は権限プロファイルと併用できないので使わない。
# 作業ツリーは書けるが、相手のホストの設定（.mcp.json・.claude）は読み取りだけにする。.git・.codex・.agents は既定で読み取り専用。
# usage: c-codex-flags.sh [granular]   granular: 昇格・権限の要求は拒み、MCP の elicitation だけ人間へ通す
cat <<'X'
-c
default_permissions="agentorg"
-c
permissions.agentorg={extends=":workspace", filesystem={":workspace_roots"={"."="write", ".mcp.json"="read", ".claude"="read"}}}
-c
approvals_reviewer="auto_review"
X
if [ "${1:-}" = granular ]; then
  printf '%s\n' -c 'approval_policy={granular={sandbox_approval=false, rules=false, skill_approval=false, request_permissions=false, mcp_elicitations=true}}'
else
  printf '%s\n' -c 'approval_policy="never"'
fi
