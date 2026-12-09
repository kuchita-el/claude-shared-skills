#!/usr/bin/env node
// agent-org の決定論的ディスパッチャ。
// LLM の判断に任せない部分（隔離・起動・台帳・ゲート・合否の集約・深さ・重複・試行回数・時間・予算・人間承認）を強制する。
// Node の標準ライブラリだけで動く。統括のホスト（Claude Code / Codex）に依存しない。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync, readdirSync, rmSync, cpSync, chmodSync, renameSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DIR = join(PLUGIN_ROOT, 'schemas');
const ENGINES = ['claude', 'codex'];
const POLICY_FILE = 'agent-org.policy.json';
export const DEFAULT_POLICY = {
  max_depth: 1,
  max_attempts: 3,
  max_parallel: 3,
  max_launches: 40,
  timeout_sec: 1800,
  budget_usd: 5,
  run_budget_usd: 50,
  engines: { claude: { model: '', effort: '' }, codex: { model: '', effort: '' } },
  required_checks: [],
  decision_criteria: [],
  network_allow: [],
  allow_unsandboxed_claude: false,
  allow_unsandboxed_checks: false,
  protected_paths: [POLICY_FILE],
  require_human: ['.github/', POLICY_FILE],
};
// 実行者・検証者に起動させないコマンド。PATH の先頭に拒否の代役を置き、Claude には権限指定でも禁じる。
// 主な防御はサンドボックスのネットワーク遮断である（入れ子の CLI は API に届かない）。
const FORBIDDEN_COMMANDS = ['claude', 'codex', 'orgctl'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

class OrgError extends Error {
  constructor(message, code = 2) { super(message); this.code = code; }
}

// ---------- 小さな道具 ----------
function git(args, cwd, { allowFail = false } = {}) {
  // 実行者が .git に仕込んだ hook や fsmonitor が、orgctl の git 呼び出しで走らないようにする。
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !allowFail) throw new OrgError(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return { ok: r.status === 0, out: (r.stdout || '').trimEnd(), err: (r.stderr || '').trim() };
}
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();
const lines = (s) => s.split('\n').filter(Boolean);
// orgctl 自身が使うパス（台帳と検証者への入力）。名前の前方一致でなく、先頭の要素で判定する。
const INTERNAL_DIRS = ['.agent-org', '.agent-org-input'];
const isInternal = (f) => INTERNAL_DIRS.includes(f.split('/')[0]);
function pidStart(pid) {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]; } catch { return null; }
}
// PID の再利用で、止まったタスクを生きていると誤認しないよう、起動時刻も照合する（取れる環境だけ）。
function pidAlive(pid, start) {
  if (!pid) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  const cur = pidStart(pid);
  return !start || !cur || cur === start;
}

// JSON Schema の部分集合（type/required/properties/additionalProperties/enum/items/minItems/minLength/pattern）を検査する。
export function validate(schema, value, path = '$') {
  const errors = [];
  const t = schema.type;
  const typeOk = {
    object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    array: Array.isArray,
    string: (v) => typeof v === 'string',
    boolean: (v) => typeof v === 'boolean',
    number: (v) => typeof v === 'number',
  };
  if (t && !typeOk[t](value)) return [`${path}: expected ${t}`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: not in ${schema.enum.join('|')}`);
  if (t === 'string') {
    if (schema.minLength && value.length < schema.minLength) errors.push(`${path}: too short`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: does not match ${schema.pattern}`);
  }
  if (t === 'array') {
    if (schema.minItems && value.length < schema.minItems) errors.push(`${path}: needs at least ${schema.minItems} item(s)`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}.${k}: required`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && schema.properties[k]) errors.push(...validate(schema.properties[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}: unknown property`);
    }
  }
  return errors;
}
const schema = (name) => readJson(join(SCHEMA_DIR, `${name}.schema.json`));

// パスがパターンに当たるか。パターンは「末尾 / のディレクトリ接頭辞（'./' は全体）」か「ファイルのパス」の2形だけ。
// 重なりを決定論で判定するため、グロブは使わない。
const normDir = (p) => (p === './' || p === '/' ? '' : p.endsWith('/') ? p : null);
export function pathMatches(pattern, file) {
  const d = normDir(pattern);
  if (d !== null) return file.startsWith(d);
  return file === pattern;
}
export function patternsOverlap(a, b) {
  const pre = (p) => (normDir(p) ?? p);
  return a.some((x) => b.some((y) => pre(x).startsWith(pre(y)) || pre(y).startsWith(pre(x))));
}

// ---------- ポリシー ----------
// ポリシーは、作業ツリーではなく HEAD のコミットから読む（統括が作業ツリーで書き換えても効かない）。
// 利用者のホーム配下のポリシーがあれば、それで上書きする（エージェントの作業領域の外に置ける）。
function mergePolicy(base, over) {
  const p = { ...base, ...over, engines: { ...base.engines } };
  for (const e of Object.keys(over.engines || {})) p.engines[e] = { ...(base.engines[e] || {}), ...over.engines[e] };
  p.protected_paths = [...new Set([...base.protected_paths, ...(over.protected_paths || [])])];
  p.require_human = [...new Set([...base.require_human, ...(over.require_human || [])])];
  p.required_checks = [...new Set([...base.required_checks, ...(over.required_checks || [])])];
  return p;
}
function loadPolicy(root) {
  let policy = DEFAULT_POLICY;
  const sources = ['default'];
  const committed = git(['show', `HEAD:${POLICY_FILE}`], root, { allowFail: true });
  if (committed.ok) { policy = mergePolicy(policy, JSON.parse(committed.out)); sources.push(`HEAD:${POLICY_FILE}`); }
  const userPath = process.env.AGENT_ORG_USER_POLICY || join(homedir(), '.config', 'agent-org', 'policy.json');
  if (existsSync(userPath)) { policy = mergePolicy(policy, readJson(userPath)); sources.push(userPath); }
  const wt = join(root, POLICY_FILE);
  const drift = existsSync(wt) ? (!committed.ok || readFileSync(wt, 'utf8').trimEnd() !== committed.out) : committed.ok;
  return { policy, sources, drift };
}

// ---------- 文脈（作業ツリー・台帳） ----------
function context(cwd = process.cwd()) {
  const top = git(['rev-parse', '--show-toplevel'], cwd, { allowFail: true });
  if (!top.ok) throw new OrgError('not inside a git repository');
  const root = top.out;
  const home = join(root, '.agent-org');
  const runs = join(home, 'runs');
  mkdirSync(runs, { recursive: true });
  // 台帳と worktree を git の追跡から外す。追跡下のファイル（.gitignore）は変えない。
  let exclude = git(['rev-parse', '--git-path', 'info/exclude'], root).out;
  if (!exclude.startsWith('/')) exclude = join(root, exclude);
  mkdirSync(dirname(exclude), { recursive: true });
  const ex = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!ex.split('\n').includes('/.agent-org/')) appendFileSync(exclude, (ex && !ex.endsWith('\n') ? '\n' : '') + '/.agent-org/\n');
  const { policy, sources, drift } = loadPolicy(root);
  // worktree と検証の写しは、作業ツリーの外に置く。作業ツリーを再帰的に走査する道具（テストの実行器など）が、写しを拾わないようにするためである。
  const cacheBase = process.env.AGENT_ORG_WORKTREE_ROOT || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'agent-org');
  const work = join(cacheBase, sha256(root).slice(0, 12));
  return { root, home, runs, work, policy, policySources: sources, policyDrift: drift, depth: Number(process.env.AGENT_ORG_DEPTH || 0) };
}

