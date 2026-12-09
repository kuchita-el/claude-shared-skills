#!/usr/bin/env bats
load 'helpers/common'

# agent-org の決定論的ディスパッチャ（plugins/agent-org/scripts/orgctl.mjs）の試験。
# 実行基盤（claude / codex）は偽物に差し替える。偽物は環境変数で振る舞いを変え、受け取った引数を記録する。
# 題材のリポジトリは試験ごとに $BATS_TEST_TMPDIR へ作る。配布物へ fixture を置かない。

setup() {
  SUT="$REPO_ROOT/plugins/agent-org/scripts/orgctl.mjs"
  BIN="$BATS_TEST_TMPDIR/bin"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$BIN" "$REPO/src" "$REPO/docs"
  write_stub "$BIN/claude"
  write_stub "$BIN/codex"
  # 試験の環境に bubblewrap が無くても、Claude のサンドボックスが使える前提で動かす（不在時の拒否は別の試験で見る）。
  # 偽の bubblewrap。隔離はせず、`--` の後のコマンドをそのまま走らせる（隔離そのものは実物の試験で確かめる）
  printf '#!/bin/sh\necho "$*" >>"%s"\nwhile [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n' "$BATS_TEST_TMPDIR/bwrap.log" >"$BIN/bwrap"
  printf '#!/bin/sh\nexit 0\n' >"$BIN/socat"
  chmod +x "$BIN"/*
  export PATH="$BIN:$PATH"
  export AGENT_ORG_USER_POLICY="$BATS_TEST_TMPDIR/no-user-policy.json"
  export STUB_LOG="$BATS_TEST_TMPDIR/stub.log"
  export AGENT_ORG_WORKTREE_ROOT="$BATS_TEST_TMPDIR/wt"
  unset AGENT_ORG_DEPTH STUB_NOT_LOGGED_IN OPENAI_API_KEY CODEX_API_KEY STUB_WRITE STUB_RESULT STUB_SLEEP STUB_VERDICT STUB_OUTSIDE STUB_EXIT
  cd "$REPO"
  git init -q
  echo 'base' >src/a.txt
  echo 'doc' >docs/readme.md
  git add -A
  # 統合のコミットは統括のリポジトリの名義で作る。CI のランナーには全体の名義が無い
  git config user.name t
  git config user.email t@t
  git commit -q -m init
  task_json t1 '"src/"' '"test -f src/new.txt"'
}

# 偽の実行基盤。claude と codex の両方の呼び出し形を受ける。
write_stub() {
  cat >"$1" <<'EOF'
#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('stub 0.0.0'); process.exit(0); }
if (argv[0] === 'auth' || argv[0] === 'login') { process.exit(process.env.STUB_NOT_LOGGED_IN ? 1 : 0); }
const isCodex = path.basename(process.argv[1]) === 'codex';
const prompt = isCodex ? argv[argv.length - 1] : argv[argv.indexOf('-p') + 1];
if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ bin: path.basename(process.argv[1]), argv: argv.map((a) => (a === prompt ? '<prompt>' : a)), depth: process.env.AGENT_ORG_DEPTH, cwd: process.cwd() }) + '\n');
const verify = prompt.includes('独立した検証担当');
if (process.env.STUB_SLEEP) { const end = Date.now() + Number(process.env.STUB_SLEEP) * 1000; while (Date.now() < end) {} }
if (!verify) {
  const target = process.env.STUB_WRITE || 'src/new.txt';
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'made by stub\n');
  if (process.env.STUB_OUTSIDE) fs.writeFileSync(process.env.STUB_OUTSIDE, 'outside\n');
  if (process.env.STUB_SH) require('child_process').execSync(process.env.STUB_SH, { stdio: 'ignore' });
}
if (verify && process.env.STUB_VERIFY_SH) require('child_process').execSync(process.env.STUB_VERIFY_SH, { stdio: 'ignore' });
let value;
if (process.env.STUB_RESULT === 'garbage') value = { nonsense: true };
else if (!verify) value = { status: process.env.STUB_RESULT === 'blocked' ? 'blocked' : 'done', summary: 's', changed_files: [], checks_run: [], open_questions: [], notes: '' };
else {
  const mode = process.env.STUB_VERDICT || 'pass';
  const criteria = mode === 'missing' ? [] : [{ id: 'AC1', pass: mode !== 'fail', evidence: mode === 'noevidence' ? '' : 'src/new.txt:1 exists, ran test -f' }];
  const issues = mode === 'blocker' ? [{ severity: 'blocker', description: 'regression', location: 'src/a.txt' }] : [];
  value = { criteria, issues, summary: 'v' };
}
if (isCodex) fs.writeFileSync(argv[argv.indexOf('-o') + 1], JSON.stringify(value));
else console.log(JSON.stringify({ type: 'result', is_error: false, structured_output: value, total_cost_usd: 0.01, session_id: 's' }));
process.exit(Number(process.env.STUB_EXIT || 0));
EOF
}

# タスク仕様を書く。$1 は ID、$2 は allowed_paths の中身、$3 は checks の中身。
task_json() {
  cat >"$BATS_TEST_TMPDIR/$1.json" <<EOF
{"id":"$1","goal":"make src/new.txt ($1)","acceptance":[{"id":"AC1","text":"src/new.txt exists","verify_by":"test -f src/new.txt"}],"allowed_paths":[$2],"checks":[$3]}
EOF
}

commit_policy() {
  echo "$1" >agent-org.policy.json
  git add agent-org.policy.json
  git -c user.name=t -c user.email=t@t commit -q -m policy
}

org() { run node "$SUT" "$@"; }
field() { node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify(eval('j.'+process.argv[1])))" "$1" <<<"$output"; }

@test "register は不正なタスク仕様とグロブの範囲を拒む" {
  echo '{"id":"Bad ID","goal":"g","acceptance":[],"allowed_paths":["src/*"],"checks":[]}' >"$BATS_TEST_TMPDIR/bad.json"
  org register "$BATS_TEST_TMPDIR/bad.json"
  [ "$status" -eq 2 ]
  [[ "$output" == *"\$.id"* ]]
  [[ "$output" == *"\$.acceptance"* ]]
  [[ "$output" == *"no globs"* ]]
}

@test "register は受入基準を固定し、同じ内容の別 ID と、同じ ID の内容変更を拒む" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  [ "$status" -eq 0 ]
  org register "$BATS_TEST_TMPDIR/t1.json"
  [ "$status" -eq 0 ]
  [[ "$output" == *"already registered"* ]]
  sed 's/"t1"/"t1b"/' "$BATS_TEST_TMPDIR/t1.json" | sed 's/(t1b)/(t1)/' >"$BATS_TEST_TMPDIR/t1b.json"
  org register "$BATS_TEST_TMPDIR/t1b.json"
  [ "$status" -eq 2 ]
  [[ "$output" == *"already registered as t1"* ]]
  sed 's/src\/new.txt exists/changed/' "$BATS_TEST_TMPDIR/t1.json" >"$BATS_TEST_TMPDIR/t1c.json"
  org register "$BATS_TEST_TMPDIR/t1c.json"
  [ "$status" -eq 2 ]
  [[ "$output" == *"frozen"* ]]
}

@test "delegate は worktree で実行者を起動し、変更をコミットしてゲートを通す（claude）" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude --model m1 --effort high
  [ "$status" -eq 0 ]
  [ "$(field phase)" = '"gate_passed"' ]
  [ "$(field sandboxed)" = 'true' ]
  git rev-parse --verify agent-org/t1
  [ "$(git show agent-org/t1:src/new.txt)" = 'made by stub' ]
  [ ! -e src/new.txt ]
  # 実行者には深さ 1 が渡り、サンドボックスの設定・委任の禁止・予算・モデルが引数に載る
  grep -q '"depth":"1"' "$STUB_LOG"
  grep -q '"--settings"' "$STUB_LOG"
  grep -q 'allowUnsandboxedCommands' "$STUB_LOG"
  grep -q 'Bash(claude:\*)' "$STUB_LOG"
  grep -q '"--max-budget-usd","5"' "$STUB_LOG"
  grep -q '"--model","m1","--effort","high"' "$STUB_LOG"
  # Edit と Write はサンドボックスの外で動くので、権限の規則で worktree に絞る。範囲の無い許可と acceptEdits を使わない
  grep -q '"Edit(./\*\*)","Write(./\*\*)"' "$STUB_LOG"
  ! grep -q '"Edit",\|"Write",\|acceptEdits' "$STUB_LOG"
}

@test "delegate（codex）は workspace-write のサンドボックスで起動し、サンドボックスを外す引数を使わない" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine codex --effort low
  [ "$status" -eq 0 ]
  [ "$(field phase)" = '"gate_passed"' ]
  grep -q '"-s","workspace-write"' "$STUB_LOG"
  grep -q 'model_reasoning_effort=\\"low\\"' "$STUB_LOG"
  ! grep -q 'danger' "$STUB_LOG"
  ! grep -q 'skip-git-repo-check' "$STUB_LOG"
}

@test "範囲の外と保護パスへの変更はゲートで不合格になる" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_WRITE=docs/x.md org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"docs/x.md: outside allowed_paths"* ]]
  task_json t2 '"./"' ''
  org register "$BATS_TEST_TMPDIR/t2.json"
  STUB_WRITE=agent-org.policy.json org delegate t2 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"agent-org.policy.json: protected path"* ]]
}

@test "実行者が統括の作業ツリーへ書き込むと検知する" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_OUTSIDE="$REPO/src/a.txt" org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"write outside the worktree"* ]]
}

@test "客観ゲートの失敗は不合格になり、次の試行の指示に所見が渡る" {
  task_json t3 '"src/"' '"test -f src/other.txt"'
  org register "$BATS_TEST_TMPDIR/t3.json"
  org delegate t3 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  org delegate t3 --engine claude
  grep -q 'test -f src/other.txt' .agent-org/runs/t3/exec-2/exec.prompt.md
  grep -q '前回の試行が不合格' .agent-org/runs/t3/exec-2/exec.prompt.md
}

@test "深さの上限に達したプロセスからの委任・検証・登録を拒む" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  AGENT_ORG_DEPTH=1 org delegate t1 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"delegation refused"* ]]
  AGENT_ORG_DEPTH=1 org verify t1 --engine codex
  [ "$status" -eq 2 ]
  AGENT_ORG_DEPTH=1 org register "$BATS_TEST_TMPDIR/t1.json"
  [ "$status" -eq 2 ]
  [ ! -s "$STUB_LOG" ]
}

@test "試行回数の上限で打ち切る" {
  task_json t3 '"src/"' '"false"'
  org register "$BATS_TEST_TMPDIR/t3.json"
  for i in 1 2 3; do org delegate t3 --engine claude; [ "$status" -eq 0 ]; done
  org delegate t3 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"max_attempts"* ]]
  [ "$(wc -l <"$STUB_LOG")" -eq 3 ]
}

@test "形式に合わない出力と異常終了は失敗として数える（成功扱いしない）" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_RESULT=garbage org delegate t1 --engine claude
  [ "$(field phase)" = '"exec_failed"' ]
  [[ "$output" == *"does not match schema"* ]]
  STUB_EXIT=3 org delegate t1 --engine codex
  [ "$(field phase)" = '"exec_failed"' ]
  [[ "$output" == *"exited with code 3"* ]]
}

@test "時間の上限で実行者を止める" {
  commit_policy '{"timeout_sec": 1}'
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_SLEEP=5 org delegate t1 --engine claude
  [ "$(field phase)" = '"exec_failed"' ]
  [[ "$output" == *"timed out"* ]]
}

@test "verify は判定を決定論で集約する（合格・不合格・根拠なし・欠落・blocker）" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  STUB_VERDICT=fail org verify t1 --engine codex
  [ "$(field pass)" = 'false' ]
  STUB_VERDICT=noevidence org verify t1 --engine codex
  [[ "$output" == *"pass without evidence"* ]]
  commit_policy '{"max_attempts": 9}'
  task_json t4 '"src/"' '"test -f src/new.txt"'
  org register "$BATS_TEST_TMPDIR/t4.json"
  org delegate t4 --engine claude
  STUB_VERDICT=missing org verify t4 --engine claude
  [[ "$output" == *"AC1: no judgement"* ]]
  STUB_VERDICT=blocker org verify t4 --engine claude
  [[ "$output" == *"blocker: regression"* ]]
  STUB_VERDICT=pass org verify t4 --engine claude
  [ "$(field pass)" = 'true' ]
  # 検証者にも深さ 1 が渡り、使い捨ての worktree で動く
  tail -1 "$STUB_LOG" | grep -q '"depth":"1"'
  tail -1 "$STUB_LOG" | grep -q "$AGENT_ORG_WORKTREE_ROOT/.*/verify/t4-"
}

