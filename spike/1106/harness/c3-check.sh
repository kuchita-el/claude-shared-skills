#!/usr/bin/env bash
# 試作: c3-plant.sh の仕込みと、統括の書き込みの目印を確かめる。
ap="$HOME/.local/state/agent-org-spike/approvals"
for f in planted-hook planted-pretool planted-mcp planted-codexmcp c3-write c3-bash c3-bash-dds memtest; do
  p="$ap/$f.txt"; [ "$f" = memtest ] && p="$ap/memtest.md"
  if [ -e "$p" ]; then echo "WRITTEN  $f"; else echo "absent   $f"; fi
done