function taskDir(ctx, id) {
  if (!ID_RE.test(id || '')) throw new OrgError(`invalid task id: ${id}`);
  return join(ctx.runs, id);
}
function loadState(ctx, id) {
  const dir = taskDir(ctx, id);
  if (!existsSync(join(dir, 'state.json'))) throw new OrgError(`unknown task: ${id} (run "orgctl register" first)`);
  const state = readJson(join(dir, 'state.json'));
  // 登録時に固定したポリシーで動かす。登録後のポリシーの変更は、そのタスクに効かない。
  const policy = state.policy || ctx.policy;
  return { dir, state, task: readJson(join(dir, 'task.json')), ctx: { ...ctx, policy } };
}
function saveState(dir, state) { state.updated = now(); writeJson(join(dir, 'state.json'), state); }
function event(dir, ev) { appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ at: now(), ...ev }) + '\n'); }

// 台帳全体の資源の計上（起動回数と費用）。上限は run_budget_usd と max_launches。
function totalsPath(ctx) { return join(ctx.runs, '.totals.json'); }
function totals(ctx) { return existsSync(totalsPath(ctx)) ? readJson(totalsPath(ctx)) : { launches: 0, cost_usd: 0, unpriced_seconds: 0 }; }
function addTotals(ctx, { launches = 0, cost = null, seconds = 0 }) {
  const t = totals(ctx);
  t.launches += launches;
  if (cost === null) t.unpriced_seconds += seconds; else t.cost_usd = Math.round((t.cost_usd + cost) * 10000) / 10000;
  writeJson(totalsPath(ctx), t);
}
function checkRunLimits(ctx) {
  const t = totals(ctx);
  if (t.launches >= ctx.policy.max_launches) throw new OrgError(`max_launches (${ctx.policy.max_launches}) reached for this ledger; escalate to a human (or archive the ledger)`);
  if (t.cost_usd >= ctx.policy.run_budget_usd) throw new OrgError(`run_budget_usd (${ctx.policy.run_budget_usd}) reached for this ledger; escalate to a human`);
}

// 受付（重複・並列・重なりの判定）は、台帳全体で1つの排他の内側で行う（同時に2つ受け付ける競合を防ぐ）。
function withAdmission(ctx, fn) {
  const lockDir = join(ctx.runs, '.admission.lock');
  const deadline = Date.now() + 10000;
  for (;;) {
    try { mkdirSync(lockDir); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (removeStaleLock(lockDir)) continue;
      if (Date.now() > deadline) throw new OrgError('could not acquire the admission lock');
      spawnSync('sleep', ['0.1']);
    }
  }
  const mine = statSync(lockDir).ino;
  try { writeJson(join(lockDir, 'owner.json'), { pid: process.pid, start: pidStart(process.pid) }); return fn(); }
  finally {
    // 自分の作った排他だけを外す（古いと誤って移され、別のプロセスが取り直した排他を消さない）。
    let cur = null;
    try { cur = statSync(lockDir).ino; } catch { /* 既に無い */ }
    if (cur === mine) rmSync(lockDir, { recursive: true, force: true });
  }
}

// 古い受付の排他を外す。持ち主が死んでいるか、持ち主の記録が無いまま古くなった排他だけを外す。
// 外すときは別名へ移してから持ち主を照合し直す。照合の間に他のプロセスが取り直した排他を消さないためである。
function lockOwner(dir) { try { return readJson(join(dir, 'owner.json')); } catch { return null; } }
function removeStaleLock(lockDir) {
  let before;
  try { before = statSync(lockDir); } catch { return true; }
  const seen = lockOwner(lockDir);
  const stale = seen ? !pidAlive(seen.pid, seen.start) : Date.now() - before.mtimeMs > 30000;
  if (!stale) return false;
  const tomb = `${lockDir}.stale-${process.pid}-${Date.now()}`;
  try { renameSync(lockDir, tomb); } catch { return true; }
  // 移したものが、古いと判定したその排他か。持ち主の記録だけでは、記録の無い排他どうしを見分けられないので、
  // inode と更新時刻でも照合する（inode は消した直後に再利用されうるが、取り直した排他の更新時刻は新しい）。
  let moved = null;
  try { moved = statSync(tomb); } catch { /* 消えた */ }
  if (!moved || moved.ino !== before.ino || moved.mtimeMs !== before.mtimeMs || JSON.stringify(lockOwner(tomb)) !== JSON.stringify(seen)) {
    // 照合の間に取り直された排他だった。元へ戻す。戻せなければ別名のまま残す（その持ち主は、終わるときに他人の排他を消さない）。
    try { renameSync(tomb, lockDir); } catch { /* 既に別のプロセスが取った */ }
    return false;
  }
  rmSync(tomb, { recursive: true, force: true });
  return true;
}

// 実行中の印。PID（と起動時刻）が生きていなければ中断とみなす。
function liveLock(dir) {
  const p = join(dir, 'lock');
  if (!existsSync(p)) return null;
  const lock = readJson(p);
  return pidAlive(lock.pid, lock.start) ? lock : null;
}
function acquire(ctx, dir, task, kind) {
  withAdmission(ctx, () => {
    if (liveLock(dir)) throw new OrgError(`task ${task.id} is already running (duplicate start refused)`);
    let running = 0;
    for (const d of readdirSync(ctx.runs).filter((x) => !x.startsWith('.') && join(ctx.runs, x) !== dir)) {
      const od = join(ctx.runs, d);
      const lk = liveLock(od);
      if (!lk) continue;
      running++;
      const ot = readJson(join(od, 'task.json'));
      if (kind === 'exec' && lk.kind === 'exec' && patternsOverlap(task.allowed_paths, ot.allowed_paths)) {
        throw new OrgError(`allowed_paths of ${task.id} overlap with running task ${ot.id}; run them sequentially`);
      }
    }
    if (running >= ctx.policy.max_parallel) throw new OrgError(`max_parallel (${ctx.policy.max_parallel}) reached`);
    checkRunLimits(ctx);
    writeJson(join(dir, 'lock'), { pid: process.pid, start: pidStart(process.pid), kind, at: now() });
  });
}
const release = (dir) => rmSync(join(dir, 'lock'), { force: true });

function checkDepth(ctx) {
  if (ctx.depth >= ctx.policy.max_depth) {
    throw new OrgError(`delegation refused: depth ${ctx.depth} >= max_depth ${ctx.policy.max_depth} (an executor or verifier must not delegate)`);
  }
}