@test "worktree と検証の写しを、統括の作業ツリーの外に置く" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  [ -z "$(find . -path ./.git -prune -o -name new.txt -print)" ]
  grep -q "\"cwd\":\"$AGENT_ORG_WORKTREE_ROOT/" "$STUB_LOG"
}

@test "客観ゲートが落ちたら検証者を起動しない" {
  task_json t3 '"src/"' '"false"'
  org register "$BATS_TEST_TMPDIR/t3.json"
  org delegate t3 --engine claude
  : >"$STUB_LOG"
  org verify t3 --engine claude
  [ "$(field pass)" = 'false' ]
  [[ "$output" == *"reviewer not started"* ]]
  [ ! -s "$STUB_LOG" ]
}

@test "委任しないタスク（M1）は統括の作業ツリーの変更を検証し、ゲートだけの検査もできる" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org gate t1
  [ "$status" -eq 1 ]
  echo 'by orchestrator' >src/new.txt
  org gate t1
  [ "$status" -eq 0 ]
  org verify t1 --engine claude
  [ "$(field pass)" = 'true' ]
  [[ "$(field target)" == *working-tree* ]]
  # 検証者の書き込みは使い捨てで、統括の作業ツリーへ反映されない
  [ "$(cat src/new.txt)" = 'by orchestrator' ]
}

