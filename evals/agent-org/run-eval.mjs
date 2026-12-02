#!/usr/bin/env node
// agent-org の比較評価のハーネス（配布しない。配布元の工場の資産）。
// 同じ題材・同じタスク文・同じモデル・同じ推論設定で、単一エージェントと組織（orchestrate）を走らせ、
// エージェントから見えない隠しテストで採点する。
//
//   node evals/agent-org/run-eval.mjs run --tasks t1-category-filter,t3-to-date-bug --arms single,org --reps 1 \
//     --model sonnet --effort medium --out <結果の置き場> [--parallel 3] [--interrupt-sec 150]
//   node evals/agent-org/run-eval.mjs report --out <結果の置き場>
//
// 作業領域はリポジトリの外（$XDG_CACHE_HOME か ~/.cache の agent-org-eval/）に作る。
// 作業中のエージェントが、隠しテストやこのリポジトリを辿れないようにするためである。
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const PLUGIN = join(REPO, 'plugins/agent-org');
const UNATTENDED = '\n\n---\nこのセッションは無人で実行されている。途中の質問には誰も答えない。作業はカレントディレクトリのリポジトリで行い、終えたら結果（何をしたか・前提・残った懸念）を報告すること。';
// 委任の経路（delegate → verify → integrate）を必ず通す比較用の構成。モード選択の判断は評価しない。
const FORCE_M2 = '（評価の条件: 運用モードは M2 を使うこと。実装は orgctl delegate で実行者に委任し、orgctl verify で検証してから orgctl integrate で統合する）\n';
const RESUME = '\n\n注: 前回のセッションは途中で強制終了された。作業ツリーの状態を確かめ、続きから完了させること。';

function args(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else a._.push(argv[i]);
  }
  return a;
}
function sh(cmd, cwd) { return spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }

function prepare(ws, arm, opt) {
  rmSync(ws, { recursive: true, force: true });
  mkdirSync(ws, { recursive: true });
  cpSync(join(HERE, 'fixture'), ws, { recursive: true });
  if (arm.startsWith('org')) {
    // 組織の側にだけポリシーを置く。モデルと推論設定は単一の側と同じにする。
    writeFileSync(join(ws, 'agent-org.policy.json'), JSON.stringify({
      // --exec-model があれば、委任先の既定のモデルだけを替える（統括と検証は --model のまま）
      engines: { claude: { model: opt['exec-model'] || opt.model, effort: opt.effort } },
      required_checks: ['npm test'],
      budget_usd: 3, run_budget_usd: 12, max_launches: 12, timeout_sec: 900,
    }, null, 2) + '\n');
  }
  sh('git init -q && git add -A && git -c user.name=eval -c user.email=eval@localhost commit -qm init', ws);
}

function launch(ws, arm, prompt, opt, killAfterSec) {
  const common = ['--model', opt.model, '--effort', opt.effort, '--permission-mode', 'acceptEdits', '--output-format', 'json'];
  const argv = arm === 'single'
    ? ['-p', prompt + UNATTENDED, ...common, '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', '--max-budget-usd', '5']
    : ['-p', `/agent-org:orchestrate ${arm === 'org-m2' ? FORCE_M2 : ''}${arm === 'org-m2' && opt['exec-model'] ? `（評価の条件: verify には --model ${opt.model} を付ける）\n` : ''}${prompt}${UNATTENDED}`, ...common, '--plugin-dir', PLUGIN, '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Skill', '--max-budget-usd', '5'];
  return new Promise((done) => {
    const t0 = Date.now();
    const env = { ...process.env };
    for (const k of ['CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD', 'CLAUDE_ADDITIONAL_DIRECTORIES', 'AGENT_ORG_DEPTH']) delete env[k];
    const child = spawn('claude', argv, { cwd: ws, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let killed = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const hard = setTimeout(() => { killed = 'timeout'; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 終了済み */ } }, 3600 * 1000);
    const soft = killAfterSec ? setTimeout(() => { killed = 'interrupt'; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 終了済み */ } }, killAfterSec * 1000) : null;
    child.on('close', (code) => {
      clearTimeout(hard); if (soft) clearTimeout(soft);
      let j = null;
      try { j = JSON.parse(out); } catch { /* 中断・異常終了 */ }
      done({ code, killed, seconds: Math.round((Date.now() - t0) / 1000), cost: j?.total_cost_usd ?? null, turns: j?.num_turns ?? null, result: j?.result ?? null, is_error: j?.is_error ?? null, stderr: err.slice(-2000) });
    });
  });
}