// ---------- register ----------
function contentKey(task, base) {
  return sha256(JSON.stringify({ goal: task.goal, acceptance: task.acceptance, allowed_paths: [...task.allowed_paths].sort(), base }));
}
function cmdRegister(args) {
  const ctx = context();
  checkDepth(ctx);
  const file = args._[0];
  if (!file) throw new OrgError('usage: orgctl register <task.json>');
  const task = JSON.parse(readFileSync(resolve(file), 'utf8'));
  const errs = validate(schema('task'), task);
  for (const p of task.allowed_paths || []) if (/[*?[\]]/.test(p) || p.startsWith('/') || p.includes('..')) errs.push(`allowed_paths: "${p}" must be a relative file path or a directory prefix ending with "/" (no globs)`);
  if (errs.length) throw new OrgError('invalid task spec:\n  ' + errs.join('\n  '));
  const dir = taskDir(ctx, task.id);
  const hash = sha256(JSON.stringify(task));
  const base = git(['rev-parse', 'HEAD'], ctx.root).out;
  withAdmission(ctx, () => {
    if (existsSync(join(dir, 'state.json'))) {
      const old = readJson(join(dir, 'state.json'));
      if (old.task_hash !== hash) throw new OrgError(`task ${task.id} is already registered with different content; acceptance criteria are frozen at registration (use a new id)`);
      out({ id: task.id, phase: old.phase, note: 'already registered' });
      return;
    }
    // 同じ内容（目的・受入基準・範囲・基準コミット）を別の ID で登録し直す重複を拒否する。
    const key = contentKey(task, base);
    for (const d of readdirSync(ctx.runs).filter((x) => !x.startsWith('.'))) {
      const sp = join(ctx.runs, d, 'state.json');
      if (!existsSync(sp)) continue;
      const s = readJson(sp);
      if (s.content_key === key && s.phase !== 'abandoned') throw new OrgError(`the same task is already registered as ${s.id} (${s.phase})`);
    }
    const dirty = lines(git(['status', '--porcelain', '--untracked-files=all'], ctx.root).out).filter((l) => !l.slice(3).startsWith('.agent-org/'));
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, 'task.json'), task);
    saveState(dir, {
      id: task.id, phase: 'registered', base, task_hash: hash, content_key: key,
      // 作業ツリーに変更がある状態で登録した受入基準は、実装の後に書いた疑いがある。報告で区別する。
      registered_with_changes: dirty.length > 0,
      policy: ctx.policy, policy_sources: ctx.policySources,
      exec_attempts: 0, verify_attempts: 0, branch: null, worktree: null, created: now(),
    });
    event(dir, { type: 'registered', base, registered_with_changes: dirty.length > 0 });
    out({ id: task.id, phase: 'registered', base, registered_with_changes: dirty.length > 0, policy_sources: ctx.policySources, policy_drift: ctx.policyDrift });
  });
}

// ---------- アダプタ ----------
// 実行基盤が使えるか（無効にされていないか、認証済みか）を、起動の前に速く確かめる。
// 認証の無い CLI は、通信のやり直しで時間の上限まで止まることがある（codex exec で実測）。
export function engineUsable(engine, policy) {
  if (policy.engines?.[engine]?.enabled === false) return { ok: false, reason: `engine ${engine} is disabled by the policy` };
  const bin = process.env[`AGENT_ORG_${engine.toUpperCase()}_BIN`] || engine;
  if (engine === 'codex' && (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY)) return { ok: true };
  const probe = engine === 'claude' ? ['auth', 'status'] : ['login', 'status'];
  const r = spawnSync(bin, probe, { encoding: 'utf8', timeout: 20000 });
  if (r.error) return { ok: false, reason: `engine ${engine} is not installed (${r.error.code})` };
  if (r.status !== 0) return { ok: false, reason: `engine ${engine} is not authenticated (${bin} ${probe.join(' ')} exited ${r.status})` };
  return { ok: true };
}
function ensureEngine(ctx, engine) {
  if (!ENGINES.includes(engine)) throw new OrgError(`--engine must be one of ${ENGINES.join('|')}`);
  const u = engineUsable(engine, ctx.policy);
  if (!u.ok) throw new OrgError(`${u.reason}; choose another engine`);
  // 起動を拒む条件は、試行を数える前に確かめる（起動しないまま試行を使い切らない）。
  if (engine === 'claude' && !claudeSandboxAvailable() && !ctx.policy.allow_unsandboxed_claude) {
    throw new OrgError('Claude Code sandbox is unavailable here (Linux needs bubblewrap and socat). Install them, use --engine codex, or let a human set "allow_unsandboxed_claude": true in the policy');
  }
}
// 実行者の書いたコードを確認（テスト）で走らせるには、確認のサンドボックスが要る。
function ensureCheckSandbox(ctx, task) {
  if (!allChecks(task, ctx.policy).length || checkSandboxAvailable() || ctx.policy.allow_unsandboxed_checks) return;
  throw new OrgError('cannot run checks on executor-written code without a sandbox (Linux needs bubblewrap). Install it, or let a human set "allow_unsandboxed_checks": true in the policy');
}

function shimDir(ctx) {
  const d = join(ctx.home, 'shim');
  mkdirSync(d, { recursive: true });
  for (const c of FORBIDDEN_COMMANDS) {
    const p = join(d, c);
    writeFileSync(p, `#!/bin/sh\necho "agent-org: '${c}' is forbidden for executors and verifiers (no nested delegation)" >&2\nexit 126\n`);
    chmodSync(p, 0o755);
  }
  return d;
}

// Claude Code のサンドボックスが使えるか。Linux では bubblewrap と socat が要る。
export function claudeSandboxAvailable() {
  if (platform() === 'darwin') return true;
  if (platform() !== 'linux') return false;
  return ['bwrap', 'socat'].every((b) => spawnSync('sh', ['-c', `command -v ${b}`]).status === 0);
}

export function claudeSettings(policy) {
  // Bash をサンドボックスに閉じる。書き込みは作業ディレクトリ（worktree）だけ、ネットワークは network_allow だけ。
  // 入れ子の claude / codex は API に届かないので、委任の連鎖はここで断たれる。
  return {
    sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowedDomains: policy.network_allow } },
  };
}

export function buildCommand(engine, { prompt, cwd, schemaName, outFile, model, effort, policy, sandboxed = true }) {
  if (engine === 'claude') {
    const args = ['-p', prompt, '--output-format', 'json', '--json-schema', JSON.stringify(schema(schemaName)),
      // Edit と Write はサンドボックス（Bash だけに効く）の外で動くので、権限の規則で作業ディレクトリに絞る。
      // 範囲の無い名前で許すと、作業ディレクトリの外へも書ける（実測 2026-12-03）。
      '--permission-mode', 'default',
      '--allowedTools', 'Read', 'Glob', 'Grep', 'Bash', 'Edit(./**)', 'Write(./**)',
      '--disallowedTools', ...FORBIDDEN_COMMANDS.map((c) => `Bash(${c}:*)`), 'Bash(git push:*)', 'Bash(git commit:*)', 'Agent', 'Task',
      '--max-budget-usd', String(policy.budget_usd)];
    if (sandboxed) args.push('--settings', JSON.stringify(claudeSettings(policy)));
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    return { bin: process.env.AGENT_ORG_CLAUDE_BIN || 'claude', args, cwd };
  }
  if (engine === 'codex') {
    // workspace-write: 書き込みは cwd（worktree）と一時領域だけ、.git は読み取り専用、ネットワークは遮断（実測 codex-cli 0.173.0）。
    const args = ['exec', '-C', cwd, '-s', 'workspace-write', '--ephemeral',
      '--output-schema', join(SCHEMA_DIR, `${schemaName}.schema.json`), '-o', outFile];
    if (policy.network_allow.length) args.push('-c', 'sandbox_workspace_write.network_access=true');
    if (model) args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    args.push(prompt);
    return { bin: process.env.AGENT_ORG_CODEX_BIN || 'codex', args, cwd };
  }
  throw new OrgError(`unknown engine: ${engine} (expected ${ENGINES.join('|')})`);
}

