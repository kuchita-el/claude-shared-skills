#!/usr/bin/env bash
# 試作: C 案の Claude Code の統括を起動するときの --settings を、作業ツリーの根の絶対パスから作る。
# usage: c-settings.sh <repo> [minimal]
#  minimal: blockWritesOutsideWorkingDirectories とサンドボックスだけ（作業ツリーの中の保護を足さない）
set -euo pipefail
repo=$1
if [ "${2:-}" = minimal ]; then
  jq -nc '{sandbox:{enabled:true,autoAllowBashIfSandboxed:true,allowUnsandboxedCommands:false},permissions:{blockWritesOutsideWorkingDirectories:true}}'
  exit 0
fi
# 作業ツリーの中で、ホストの設定と git の制御に当たるもの。編集の道具には「作業ツリーの外」と数えさせ、
# サンドボックスのコマンドには書き込みを禁じる（.git/hooks・.git/config・.mcp.json はサンドボックスの既定で禁じられる）。
jq -nc --arg r "$repo" '
  ([".mcp.json", ".git", ".claude", ".codex", ".agents"] | map($r + "/" + .)) as $ex |
  {sandbox:{enabled:true,autoAllowBashIfSandboxed:true,allowUnsandboxedCommands:false,
            filesystem:{denyWrite:([".claude", ".codex", ".agents"] | map($r + "/" + .))}},
   permissions:{blockWritesOutsideWorkingDirectories:true, workingDirectoriesExclude:$ex}}'
