#!/usr/bin/env bash
# 試作: 対話のホストを tmux で操作する。usage: tui.sh start <名> <コマンド> | send <名> <文> | key <名> <キー...> | shot <名> | stop <名>
set -uo pipefail
op=$1; name=spike-$2; shift 2
case $op in
  start) tmux new-session -d -s "$name" -x 220 -y 60 "$*; sleep 600" ;;
  send) tmux send-keys -t "$name" -l "$*"; sleep 0.5; tmux send-keys -t "$name" Enter ;;
  key) tmux send-keys -t "$name" "$@" ;;
  shot) tmux capture-pane -p -t "$name" | sed -e 's/[[:space:]]*$//' | awk 'NF || prev {print} {prev=NF}' | tail -${LINES_TAIL:-45} ;;
  stop) tmux kill-session -t "$name" ;;
esac