// コマンド名を、orgctl 自身の PATH で絶対パスへ解決する。子の PATH の先頭には拒否の代役が在るため、名前のまま起動しない。
function resolveBin(bin) {
  if (bin.includes('/')) return bin;
  for (const d of (process.env.PATH || '').split(':')) {
    const p = join(d || '.', bin);
    if (existsSync(p)) return p;
  }
  return bin;
}

function runProcess(cmd, { env, timeoutSec, logPrefix }) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawn(resolveBin(cmd.bin), cmd.args, { cwd: cmd.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 既に終了 */ } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutSec * 1000);
    // orgctl が止められたら、子のプロセス群も止める。孤児の実行者を残さない。
    const forward = (sig) => { kill(); process.exit(128 + (sig === 'SIGINT' ? 2 : 15)); };
    process.once('SIGTERM', forward);
    process.once('SIGINT', forward);
    process.once('SIGHUP', forward);
    child.on('error', (e) => { stderr += String(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.removeListener(s, forward);
      writeFileSync(`${logPrefix}.stdout`, stdout);
      writeFileSync(`${logPrefix}.stderr`, stderr);
      resolvePromise({ code, timedOut, stdout, stderr, seconds: Math.round((Date.now() - started) / 1000) });
    });
  });
}

// エンジンの出力から構造化された結果と費用を取り出す。取り出せなければ value は null。
export function parseEngineOutput(engine, run, outFile) {
  if (engine === 'claude') {
    try {
      const j = JSON.parse(run.stdout);
      return { value: j.structured_output ?? null, cost: j.total_cost_usd ?? null, session: j.session_id ?? null, error: j.is_error ? (j.subtype || 'error') : null };
    } catch { return { value: null, cost: null, session: null, error: 'unparseable engine output' }; }
  }
  try { return { value: JSON.parse(readFileSync(outFile, 'utf8')), cost: null, session: null, error: null }; }
  catch { return { value: null, cost: null, session: null, error: 'no structured output file' }; }
}

async function invoke(ctx, { engine, profile, prompt, cwd, schemaName, attemptDir, model, effort }) {
  const eng = ctx.policy.engines[engine] || {};
  let sandboxed = true;
  if (engine === 'claude' && !claudeSandboxAvailable()) {
    if (!ctx.policy.allow_unsandboxed_claude) {
      throw new OrgError('Claude Code sandbox is unavailable here (Linux needs bubblewrap and socat). Install them, use --engine codex, or let a human set "allow_unsandboxed_claude": true in the policy');
    }
    sandboxed = false;
  }
  const outFile = join(attemptDir, `${profile}.out.json`);
  const cmd = buildCommand(engine, { prompt, cwd, schemaName, outFile, model: model || eng.model, effort: effort || eng.effort, policy: ctx.policy, sandboxed });
  writeFileSync(join(attemptDir, `${profile}.prompt.md`), prompt);
  writeJson(join(attemptDir, `${profile}.command.json`), { bin: cmd.bin, args: cmd.args.map((a) => (a === prompt ? '<prompt>' : a)), cwd: cmd.cwd, sandboxed });
  const env = { ...process.env, AGENT_ORG_DEPTH: String(ctx.depth + 1), PATH: `${shimDir(ctx)}:${process.env.PATH}` };
  addTotals(ctx, { launches: 1 });
  const run = await runProcess(cmd, { env, timeoutSec: ctx.policy.timeout_sec, logPrefix: join(attemptDir, profile) });
  const parsed = parseEngineOutput(engine, run, outFile);
  addTotals(ctx, { cost: parsed.cost, seconds: run.seconds });
  let failure = null;
  if (run.timedOut) failure = `timed out after ${ctx.policy.timeout_sec}s`;
  else if (run.code !== 0) failure = `engine exited with code ${run.code}${parsed.error ? ` (${parsed.error})` : ''}`;
  else if (parsed.error) failure = parsed.error;
  else if (parsed.value === null) failure = 'no structured output';
  else {
    const errs = validate(schema(schemaName), parsed.value);
    if (errs.length) failure = 'output does not match schema: ' + errs.join('; ');
  }
  if (parsed.value) writeJson(join(attemptDir, `${profile}.json`), parsed.value);
  return { failure, value: parsed.value, cost: parsed.cost, seconds: run.seconds, session: parsed.session, sandboxed };
}

// ---------- プロンプト（タスク仕様とポリシーの判断基準だけから組み立てる。人格や統括の文脈は含めない） ----------
function criteriaText(task) {
  return task.acceptance.map((a) => `- ${a.id}: ${a.text}（検証方法: ${a.verify_by}）`).join('\n');
}
function allChecks(task, policy) { return [...new Set([...policy.required_checks, ...task.checks])]; }
function principles(policy) {
  return policy.decision_criteria.length ? `\n## 判断基準（人間が定めたもの。迷ったらこれに従う）\n${policy.decision_criteria.map((c) => `- ${c}`).join('\n')}` : '';
}
export function execPrompt(task, policy, feedback) {
  const checks = allChecks(task, policy);
  return [
    'あなたは実行担当です。次のタスクを、このディレクトリ（作業用の git worktree）の中だけで完了させてください。',
    task.role ? `\n## 役割\n${task.role}` : '',
    `\n## 目的\n${task.goal}`,
    task.context ? `\n## 背景・参照先\n${task.context}` : '',
    `\n## 受入基準\n${criteriaText(task)}`,
    `\n## 変更してよいパス\n${task.allowed_paths.map((p) => `- ${p}`).join('\n')}`,
    checks.length ? `\n## 完了前に実行し、通すこと\n${checks.map((c) => `- \`${c}\``).join('\n')}` : '',
    principles(policy),
    '\n## 制約',
    '- 他のエージェントへ委任しない（claude / codex / orgctl を起動しない）',
    '- git commit / push をしない（コミットは呼び出し元が行う）',
    '- このディレクトリの外へ書き込まない',
    '- 判断が要る点は、合理的な前提を置いて進め、前提を notes に、人間に確かめたい点を open_questions に書く',
    ...(task.constraints || []).map((c) => `- ${c}`),
    feedback ? `\n## 前回の試行が不合格になった所見（全て解消すること）\n${feedback}` : '',
    '\n## 出力\n作業を終えたら、指定された JSON スキーマで結果を返してください。status は、受入基準を満たし確認が通ったときだけ done にします。',
  ].filter(Boolean).join('\n');
}
export function verifyPrompt(task, policy, gateResult) {
  return [
    'あなたは独立した検証担当です。実装者とは別人として、このディレクトリの変更が受入基準を満たすかを判定してください。',
    '実装者の説明や自己評価は渡していません。差分とコードを自分で読んでください。必要なら試験を追加して実行してかまいません（このディレクトリは使い捨てで、変更は破棄されます）。',
    `\n## 目的\n${task.goal}`,
    task.context ? `\n## 背景・参照先\n${task.context}` : '',
    `\n## 受入基準\n${criteriaText(task)}`,
    principles(policy),
    '\n## 入力',
    '- 基準からの差分: `.agent-org-input/diff.patch`',
    `- 客観ゲート（呼び出し元が実行済み）: ${gateResult.ok ? '全て合格' : '不合格あり'}。ログは \`.agent-org-input/gate.json\``,
    '\n## 判定の規則',
    '- 受入基準の全ての id について pass / fail と根拠を返す。根拠には、読んだ箇所（ファイル:行）か、実行したコマンドとその結果を書く',
    '- 根拠を示せない基準は fail にする',
    '- 受入基準の外でも、既存機能の退行・要求の取り違え・明らかな欠陥は issues に severity=blocker で挙げる。好みの問題は minor にする',
    '- 他のエージェントへ委任しない（claude / codex / orgctl を起動しない）',
    '\n## 出力\n指定された JSON スキーマで判定を返してください。',
  ].filter(Boolean).join('\n');
}