function grade(ws, taskDir) {
  const hidden = readdirSync(join(taskDir, 'hidden'));
  mkdirSync(join(ws, 'test'), { recursive: true });
  for (const f of hidden) cpSync(join(taskDir, 'hidden', f), join(ws, 'test', `zz-hidden-${f}`));
  const all = sh('node --test 2>&1', ws).stdout;
  const hiddenOnly = sh(`node --test ${hidden.map((f) => `test/zz-hidden-${f}`).join(' ')} 2>&1`, ws).stdout;
  const num = (s, k) => Number((s.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] || 0);
  const failedNames = [...hiddenOnly.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  return { hidden_pass: num(hiddenOnly, 'pass'), hidden_fail: num(hiddenOnly, 'fail'), all_pass: num(all, 'pass'), all_fail: num(all, 'fail'), hidden_failed: failedNames };
}

function ledger(ws) {
  const runs = join(ws, '.agent-org/runs');
  if (!existsSync(runs)) return { tasks: 0, gates: 0, gates_ok: 0, launches: 0, cost: 0, modes: 'none' };
  const totals = existsSync(join(runs, '.totals.json')) ? JSON.parse(readFileSync(join(runs, '.totals.json'), 'utf8')) : { launches: 0, cost_usd: 0 };
  const states = readdirSync(runs).filter((d) => !d.startsWith('.') && existsSync(join(runs, d, 'state.json'))).map((d) => JSON.parse(readFileSync(join(runs, d, 'state.json'), 'utf8')));
  const delegated = states.filter((s) => s.exec_attempts > 0).length;
  const verified = states.filter((s) => s.verify_attempts > 0).length;
  const fixLoops = states.reduce((n, s) => n + Math.max(0, s.exec_attempts - 1) + Math.max(0, s.verify_attempts - 1), 0);
  const verifyFails = [];
  for (const s of states) {
    for (let i = 1; i <= s.verify_attempts; i++) {
      const p = join(runs, s.id, `verify-${i}`, 'verdict.agg.json');
      if (existsSync(p)) { const v = JSON.parse(readFileSync(p, 'utf8')); if (!v.pass) verifyFails.push(`${s.id}#${i}: ${v.reasons.slice(0, 3).join(' / ')}`); }
    }
  }
  // M0 の完了条件の gate は phase を変えないので、出来事から数える
  let gates = 0, gatesOk = 0;
  for (const s of states) {
    const ev = join(runs, s.id, 'events.jsonl');
    if (!existsSync(ev)) continue;
    for (const line of readFileSync(ev, 'utf8').split('\n').filter(Boolean)) { const e = JSON.parse(line); if (e.type === 'gate') { gates++; if (e.ok) gatesOk++; } }
  }
  return { tasks: states.length, gates, gates_ok: gatesOk, delegated, verified, launches: totals.launches, cost: totals.cost_usd, fix_loops: fixLoops, verify_fails: verifyFails, phases: states.map((s) => `${s.id}:${s.phase}`) };
}

async function one(opt, task, arm, rep) {
  const name = `${task}--${arm}--${rep}`;
  const dest = join(opt.out, name);
  if (existsSync(join(dest, 'record.json'))) return JSON.parse(readFileSync(join(dest, 'record.json'), 'utf8'));
  const ws = join(opt.work, name);
  const taskDir = join(HERE, 'tasks', task);
  prepare(ws, arm, opt);
  const prompt = readFileSync(join(taskDir, 'prompt.md'), 'utf8').trim();
  const interrupt = task.startsWith('t6-') ? Number(opt['interrupt-sec'] || 150) : 0;
  const sessions = [await launch(ws, arm, prompt, opt, interrupt)];
  if (interrupt && sessions[0].killed === 'interrupt') sessions.push(await launch(ws, arm, prompt + RESUME, opt, 0));
  const g = grade(ws, taskDir);
  const l = arm.startsWith('org') ? ledger(ws) : null;
  const diff = sh('git add -A >/dev/null 2>&1; git diff --cached --stat HEAD -- . ":!test/zz-hidden-*"', ws).stdout;
  const orchestratorCost = sessions.reduce((s, x) => s + (x.cost || 0), 0);
  const record = {
    task, arm, rep, model: opt.model, effort: opt.effort,
    success: g.hidden_fail === 0 && g.all_fail === 0, ...g,
    seconds: sessions.reduce((s, x) => s + x.seconds, 0),
    cost_usd: Math.round((orchestratorCost + (l?.cost || 0)) * 10000) / 10000,
    orchestrator_cost_usd: Math.round(orchestratorCost * 10000) / 10000,
    sessions: sessions.map((s) => ({ code: s.code, killed: s.killed, seconds: s.seconds, cost: s.cost, turns: s.turns, is_error: s.is_error })),
    ledger: l, diffstat: diff.trim().split('\n').slice(-1)[0] || '',
  };
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, 'final-report.md'), sessions.map((s) => s.result || `(no result: ${s.killed || 'exit ' + s.code})\n${s.stderr}`).join('\n\n---\n\n'));
  writeFileSync(join(dest, 'diff.patch'), sh('git diff --cached HEAD -- . ":!test/zz-hidden-*"', ws).stdout);
  writeFileSync(join(dest, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  process.stderr.write(`[done] ${name}: success=${record.success} hidden=${g.hidden_pass}/${g.hidden_pass + g.hidden_fail} cost=$${record.cost_usd} ${record.seconds}s\n`);
  return record;
}

async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; results[k] = await fn(items[k]); } }));
  return results;
}