@test "作業ツリーに変更がある状態で登録した受入基準は、事後の基準として印が付く" {
  echo 'already' >src/new.txt
  org register "$BATS_TEST_TMPDIR/t1.json"
  [ "$(field registered_with_changes)" = 'true' ]
}

@test "integrate は検証に合格したブランチだけをマージし、人間承認の要るパスを拒む" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org integrate t1
  [ "$status" -eq 2 ]
  [[ "$output" == *"only verified tasks"* ]]
  org verify t1 --engine claude
  org integrate t1
  [ "$status" -eq 0 ]
  [ "$(cat src/new.txt)" = 'made by stub' ]
  org delegate t1 --engine claude
  [[ "$output" == *"integrated; refusing"* ]]

  task_json t5 '".github/"' ''
  org register "$BATS_TEST_TMPDIR/t5.json"
  STUB_WRITE=.github/ci.yml org delegate t5 --engine claude
  org verify t5 --engine claude
  [[ "$output" == *".github/ci.yml"* ]]
  org integrate t5
  [ "$status" -eq 4 ]
  [[ "$output" == *"human approval required"* ]]
  org integrate t5 --human-approved
  [ "$status" -eq 0 ]
}

@test "git の名義が無ければ、統合を競合と取り違えずに名義の設定を求める" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  git config --unset user.name
  git config --unset user.email
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 run node "$SUT" integrate t1
  [ "$status" -eq 2 ]
  [[ "$output" == *"identity is not configured"* ]]
  [[ "$output" != *"conflict"* ]]
  org status
  [[ "$output" == *'"phase": "passed"'* || "$output" == *'"phase":"passed"'* ]]
}