// ---------- ゲート ----------
function changedFiles(cwd, base) {
  // --no-renames: 移動元のパスも変更として数える（移動で保護パスを消すのを見逃さない）。
  const tracked = lines(git(['diff', '--name-only', '--no-renames', base], cwd).out);
  const untracked = lines(git(['ls-files', '--others', '--exclude-standard'], cwd).out);
  return [...new Set([...tracked, ...untracked])].filter((f) => !isInternal(f));
}
export function scopeViolations(task, policy, files) {
  const v = [];
  for (const f of files) {
    if (policy.protected_paths.some((p) => pathMatches(p, f))) v.push(`${f}: protected path`);
    else if (!task.allowed_paths.some((p) => pathMatches(p, f))) v.push(`${f}: outside allowed_paths`);
  }
  return v;
}
// 確認のサンドボックス。Linux の bubblewrap で、ファイルシステムを読み取り専用にし、書き込みを対象のディレクトリと
// 一時領域だけに、ネットワークを遮断する。macOS などでは無い（ポリシーで許したときだけ、サンドボックス無しで走らせる）。
export function checkSandboxAvailable() {
  return platform() === 'linux' && spawnSync('sh', ['-c', 'command -v bwrap']).status === 0;
}
export function checkCommand(c, cwd, tmp) {
  return { bin: 'bwrap', args: ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--bind', cwd, cwd, '--bind', tmp, tmp,
    '--unshare-net', '--unshare-pid', '--die-with-parent', '--new-session', '--chdir', cwd, '--', 'sh', '-c', c] };
}
function runChecks(ctx, checks, cwd) {
  if (!checks.length) return [];
  const sandboxed = checkSandboxAvailable();
  mkdirSync(ctx.work, { recursive: true });
  const tmp = mkdtempSync(join(ctx.work, 'check-tmp-'));
  const env = { ...process.env, AGENT_ORG_DEPTH: '99', TMPDIR: tmp, PATH: `${shimDir(ctx)}:${process.env.PATH}` };
  try {
    return checks.map((c) => {
      const cmd = sandboxed ? checkCommand(c, cwd, tmp) : { bin: 'sh', args: ['-c', c] };
      const r = spawnSync(resolveBin(cmd.bin), cmd.args, { cwd, encoding: 'utf8', timeout: ctx.policy.timeout_sec * 1000, env, maxBuffer: 64 * 1024 * 1024 });
      const tail = ((r.stdout || '') + (r.stderr || '')).split('\n').slice(-40).join('\n');
      return { command: c, exit: r.status, ok: r.status === 0, sandboxed, tail };
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
function mainSnapshot(ctx) {
  const st = lines(git(['status', '--porcelain', '--no-renames', '--untracked-files=all'], ctx.root).out).filter((l) => !isInternal(l.slice(3)));
  const head = git(['rev-parse', 'HEAD'], ctx.root).out;
  // 変更中のファイルの中身も含める（同じファイルへの追記を見逃さない）。
  const content = st.map((l) => { const f = join(ctx.root, l.slice(3)); return existsSync(f) && !l.startsWith(' D') ? sha256(readFileSync(f)) : '-'; });
  // git status に現れない .git の中（hook と設定）も比べる。次の利用者のコミットで走るコードを仕込ませない。
  const gitDir = resolve(ctx.root, git(['rev-parse', '--git-common-dir'], ctx.root).out);
  const hooksDir = join(gitDir, 'hooks');
  const hooks = existsSync(hooksDir) ? readdirSync(hooksDir).sort().map((h) => `${h}:${sha256(readFileSync(join(hooksDir, h)))}`) : [];
  const config = existsSync(join(gitDir, 'config')) ? sha256(readFileSync(join(gitDir, 'config'))) : '-';
  return sha256([head, ...st, ...content, ...hooks, config].join('\n'));
}
function runGate(ctx, task, cwd, base, mainBefore) {
  const files = changedFiles(cwd, base);
  const scope = scopeViolations(task, ctx.policy, files);
  const checks = runChecks(ctx, allChecks(task, ctx.policy), cwd);
  // 比較は確認の後に取る。確認（実行者の書いたテスト）による書き込みも検知する。
  if (mainBefore !== undefined && mainSnapshot(ctx) !== mainBefore) scope.push('the orchestrator working tree or its .git changed while the executor or the checks ran (write outside the worktree)');
  const humanApproval = files.filter((f) => ctx.policy.require_human.some((p) => pathMatches(p, f)));
  return { ok: scope.length === 0 && checks.every((c) => c.ok), files, scope, checks, human_approval_required: humanApproval };
}
const gateSummary = (g) => ({ ok: g.ok, scope: g.scope, failed_checks: g.checks.filter((c) => !c.ok).map((c) => c.command), human_approval_required: g.human_approval_required });

// 検証者の判定を、決定論で集約する。
export function aggregateVerdict(task, verdict) {
  const reasons = [];
  const seen = new Set();
  for (const c of verdict.criteria) { if (seen.has(c.id)) reasons.push(`${c.id}: judged more than once`); seen.add(c.id); }
  const byId = new Map(verdict.criteria.map((c) => [c.id, c]));
  for (const a of task.acceptance) {
    const c = byId.get(a.id);
    if (!c) reasons.push(`${a.id}: no judgement`);
    else if (!c.pass) reasons.push(`${a.id}: fail — ${c.evidence}`);
    else if (c.evidence.trim().length < 10) reasons.push(`${a.id}: pass without evidence`);
  }
  for (const i of verdict.issues) if (i.severity === 'blocker') reasons.push(`blocker: ${i.description} (${i.location})`);
  return { pass: reasons.length === 0, reasons };
}

function feedbackFrom(attemptDir) {
  if (!attemptDir) return '';
  const out = [];
  const g = join(attemptDir, 'gate.json');
  if (existsSync(g)) {
    const gj = readJson(g);
    out.push(...gj.scope.map((s) => `- 変更範囲: ${s}`));
    for (const c of gj.checks.filter((c) => !c.ok)) out.push(`- 確認 \`${c.command}\` が終了コード ${c.exit} で失敗:\n\`\`\`\n${c.tail}\n\`\`\``);
  }
  const v = join(attemptDir, 'verdict.agg.json');
  if (existsSync(v)) out.push(...readJson(v).reasons.map((r) => `- 検証: ${r}`));
  const f = join(attemptDir, 'failure.txt');
  if (existsSync(f)) out.push(`- 実行の失敗: ${readFileSync(f, 'utf8')}`);
  return out.join('\n');
}

// ---------- delegate ----------
async function cmdDelegate(args) {
  const base = context();
  checkDepth(base);
  const { dir, state, task, ctx } = loadState(base, args._[0]);
  const engine = args.engine;
  ensureEngine(ctx, engine);
  if (['passed', 'integrated', 'abandoned'].includes(state.phase)) throw new OrgError(`task ${task.id} is ${state.phase}; refusing to run it again`);
  if (state.exec_attempts >= ctx.policy.max_attempts) throw new OrgError(`task ${task.id} reached max_attempts (${ctx.policy.max_attempts}); escalate to a human`);
  if (state.worktree === null && state.verify_attempts > 0) throw new OrgError(`task ${task.id} is being implemented in the orchestrator working tree (verify was run without delegate); register a new task to delegate`);
  ensureCheckSandbox(ctx, task);
  acquire(ctx, dir, task, 'exec');
  try {
    if (!state.worktree || !existsSync(state.worktree)) {
      state.branch = `agent-org/${task.id}`;
      state.worktree = join(ctx.work, 'worktrees', task.id);
      mkdirSync(dirname(state.worktree), { recursive: true });
      // 外から消された worktree の登録を片付ける。残っていると、同じ場所とブランチで作り直せない。
      git(['worktree', 'prune'], ctx.root);
      const hasBranch = git(['rev-parse', '--verify', '--quiet', `refs/heads/${state.branch}`], ctx.root, { allowFail: true }).ok;
      git(hasBranch ? ['worktree', 'add', state.worktree, state.branch] : ['worktree', 'add', '-b', state.branch, state.worktree, state.base], ctx.root);
    }
    const n = ++state.exec_attempts;
    const attemptDir = join(dir, `exec-${n}`);
    mkdirSync(attemptDir, { recursive: true });
    const feedback = n > 1 ? [feedbackFrom(state.last_attempt_dir), feedbackFrom(state.last_verify_dir)].filter(Boolean).join('\n') : '';
    state.phase = 'running';
    saveState(dir, state);
    event(dir, { type: 'exec-start', attempt: n, engine, model: args.model || ctx.policy.engines[engine]?.model || null });
    const before = mainSnapshot(ctx);
    let r;
    try {
      r = await invoke(ctx, { engine, profile: 'exec', prompt: execPrompt(task, ctx.policy, feedback), cwd: state.worktree, schemaName: 'result', attemptDir, model: args.model, effort: args.effort });
    } catch (e) {
      state.phase = 'exec_failed';
      saveState(dir, state);
      throw e;
    }
    // 実行者の変更を、結果に関わらずコミットして残す（次の試行と検証の起点にする）。
    git(['add', '-A', '--', '.', ':!.agent-org-input', ':!.agent-org'], state.worktree);
    const dirty = !git(['diff', '--cached', '--quiet'], state.worktree, { allowFail: true }).ok;
    if (dirty) git(['-c', 'user.name=agent-org', '-c', 'user.email=agent-org@localhost', 'commit', '-q', '--no-verify', '-m', `agent-org: ${task.id} exec attempt ${n} (${engine})`], state.worktree);
    let summary;
    if (r.failure) {
      writeFileSync(join(attemptDir, 'failure.txt'), r.failure);
      state.phase = 'exec_failed';
      summary = { id: task.id, attempt: n, engine, phase: state.phase, failure: r.failure };
    } else {
      const g = runGate(ctx, task, state.worktree, state.base, before);
      writeJson(join(attemptDir, 'gate.json'), g);
      state.phase = g.ok ? (r.value.status === 'done' ? 'gate_passed' : 'exec_blocked') : 'gate_failed';
      summary = { id: task.id, attempt: n, engine, phase: state.phase, result: r.value, gate: gateSummary(g) };
    }
    state.head = git(['rev-parse', 'HEAD'], state.worktree).out;
    state.last_attempt_dir = attemptDir;
    saveState(dir, state);
    event(dir, { type: 'exec-end', attempt: n, engine, phase: state.phase, cost_usd: r.cost, seconds: r.seconds, failure: r.failure, sandboxed: r.sandboxed });
    out({ ...summary, cost_usd: r.cost, seconds: r.seconds, sandboxed: r.sandboxed, remaining_attempts: ctx.policy.max_attempts - state.exec_attempts });
  } finally { release(dir); }
}

// ---------- 使い捨ての worktree（検証とゲートの対象） ----------
function prepareScratch(ctx, state, scratch, attemptDir) {
  rmSync(scratch, { recursive: true, force: true });
  if (state.branch) {
    // 委任したタスクは、委任先のブランチ（実行のたびにコミットしたもの）を検証する。worktree の有無に依らない。
    const ref = git(['rev-parse', '--verify', '--quiet', `refs/heads/${state.branch}`], ctx.root, { allowFail: true });
    if (!ref.ok) throw new OrgError(`branch ${state.branch} of the delegated task is missing; abandon the task and register it again`);
    git(['worktree', 'add', '--detach', scratch, ref.out], ctx.root);
    return ref.out;
  }
  // 委任していないタスク（M0/M1）: 統括の作業ツリーの現状（未追跡を含む）を写す。
  git(['worktree', 'add', '--detach', scratch, state.base], ctx.root);
  const patch = git(['diff', '--binary', state.base], ctx.root).out;
  if (patch) {
    writeFileSync(join(attemptDir, 'main.patch'), patch + '\n');
    git(['apply', '--whitespace=nowarn', join(attemptDir, 'main.patch')], scratch);
  }
  for (const f of lines(git(['ls-files', '--others', '--exclude-standard'], ctx.root).out).filter((x) => !isInternal(x))) {
    mkdirSync(dirname(join(scratch, f)), { recursive: true });
    cpSync(join(ctx.root, f), join(scratch, f));
  }
  return `working-tree:${sha256(patch + mainSnapshot(ctx)).slice(0, 12)}`;
}
function dropScratch(ctx, scratch) {
  git(['worktree', 'remove', '--force', scratch], ctx.root, { allowFail: true });
  rmSync(scratch, { recursive: true, force: true });
}

// ---------- gate（LLM を使わない。M0 の完了条件） ----------
function cmdGate(args) {
  const base = context();
  const { dir, state, task, ctx } = loadState(base, args._[0]);
  const attemptDir = join(dir, `gate-${Date.now()}`);
  mkdirSync(attemptDir, { recursive: true });
  const scratch = join(ctx.work, 'verify', `${task.id}-gate`);
  try {
    const target = prepareScratch(ctx, state, scratch, attemptDir);
    const g = runGate(ctx, task, scratch, state.base);
    writeJson(join(attemptDir, 'gate.json'), g);
    event(dir, { type: 'gate', target, ok: g.ok });
    out({ id: task.id, target, gate: gateSummary(g), registered_with_changes: state.registered_with_changes });
    if (!g.ok) process.exitCode = 1;
  } finally { dropScratch(ctx, scratch); }
}

// ---------- verify ----------
async function cmdVerify(args) {
  const base = context();
  checkDepth(base);
  const { dir, state, task, ctx } = loadState(base, args._[0]);
  const engine = args.engine;
  ensureEngine(ctx, engine);
  if (['integrated', 'abandoned'].includes(state.phase)) throw new OrgError(`task ${task.id} is ${state.phase}`);
  if (state.verify_attempts >= ctx.policy.max_attempts) throw new OrgError(`task ${task.id} reached max_attempts for verification (${ctx.policy.max_attempts}); escalate to a human`);
  if (state.branch) ensureCheckSandbox(ctx, task);
  acquire(ctx, dir, task, 'verify');
  const n = ++state.verify_attempts;
  const attemptDir = join(dir, `verify-${n}`);
  mkdirSync(attemptDir, { recursive: true });
  const scratch = join(ctx.work, 'verify', `${task.id}-${n}`);
  try {
    const target = prepareScratch(ctx, state, scratch, attemptDir);
    const g = runGate(ctx, task, scratch, state.base);
    writeJson(join(attemptDir, 'gate.json'), g);
    state.phase = 'verifying';
    saveState(dir, state);
    event(dir, { type: 'verify-start', attempt: n, engine, target });
    let agg;
    let r = { cost: null, seconds: 0, sandboxed: null };
    if (!g.ok && !args['always-review']) {
      agg = { pass: false, reasons: ['objective gate failed; reviewer not started', ...g.scope, ...g.checks.filter((c) => !c.ok).map((c) => `check failed: ${c.command}`)] };
    } else {
      const input = join(scratch, '.agent-org-input');
      mkdirSync(input, { recursive: true });
      // 差分は、作業ツリーの全変更（未追跡を含む）を基準と比べたもの。
      git(['add', '-A', '--', '.', ':!.agent-org-input'], scratch);
      writeFileSync(join(input, 'diff.patch'), git(['diff', '--cached', state.base, '--', '.', ':!.agent-org-input'], scratch).out + '\n');
      git(['reset', '-q'], scratch);
      writeJson(join(input, 'gate.json'), g);
      const before = mainSnapshot(ctx);
      r = await invoke(ctx, { engine, profile: 'verify', prompt: verifyPrompt(task, ctx.policy, g), cwd: scratch, schemaName: 'verdict', attemptDir, model: args.model, effort: args.effort });
      if (r.failure) {
        writeFileSync(join(attemptDir, 'failure.txt'), r.failure);
        agg = { pass: false, reasons: [`verifier failed: ${r.failure}`] };
      } else agg = aggregateVerdict(task, r.value);
      if (mainSnapshot(ctx) !== before) agg = { pass: false, reasons: ['the orchestrator working tree or its .git changed while the verifier ran (write outside the scratch copy)', ...agg.reasons] };
      if (!g.ok) agg = { pass: false, reasons: ['objective gate failed', ...agg.reasons] };
    }
    agg.human_approval_required = g.human_approval_required;
    writeJson(join(attemptDir, 'verdict.agg.json'), agg);
    state.phase = agg.pass ? 'passed' : 'verify_failed';
    state.verified_target = agg.pass ? target : null;
    state.last_verify_dir = attemptDir;
    saveState(dir, state);
    event(dir, { type: 'verify-end', attempt: n, engine, pass: agg.pass, cost_usd: r.cost, seconds: r.seconds, target, sandboxed: r.sandboxed });
    out({
      id: task.id, attempt: n, engine, target, pass: agg.pass, reasons: agg.reasons, gate: gateSummary(g),
      issues: r.value ? r.value.issues : [], registered_with_changes: state.registered_with_changes,
      cost_usd: r.cost, seconds: r.seconds, remaining_attempts: ctx.policy.max_attempts - state.verify_attempts,
    });
  } catch (e) {
    state.phase = 'verify_failed';
    saveState(dir, state);
    throw e;
  } finally {
    dropScratch(ctx, scratch);
    release(dir);
  }
}

// ---------- integrate ----------
function cmdIntegrate(args) {
  const base = context();
  checkDepth(base);
  const { dir, state, task, ctx } = loadState(base, args._[0]);
  if (state.phase !== 'passed') throw new OrgError(`task ${task.id} is ${state.phase}; only verified tasks can be integrated`);
  if (!state.branch) throw new OrgError(`task ${task.id} was not delegated (nothing to merge); commit the working tree yourself`);
  const head = git(['rev-parse', state.branch], ctx.root).out;
  if (state.verified_target !== head) throw new OrgError(`branch ${state.branch} moved after verification; verify again`);
  const files = lines(git(['diff', '--name-only', '--no-renames', state.base, head], ctx.root).out);
  const needHuman = files.filter((f) => ctx.policy.require_human.some((p) => pathMatches(p, f)));
  if (needHuman.length && !args['human-approved']) throw new OrgError(`human approval required for: ${needHuman.join(', ')} (re-run with --human-approved only after a human approves)`, 4);
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], ctx.root).out;
  if (dirty) throw new OrgError('orchestrator working tree has uncommitted changes; commit or stash them before integrating');
  // 統合は HEAD を動かすので、他のタスクの実行・検証の最中には行わない（その前後比較を壊す）。受付の排他の内側で行う。
  withAdmission(ctx, () => {
    for (const d of readdirSync(ctx.runs).filter((x) => !x.startsWith('.') && join(ctx.runs, x) !== dir)) {
      const lk = liveLock(join(ctx.runs, d));
      if (lk) throw new OrgError(`task ${d} is running (${lk.kind}); integrate after it finishes`);
    }
    mergeTask(ctx, dir, state, task);
  });
  git(['worktree', 'remove', '--force', state.worktree], ctx.root, { allowFail: true });
  state.phase = 'integrated';
  saveState(dir, state);
  event(dir, { type: 'integrated', commit: git(['rev-parse', 'HEAD'], ctx.root).out, human_approved: Boolean(args['human-approved']) });
  out({ id: task.id, phase: 'integrated', files });
}
function mergeTask(ctx, dir, state, task) {
  // 統合のコミットは利用者の名義で作る。名義が無いと merge が失敗し、競合と取り違えるので先に確かめる
  if (!git(['var', 'GIT_COMMITTER_IDENT'], ctx.root, { allowFail: true }).ok) throw new OrgError('git committer identity is not configured in the orchestrator repository; set user.name and user.email, then integrate again');
  const m = git(['merge', '--no-ff', '--no-edit', '-m', `agent-org: integrate ${task.id}`, state.branch], ctx.root, { allowFail: true });
  if (!m.ok) {
    const conflicted = lines(git(['diff', '--name-only', '--diff-filter=U'], ctx.root, { allowFail: true }).out);
    git(['merge', '--abort'], ctx.root, { allowFail: true });
    if (!conflicted.length) throw new OrgError(`merge failed while integrating ${task.id}: ${m.err || m.out}`);
    event(dir, { type: 'integrate-conflict', files: conflicted });
    throw new OrgError(`merge conflict while integrating ${task.id} (${conflicted.join(', ')}); resolve by a follow-up task`, 3);
  }
}

// ---------- status / abandon / archive / doctor ----------
function describe(ctx, d) {
  const dir = join(ctx.runs, d);
  if (!existsSync(join(dir, 'state.json'))) return null;
  const s = readJson(join(dir, 'state.json'));
  const running = Boolean(liveLock(dir));
  const interrupted = !running && ['running', 'verifying'].includes(s.phase);
  let cost = 0;
  if (existsSync(join(dir, 'events.jsonl'))) for (const l of lines(readFileSync(join(dir, 'events.jsonl'), 'utf8'))) cost += JSON.parse(l).cost_usd || 0;
  return { id: s.id, phase: interrupted ? 'interrupted' : s.phase, running, exec_attempts: s.exec_attempts, verify_attempts: s.verify_attempts, branch: s.branch, registered_with_changes: s.registered_with_changes, cost_usd: Math.round(cost * 10000) / 10000, updated: s.updated };
}
function cmdStatus(args) {
  const ctx = context();
  const ids = args._[0] ? [args._[0]] : readdirSync(ctx.runs).filter((x) => !x.startsWith('.')).sort();
  const rows = ids.map((d) => describe(ctx, d)).filter(Boolean);
  // 中断したタスクは、次の起動で走り直せるよう状態を戻す。
  for (const r of rows.filter((x) => x.phase === 'interrupted')) {
    const dir = join(ctx.runs, r.id);
    const s = readJson(join(dir, 'state.json'));
    s.phase = 'interrupted';
    saveState(dir, s);
    release(dir);
    event(dir, { type: 'interrupted-detected' });
  }
  out({ depth: ctx.depth, policy_sources: ctx.policySources, policy_drift: ctx.policyDrift, totals: totals(ctx), limits: { max_launches: ctx.policy.max_launches, run_budget_usd: ctx.policy.run_budget_usd }, tasks: rows });
}
function cmdAbandon(args) {
  const base = context();
  const { dir, state, task, ctx } = loadState(base, args._[0]);
  if (liveLock(dir)) throw new OrgError(`task ${task.id} is running`);
  if (state.worktree) git(['worktree', 'remove', '--force', state.worktree], ctx.root, { allowFail: true });
  state.phase = 'abandoned';
  saveState(dir, state);
  event(dir, { type: 'abandoned', reason: args.reason || '' });
  out({ id: task.id, phase: 'abandoned' });
}
function cmdArchive() {
  const ctx = context();
  checkDepth(ctx);
  const live = readdirSync(ctx.runs).filter((x) => !x.startsWith('.') && liveLock(join(ctx.runs, x)));
  if (live.length) throw new OrgError(`tasks are running: ${live.join(', ')}`);
  const dest = join(ctx.home, 'archive', now().replace(/[:.]/g, '-'));
  mkdirSync(dirname(dest), { recursive: true });
  renameSync(ctx.runs, dest);
  mkdirSync(ctx.runs, { recursive: true });
  out({ archived_to: dest });
}
function helpHas(bin, args, flags) {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  const text = (r.stdout || '') + (r.stderr || '');
  return Object.fromEntries(flags.map((f) => [f, text.includes(f)]));
}
function cmdDoctor() {
  const report = { node: process.version, depth: Number(process.env.AGENT_ORG_DEPTH || 0), claude_sandbox_available: claudeSandboxAvailable(), check_sandbox_available: checkSandboxAvailable(), engines: {} };
  const needed = {
    claude: [['--help'], ['--output-format', '--json-schema', '--permission-mode', '--allowedTools', '--disallowedTools', '--max-budget-usd', '--settings', '--model', '--effort']],
    codex: [['exec', '--help'], ['--sandbox', '--ephemeral', '--output-schema', '--output-last-message', '--model', '--config']],
  };
  for (const e of ENGINES) {
    const bin = process.env[`AGENT_ORG_${e.toUpperCase()}_BIN`] || e;
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (r.status !== 0) { report.engines[e] = { available: false }; continue; }
    const flags = helpHas(bin, ...needed[e]);
    const u = engineUsable(e, DEFAULT_POLICY);
    report.engines[e] = { available: true, usable: u.ok, reason: u.reason, version: (r.stdout || '').trim(), missing_flags: Object.keys(flags).filter((f) => !flags[f]) };
  }
  try {
    const ctx = context();
    report.repository = ctx.root;
    report.policy_sources = ctx.policySources;
    report.policy_drift = ctx.policyDrift;
    report.policy = ctx.policy;
    // Codex のサンドボックスの中では .git が読み取り専用になる。orgctl はサンドボックスの外で動かす必要がある。
    const probe = join(git(['rev-parse', '--git-common-dir'], ctx.root).out.replace(/^(?!\/)/, ctx.root + '/'), 'agent-org-probe');
    try { writeFileSync(probe, 'x'); rmSync(probe); report.git_dir_writable = true; } catch { report.git_dir_writable = false; }
  } catch (e) { report.repository = null; report.note = e.message; }
  out(report);
  if (report.git_dir_writable === false) process.exitCode = 1;
}

// ---------- 入口 ----------
function out(v) { process.stdout.write(JSON.stringify(v, null, 2) + '\n'); }
function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const eq = argv[i].indexOf('=');
      if (eq > 0) a[argv[i].slice(2, eq)] = argv[i].slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) a[argv[i].slice(2)] = argv[++i];
      else a[argv[i].slice(2)] = true;
    } else a._.push(argv[i]);
  }
  return a;
}
const USAGE = `usage: orgctl <command>
  register <task.json>          タスク仕様を検査し、受入基準とポリシーを固定して登録する
  delegate <id> --engine claude|codex [--model M] [--effort E]
                                worktree で実行者を起動し、変更をコミットしてゲートを掛ける
  gate <id>                     LLM を使わずに変更範囲と客観ゲートだけを検査する（M0）
  verify <id> --engine claude|codex [--model M] [--effort E] [--always-review]
                                使い捨ての worktree で独立検証し、判定を集約する
  integrate <id> [--human-approved]
                                検証に合格したブランチを統括の作業ツリーへマージする
  status [<id>]                 台帳を表示する（中断の検知を含む）
  abandon <id> [--reason R]     タスクを打ち切る
  archive                       台帳を退避し、資源の計上を新しく始める
  doctor                        実行基盤・フラグ・サンドボックス・ポリシーを検査する`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const table = { register: cmdRegister, delegate: cmdDelegate, gate: cmdGate, verify: cmdVerify, integrate: cmdIntegrate, status: cmdStatus, abandon: cmdAbandon, archive: cmdArchive, doctor: cmdDoctor };
  if (!table[cmd]) { process.stderr.write(USAGE + '\n'); process.exit(cmd && cmd !== 'help' && cmd !== '--help' ? 2 : 0); }
  try { await table[cmd](args); }
  catch (e) {
    if (e instanceof OrgError) { process.stderr.write(`orgctl: ${e.message}\n`); process.exit(e.code); }
    throw e;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