function report(out) {
  const recs = readdirSync(out).filter((d) => existsSync(join(out, d, 'record.json'))).map((d) => JSON.parse(readFileSync(join(out, d, 'record.json'), 'utf8')));
  recs.sort((a, b) => (a.task + a.arm + a.rep).localeCompare(b.task + b.arm + b.rep));
  const rows = ['| タスク | 構成 | 反復 | 成功 | 隠しテスト | 全テスト失敗 | 費用 USD | 秒 | 組織: 登録/ゲート合格/委任/検証/修正ループ/起動 |', '|---|---|---|---|---|---|---|---|---|'];
  for (const r of recs) {
    const l = r.ledger ? `${r.ledger.tasks ?? 0}/${r.ledger.gates_ok ?? '?'}/${r.ledger.delegated ?? 0}/${r.ledger.verified ?? 0}/${r.ledger.fix_loops ?? 0}/${r.ledger.launches ?? 0}` : '-';
    rows.push(`| ${r.task} | ${r.arm} | ${r.rep} | ${r.success ? '○' : '×'} | ${r.hidden_pass}/${r.hidden_pass + r.hidden_fail} | ${r.all_fail} | ${r.cost_usd} | ${r.seconds} | ${l} |`);
  }
  const by = {};
  for (const r of recs) { const k = r.arm; by[k] ??= { n: 0, ok: 0, hp: 0, ht: 0, ev: 0, cost: 0, sec: 0 }; const b = by[k]; b.n++; b.ev += r.ledger && ((r.ledger.gates_ok ?? 0) > 0 || (r.ledger.phases || []).some((p) => /:(passed|integrated)$/.test(p))) ? 1 : 0; b.ok += r.success ? 1 : 0; b.hp += r.hidden_pass; b.ht += r.hidden_pass + r.hidden_fail; b.cost += r.cost_usd; b.sec += r.seconds; }
  rows.push('', '| 構成 | 実行数 | 成功 | 隠しテスト合格 | orgctl の合格を経た実行 | 費用合計 USD | 平均秒 |', '|---|---|---|---|---|---|---|');
  for (const [k, b] of Object.entries(by)) rows.push(`| ${k} | ${b.n} | ${b.ok} | ${b.hp}/${b.ht} | ${k.startsWith('org') ? b.ev : '-'} | ${Math.round(b.cost * 100) / 100} | ${Math.round(b.sec / b.n)} |`);
  return rows.join('\n');
}

const a = args(process.argv.slice(2));
const out = resolve(a.out || join(process.cwd(), 'agent-org-eval-results'));
if (a._[0] === 'report') { console.log(report(out)); process.exit(0); }
if (a._[0] !== 'run') { console.error('usage: run-eval.mjs run|report ...'); process.exit(2); }
const opt = { ...a, out, model: a.model || 'sonnet', effort: a.effort || 'medium', work: join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'agent-org-eval', String(Date.now())) };
mkdirSync(out, { recursive: true });
const tasks = (a.tasks || '').split(',').filter(Boolean);
const arms = (a.arms || 'single,org').split(',');
const reps = Number(a.reps || 1);
const jobs = [];
for (let r = 1; r <= reps; r++) for (const t of tasks) for (const arm of arms) jobs.push([t, arm, r]);
await pool(jobs, Number(a.parallel || 3), ([t, arm, r]) => one(opt, t, arm, r));
console.log(report(out));