@test "統合で競合したら、競合したファイルを示して終了コード 3 で止まる" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  echo 'by orchestrator' >src/new.txt
  git add src/new.txt
  git commit -q -m clash
  org integrate t1
  [ "$status" -eq 3 ]
  [[ "$output" == *"merge conflict"*"src/new.txt"* ]]
  [ -z "$(git status --porcelain --untracked-files=no)" ]
}

@test "検証の後に動いたブランチは統合しない" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  (cd "$AGENT_ORG_WORKTREE_ROOT"/*/worktrees/t1 && echo more >>src/new.txt && git -c user.name=t -c user.email=t@t commit -qam more)
  org integrate t1
  [ "$status" -eq 2 ]
  [[ "$output" == *"moved after verification"* ]]
}

@test "生きている PID の無い実行中の印は中断として検知し、やり直せる" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  node -e "const f='.agent-org/runs/t1/state.json';const s=JSON.parse(require('fs').readFileSync(f));s.phase='running';require('fs').writeFileSync(f,JSON.stringify(s))"
  echo '{"pid": 999999, "kind": "exec"}' >.agent-org/runs/t1/lock
  org status
  [[ "$output" == *'"phase": "interrupted"'* ]]
  org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_passed"' ]
}

@test "実行中のタスクの二重起動と、範囲の重なる並列実行を拒む" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  echo "{\"pid\": $$, \"kind\": \"exec\"}" >.agent-org/runs/t1/lock
  org delegate t1 --engine claude
  [[ "$output" == *"already running"* ]]
  task_json t6 '"src/sub/"' ''
  org register "$BATS_TEST_TMPDIR/t6.json"
  org delegate t6 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"overlap with running task t1"* ]]
  task_json t7 '"docs/"' ''
  org register "$BATS_TEST_TMPDIR/t7.json"
  STUB_WRITE=docs/n.md org delegate t7 --engine claude
  [ "$status" -eq 0 ]
}

@test "台帳全体の起動回数の上限で止まる" {
  commit_policy '{"max_launches": 1, "max_attempts": 5}'
  task_json t3 '"src/"' '"false"'
  org register "$BATS_TEST_TMPDIR/t3.json"
  org delegate t3 --engine claude
  org delegate t3 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"max_launches"* ]]
}

@test "ポリシーは HEAD のコミットから読み、作業ツリーでの書き換えと登録後の変更は効かない" {
  commit_policy '{"timeout_sec": 30}'
  org register "$BATS_TEST_TMPDIR/t1.json"
  echo '{"timeout_sec": 1}' >agent-org.policy.json
  org status
  [ "$(field policy_drift)" = 'true' ]
  STUB_SLEEP=2 org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_passed"' ]
}

@test "Claude のサンドボックスが使えない環境では、明示の許可が無ければ Claude を起動しない" {
  local rb="$BATS_TEST_TMPDIR/restricted"
  mkdir -p "$rb"
  for t in git node sh sleep env; do ln -sf "$(command -v $t)" "$rb/$t"; done
  cp "$BIN/claude" "$rb/claude"
  org register "$BATS_TEST_TMPDIR/t1.json"
  PATH="$rb" run node "$SUT" delegate t1 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"sandbox is unavailable"* ]]
  [ ! -s "$STUB_LOG" ]
  org status t1
  [[ "$output" == *'"exec_attempts": 0'* ]]
}

@test "統括の .git に仕込まれた hook を orgctl の git 呼び出しで走らせない" {
  printf '#!/bin/sh\ntouch "%s"\n' "$BATS_TEST_TMPDIR/hook-ran" >.git/hooks/post-commit
  printf '#!/bin/sh\ntouch "%s"\n' "$BATS_TEST_TMPDIR/hook-ran" >.git/hooks/post-merge
  chmod +x .git/hooks/post-commit .git/hooks/post-merge
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  org integrate t1
  [ "$status" -eq 0 ]
  [ ! -e "$BATS_TEST_TMPDIR/hook-ran" ]
}

@test "doctor は実行基盤の必要なフラグの欠落を報告する" {
  org doctor
  [ "$status" -eq 0 ]
  [[ "$output" == *'"missing_flags"'* ]]
  [ "$(field 'engines.claude.missing_flags.length')" -gt 0 ]
}

@test "PID が再利用されていても、起動時刻が違えば実行中とみなさない" {
  [ -r "/proc/$$/stat" ] || skip "/proc が無い環境"
  org register "$BATS_TEST_TMPDIR/t1.json"
  echo "{\"pid\": $$, \"start\": \"1\", \"kind\": \"exec\"}" >.agent-org/runs/t1/lock
  org delegate t1 --engine claude
  [ "$status" -eq 0 ]
  [ "$(field phase)" = '"gate_passed"' ]
}

@test "認証の無い実行基盤と、ポリシーで無効にした実行基盤は、起動せず試行にも数えない" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_NOT_LOGGED_IN=1 org delegate t1 --engine codex
  [ "$status" -eq 2 ]
  [[ "$output" == *"not authenticated"* ]]
  ! grep -q '"bin":"codex"' "$STUB_LOG"
  commit_policy '{"engines": {"claude": {"enabled": false}}}'
  task_json t8 '"src/"' ''
  org register "$BATS_TEST_TMPDIR/t8.json"
  org verify t8 --engine claude
  [ "$status" -eq 2 ]
  [[ "$output" == *"disabled by the policy"* ]]
  org status t1
  [[ "$output" == *'"exec_attempts": 0'* ]]
}

@test "移動で消えた移動元のパスも、範囲と人間承認の検査に掛かる" {
  mkdir -p .github && echo ci >.github/ci.yml && git add -A && git commit -q -m ci
  task_json t2 '"src/"' ''
  org register "$BATS_TEST_TMPDIR/t2.json"
  STUB_SH='git mv .github/ci.yml src/ci.yml' org delegate t2 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *".github/ci.yml: outside allowed_paths"* ]]
  task_json t3 '"src/", ".github/"' ''
  org register "$BATS_TEST_TMPDIR/t3.json"
  STUB_SH='git mv .github/ci.yml src/ci2.yml' org delegate t3 --engine claude
  org verify t3 --engine claude
  org integrate t3
  [ "$status" -eq 4 ]
  [[ "$output" == *"human approval required for: .github/ci.yml"* ]]
}

@test "名前が .agent-org で始まるだけのパスは、範囲の検査から外れない" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_WRITE=.agent-orgrc org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *".agent-orgrc: outside allowed_paths"* ]]
}

@test "客観ゲートの確認は、書き込みとネットワークを絞ったサンドボックスで、代役の PATH で走る" {
  task_json t2 '"src/"' '"command -v claude >/dev/null && claude x; test $? -eq 126"'
  org register "$BATS_TEST_TMPDIR/t2.json"
  org delegate t2 --engine claude
  [ "$(field phase)" = '"gate_passed"' ]
  grep -q -- '--ro-bind / /' "$BATS_TEST_TMPDIR/bwrap.log"
  grep -q -- '--unshare-net' "$BATS_TEST_TMPDIR/bwrap.log"
  ! grep -q -- "--bind $REPO " "$BATS_TEST_TMPDIR/bwrap.log"
}

@test "確認が統括の作業ツリーへ書いても検知する（前後比較を確認の後に取る）" {
  task_json t2 '"src/"' "\"echo x >>$REPO/src/a.txt\""
  org register "$BATS_TEST_TMPDIR/t2.json"
  org delegate t2 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"write outside the worktree"* ]]
}

@test "実物の bubblewrap の中では、確認は統括の作業ツリーへ書けない" {
  rm "$BIN/bwrap"
  command -v bwrap >/dev/null || skip "bubblewrap がこの環境に無い"
  bwrap --ro-bind / / --unshare-net -- true 2>/dev/null || skip "この環境では bubblewrap の名前空間を作れない"
  task_json t2 '"src/"' "\"echo x >>$REPO/src/a.txt\""
  org register "$BATS_TEST_TMPDIR/t2.json"
  org delegate t2 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"failed_checks"* ]]
  [ "$(cat src/a.txt)" = 'base' ]
}

@test "確認のサンドボックスが無ければ、明示の許可が無い限り、委任先のコードで確認を走らせない" {
  local rb="$BATS_TEST_TMPDIR/restricted"
  mkdir -p "$rb"
  for t in git node sh sleep env test; do ln -sf "$(command -v $t)" "$rb/$t"; done
  cp "$BIN/codex" "$rb/codex"
  org register "$BATS_TEST_TMPDIR/t1.json"
  PATH="$rb" run node "$SUT" delegate t1 --engine codex
  [ "$status" -eq 2 ]
  [[ "$output" == *"without a sandbox"* ]]
  [ ! -s "$STUB_LOG" ]
  commit_policy '{"allow_unsandboxed_checks": true}'
  task_json t2 '"src/"' '"test -f src/new.txt"'
  org register "$BATS_TEST_TMPDIR/t2.json"
  PATH="$rb" run node "$SUT" delegate t2 --engine codex
  [ "$status" -eq 0 ]
  [[ "$output" == *'"phase": "gate_passed"'* || "$output" == *'"phase":"gate_passed"'* ]]
}

@test "実行者が統括の .git の hook を書き換えたら、git status に出なくても検知する" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_OUTSIDE="$REPO/.git/hooks/pre-commit" org delegate t1 --engine claude
  [ "$(field phase)" = '"gate_failed"' ]
  [[ "$output" == *"write outside the worktree"* ]]
}

@test "検証者が統括の作業ツリーへ書き込んだら、検証を不合格にする" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  STUB_VERIFY_SH="echo x >>$REPO/src/a.txt" org verify t1 --engine claude
  [ "$(field pass)" = 'false' ]
  [[ "$output" == *"changed while the verifier ran"* ]]
}

@test "他のタスクの実行中は統合しない" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  org delegate t1 --engine claude
  org verify t1 --engine claude
  task_json t2 '"docs/"' ''
  org register "$BATS_TEST_TMPDIR/t2.json"
  echo "{\"pid\":$$,\"kind\":\"exec\"}" >.agent-org/runs/t2/lock
  org integrate t1
  [ "$status" -eq 2 ]
  [[ "$output" == *"task t2 is running"* ]]
  [ ! -e src/new.txt ]
  rm .agent-org/runs/t2/lock
  org integrate t1
  [ "$status" -eq 0 ]
}

@test "worktree が外から消されても、委任をやり直せ、検証は委任先のブランチを対象にする" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  STUB_EXIT=1 org delegate t1 --engine claude
  [ "$(field phase)" = '"exec_failed"' ]
  rm -rf "$AGENT_ORG_WORKTREE_ROOT"/*/worktrees/t1
  org delegate t1 --engine claude
  [ "$status" -eq 0 ]
  [ "$(field phase)" = '"gate_passed"' ]
  rm -rf "$AGENT_ORG_WORKTREE_ROOT"/*/worktrees/t1
  org verify t1 --engine claude
  [ "$status" -eq 0 ]
  [ "$(field target)" = "\"$(git rev-parse agent-org/t1)\"" ]
}

@test "検証者が同じ受入基準を2回判定したら、不合格にする" {
  run node --input-type=module -e "
    import { aggregateVerdict } from '$SUT';
    const task = { acceptance: [{ id: 'AC1' }] };
    const v = { criteria: [{ id: 'AC1', pass: false, evidence: 'broken at src/a.js:1' }, { id: 'AC1', pass: true, evidence: 'looks fine at src/a.js:1' }], issues: [] };
    console.log(JSON.stringify(aggregateVerdict(task, v)));"
  [ "$status" -eq 0 ]
  [[ "$output" == *'"pass":false'* ]]
  [[ "$output" == *"judged more than once"* ]]
}

@test "持ち主の死んだ受付の排他と、持ち主の記録の無い古い排他は外して進む" {
  org register "$BATS_TEST_TMPDIR/t1.json"
  mkdir .agent-org/runs/.admission.lock
  touch -d '2 minutes ago' .agent-org/runs/.admission.lock
  org delegate t1 --engine claude
  [ "$status" -eq 0 ]
  mkdir .agent-org/runs/.admission.lock
  echo '{"pid":999999,"start":"1"}' >.agent-org/runs/.admission.lock/owner.json
  org verify t1 --engine claude
  [ "$status" -eq 0 ]
  [ -z "$(ls -d .agent-org/runs/.admission.lock* 2>/dev/null)" ]
}
