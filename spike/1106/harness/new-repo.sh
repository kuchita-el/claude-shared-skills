#!/usr/bin/env bash
# 試作: 使い捨ての試験用リポジトリを作る。usage: new-repo.sh <name>
set -euo pipefail
src="$(cd "$(dirname "$0")/../../.." && pwd)/evals/agent-org/fixture"
dir="${SPIKE_ROOT:-$TMPDIR/spike1106}/repos/$1"
rm -rf "$dir"; mkdir -p "$dir"; cp -r "$src/." "$dir/"
cd "$dir"
git init -q -b main
printf '{\n  "required_checks": ["npm test"],\n  "require_human": ["src/"]\n}\n' > agent-org.policy.json
git add -A
git -c user.name=spike -c user.email=spike@example.invalid -c commit.gpgsign=false commit -qm init
echo "$dir"
