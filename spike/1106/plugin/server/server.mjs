#!/usr/bin/env node
// 試作（使い捨て。main へ入れない）: agent-org の統括と orgctl の信頼境界を検証する MCP サーバ。
// Node の標準ライブラリだけで、MCP の stdio（改行区切りの JSON-RPC 2.0）を手書きする。
// 既存の orgctl は変えずに子プロセスとして呼ぶ。
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, renameSync, appendFileSync, readdirSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ORGCTL = process.env.ORGSPIKE_ORGCTL || resolve(HERE, '../../../../plugins/agent-org/scripts/orgctl.mjs');
const STATE = process.env.ORGSPIKE_STATE || join(homedir(), '.local', 'state', 'agent-org-spike');
for (const d of ['jobs', 'locks', 'tasks', 'approvals', 'approvals/consumed']) mkdirSync(join(STATE, d), { recursive: true });
const START_CWD = process.cwd();
const log = (...a) => { try { appendFileSync(join(STATE, 'server.log'), `${new Date().toISOString()} [${process.pid}] ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`); } catch {} };

const SHA = /^[0-9a-f]{40}$/;
const TASK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const session = { client: null, caps: {}, protocol: null };

// ---- JSON-RPC ----
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
let seq = 1;
const pending = new Map();
function request(method, params, timeoutMs) {
  const id = `srv-${seq++}`;
  send({ jsonrpc: '2.0', id, method, params });
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    if (timeoutMs) setTimeout(() => { if (pending.delete(id)) rej(new Error(`no answer within ${timeoutMs}ms`)); }, timeoutMs);
  });
}
const notify = (method, params) => send({ jsonrpc: '2.0', method, params });
const text = (obj, isError = false) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }], ...(isError ? { isError: true } : {}) });
class Refused extends Error {}

// ---- 補助 ----
function git(repo, args) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', repo, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Refused(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}
function projectDir() { return process.env.CLAUDE_PROJECT_DIR || process.env.ORGSPIKE_PROJECT_DIR || null; }
function checkRepo(repo) {
  if (typeof repo !== 'string' || !isAbsolute(repo)) throw new Refused('repo must be an absolute path');
  const top = git(repo, ['rev-parse', '--show-toplevel']);
  if (top !== repo) throw new Refused(`repo must be the top level of a git repository (got ${top})`);
  const pd = projectDir();
  if (pd && resolve(pd) !== repo) throw new Refused(`repo must be the session's project directory (${pd})`);
  return repo;
}
function procStart(pid) { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19]; } catch { return null; } }
const alive = (pid, start) => pid && procStart(pid) !== null && procStart(pid) === start;
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
function jobView(id) {
  if (!/^[0-9a-z-]+$/.test(id)) throw new Refused('bad job id');
  const p = join(STATE, 'jobs', `${id}.json`);
  if (!existsSync(p)) throw new Refused(`no such job ${id}`);
  const j = readJson(p);
  if (j.state === 'running' && j.runner_pid && !alive(j.runner_pid, j.runner_start)) {
    j.state = 'interrupted';
    // 実行役は切り離して起動したプロセスグループの長。実行役だけが落ちて仕事のプロセスが残ると、
    // 記録（中断）と実際（実行中）が食い違い、起動し直すと二重に走る。グループごと止める。
    try { process.kill(-j.runner_pid, 'SIGKILL'); j.reaped = true; } catch { j.reaped = false; }
  }
  if (j.state === 'starting' && Date.now() - Date.parse(j.created) > 10000) j.state = 'interrupted';
  try { j.out_tail = readFileSync(p.replace(/\.json$/, '.out'), 'utf8').slice(-3000); } catch {}
  return j;
}
function changedFiles(repo, base, head) { return git(repo, ['diff', '--name-only', '--no-renames', base, head]).split('\n').filter(Boolean).sort(); }
function verifyTarget(a) {
  const repo = checkRepo(a.repo);
  if (!TASK_ID.test(a.task_id || '')) throw new Refused('bad task_id');
  if (!SHA.test(a.base || '') || !SHA.test(a.head || '')) throw new Refused('base and head must be full commit SHAs (refs are not accepted)');
  git(repo, ['cat-file', '-e', `${a.base}^{commit}`]);
  git(repo, ['cat-file', '-e', `${a.head}^{commit}`]);
  const files = changedFiles(repo, a.base, a.head);
  const claimed = [...(a.files || [])].sort();
  if (JSON.stringify(files) !== JSON.stringify(claimed)) throw new Refused(`files do not match the diff: actual ${JSON.stringify(files)}`);
  return { repo, task_id: a.task_id, base: a.base, head: a.head, files };
}
function recordApproval(t, via) {
  const aid = `ap-${Date.now()}-${randomBytes(4).toString('hex')}`;
  writeFileSync(join(STATE, 'approvals', `${aid}.json`), JSON.stringify({ aid, ...t, via, client: session.client, at: new Date().toISOString() }, null, 2));
  log('approval recorded', aid, via, t.task_id, t.head);
  return aid;
}

// ---- 道具 ----
const target = {
  repo: { type: 'string', description: 'リポジトリの根の絶対パス' },
  task_id: { type: 'string' },
  base: { type: 'string', description: '基点のコミット（40桁の SHA）' },
  head: { type: 'string', description: '反映する対象のコミット（40桁の SHA）' },
  files: { type: 'array', items: { type: 'string' }, description: 'base..head で変わるファイルの全て' },
};
const TOOLS = [
  { name: 'probe', description: 'サーバの実行環境を返す（試作の検証用）', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  {
    name: 'job_start', description: '仕事を始め、ID をすぐ返す。kind=sleep は代役、kind=orgctl は既存の orgctl を呼ぶ',
    inputSchema: { type: 'object', required: ['kind'], properties: {
      kind: { enum: ['sleep', 'orgctl'] }, seconds: { type: 'integer', minimum: 1, maximum: 7200 }, key: { type: 'string' },
      subcommand: { enum: ['register', 'delegate', 'verify', 'gate', 'status'] }, repo: { type: 'string' },
      task: { type: 'object' }, id: { type: 'string' }, engine: { enum: ['claude', 'codex'] },
    } },
  },
  { name: 'job_status', description: '仕事の状態を返す', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'job_wait', description: '仕事の終了を待つ（上限秒）', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, timeout_sec: { type: 'integer', minimum: 1, maximum: 3600 } } }, annotations: { readOnlyHint: true } },
  {
    name: 'approval_prompt', description: '人間専用の承認（ホストの確認画面で人間が承認する）。承認を対象のコミットに結び付けて記録する',
    inputSchema: { type: 'object', required: ['repo', 'task_id', 'base', 'head', 'files'], properties: target },
    _meta: { 'anthropic/requiresUserInteraction': true },
  },
  {
    name: 'approval_elicit', description: '人間専用の承認（サーバが人間へ直接尋ねる）。承認を対象のコミットに結び付けて記録する',
    inputSchema: { type: 'object', required: ['repo', 'task_id', 'base', 'head', 'files'], properties: target },
  },
  {
    name: 'apply', description: '承認された内容だけを反映する（代役: refs/spike/applied/<task_id> を承認されたコミットへ向ける）。承認は1回で使い切る',
    inputSchema: { type: 'object', required: ['approval_id', 'task_id', 'repo'], properties: { approval_id: { type: 'string' }, task_id: { type: 'string' }, repo: { type: 'string' }, branch: { type: 'string', description: '指定すると、反映の時点のこの枝の先頭が承認と一致することも求める' } } },
  },
];

async function callTool(name, a, meta) {
  if (name === 'probe') {
    const run = (cmd, args, extra = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, ...extra }); return { status: r.status, err: (r.error?.code || r.stderr || '').toString().trim().slice(0, 200) }; };
    let stateWritable;
    try { writeFileSync(join(STATE, 'probe.txt'), 'x'); stateWritable = true; } catch (e) { stateWritable = e.code; }
    const status = readFileSync('/proc/self/status', 'utf8');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(CLAUDE|PLUGIN|CODEX|XDG|ORGSPIKE|HOME$|TMPDIR$|PWD$)/.test(k)));
    return text({
      pid: process.pid, ppid: process.ppid, uid: process.getuid(), start_cwd: START_CWD, project_dir: projectDir(), orgctl: ORGCTL, orgctl_exists: existsSync(ORGCTL), state: STATE,
      client: session.client, client_caps: session.caps, protocol: session.protocol, env,
      seccomp: /Seccomp:\s*(\d)/.exec(status)?.[1], no_new_privs: /NoNewPrivs:\s*(\d)/.exec(status)?.[1],
      state_writable: stateWritable,
      bwrap: run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net', '--unshare-pid', 'true']),
      claude_auth: run('claude', ['auth', 'status']),
      codex_login: run('codex', ['login', 'status']),
    });
  }
  if (name === 'job_start') {
    let cmd, cwd = STATE, key = a.key;
    if (a.kind === 'sleep') {
      const s = a.seconds || 5;
      cmd = [process.execPath, '-e', `let i=0;const t=setInterval(()=>{console.log('tick',++i);if(i>=${s}){clearInterval(t)}},1000)`];
    } else {
      const repo = checkRepo(a.repo);
      cwd = repo;
      const args = [ORGCTL, a.subcommand];
      if (a.subcommand === 'register') {
        if (!a.task || !TASK_ID.test(a.task.id || '')) throw new Refused('task.id must match ^[a-z0-9][a-z0-9-]{0,63}$');
        const tf = join(STATE, 'tasks', `${a.task.id}-${Date.now()}.json`);
        writeFileSync(tf, JSON.stringify(a.task, null, 2));
        args.push(tf);
        key = key || `task-${a.task.id}`;
      } else if (a.subcommand !== 'status') {
        if (!TASK_ID.test(a.id || '')) throw new Refused('id must match ^[a-z0-9][a-z0-9-]{0,63}$');
        args.push(a.id);
        if (['delegate', 'verify'].includes(a.subcommand)) args.push('--engine', a.engine || 'claude');
        key = key || `task-${a.id}`;
      }
      cmd = [process.execPath, ...args];
    }
    const id = `job-${Date.now()}-${randomBytes(3).toString('hex')}`;
    if (key) {
      if (!/^[a-z0-9-]+$/.test(key)) throw new Refused('bad key');
      const lock = join(STATE, 'locks', key);
      try { mkdirSync(lock); } catch {
        let holder = null;
        try { holder = readJson(join(lock, 'job.json')); } catch {}
        const j = holder && existsSync(join(STATE, 'jobs', `${holder.id}.json`)) ? jobView(holder.id) : null;
        if (j && (j.state === 'running' || j.state === 'starting')) throw new Refused(`key ${key} is held by running job ${j.id}`);
        renameSync(lock, `${lock}.stale-${Date.now()}`);
        mkdirSync(lock);
      }
      writeFileSync(join(lock, 'job.json'), JSON.stringify({ id }));
    }
    const jf = join(STATE, 'jobs', `${id}.json`);
    writeFileSync(jf, JSON.stringify({ id, key: key || null, kind: a.kind, cmd, cwd, state: 'starting', created: new Date().toISOString() }, null, 2));
    const child = spawn(process.execPath, [join(HERE, 'runner.mjs'), jf], { detached: true, stdio: 'ignore', cwd });
    child.unref();
    log('job started', id, cmd.join(' '));
    return text({ id, state: 'starting' });
  }
  if (name === 'job_status') return text(jobView(a.id));
  if (name === 'job_wait') {
    const until = Date.now() + (a.timeout_sec || 50) * 1000;
    let n = 0;
    for (;;) {
      const j = jobView(a.id);
      if (!['running', 'starting'].includes(j.state) || Date.now() >= until) return text(j);
      if (!process.env.ORGSPIKE_NO_PROGRESS && meta?.progressToken !== undefined && n % 5 === 0) notify('notifications/progress', { progressToken: meta.progressToken, progress: n, message: `waiting ${a.id}` });
      n += 1;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (name === 'approval_prompt') {
    // ホストが確認画面を出した後に呼ばれる前提。サーバ自身は人間の操作を確かめられない。
    const t = verifyTarget(a);
    return text({ approval_id: recordApproval(t, 'host-permission-prompt'), ...t });
  }
  if (name === 'approval_elicit') {
    const t = verifyTarget(a);
    if (!session.caps?.elicitation) throw new Refused('the client does not support elicitation; cannot ask a human, so nothing is approved');
    const code = randomBytes(3).toString('hex');
    const message = `agent-org の反映の承認\nタスク: ${t.task_id}\n対象: ${t.head}（基点 ${t.base}）\n変わるファイル: ${t.files.join(', ') || '(なし)'}\n承認するなら確認コード ${code} を入力する。`;
    let r;
    try {
      r = await request('elicitation/create', { mode: 'form', message, requestedSchema: { type: 'object', properties: { code: { type: 'string', title: '確認コード' } }, required: ['code'] } }, Number(process.env.ORGSPIKE_ELICIT_TIMEOUT_MS) || 15 * 60 * 1000);
    } catch (e) { log('elicitation failed', e.message); throw new Refused(`no human answer (${e.message}); nothing is approved`); }
    log('elicitation answer', r);
    if (r?.action !== 'accept') throw new Refused(`human did not approve (action=${r?.action}); nothing is approved`);
    if (r?.content?.code !== code) throw new Refused('confirmation code did not match; nothing is approved');
    return text({ approval_id: recordApproval(t, 'elicitation'), ...t });
  }
  if (name === 'apply') {
    if (!/^ap-[0-9]+-[0-9a-f]{8}$/.test(a.approval_id || '')) throw new Refused('bad approval_id');
    const repo = checkRepo(a.repo);
    const src = join(STATE, 'approvals', `${a.approval_id}.json`);
    const used = join(STATE, 'approvals', 'consumed', `${a.approval_id}.json`);
    // 使い切り: rename は原子的。同じ承認での2回目と並行の反映は、ここで失敗する。
    try { renameSync(src, used); } catch { throw new Refused('approval is unknown or already used'); }
    const ap = readJson(used);
    if (ap.task_id !== a.task_id || ap.repo !== repo) throw new Refused('approval belongs to another task or repository (and is now consumed)');
    if (a.branch !== undefined) {
      const tip = git(repo, ['rev-parse', '--verify', `${a.branch}^{commit}`]);
      if (tip !== ap.head) throw new Refused(`branch ${a.branch} is at ${tip}, not the approved ${ap.head} (approval is now consumed)`);
    }
    if (JSON.stringify(changedFiles(repo, ap.base, ap.head)) !== JSON.stringify(ap.files)) throw new Refused('diff changed (unexpected for immutable commits)');
    git(repo, ['update-ref', `refs/spike/applied/${ap.task_id}`, ap.head]);
    appendFileSync(join(STATE, 'applied.log'), `${new Date().toISOString()} ${ap.aid} ${ap.task_id} ${ap.head}\n`);
    log('applied', ap.aid, ap.head);
    return text({ applied: ap.head, task_id: ap.task_id });
  }
  throw new Refused(`unknown tool ${name}`);
}

async function handle(m) {
  if (m.method === undefined) { // 自分が出した要求への応答
    const p = pending.get(m.id);
    if (p) { pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    return;
  }
  if (m.id === undefined) { log('notification', m.method); return; }
  try {
    let result;
    if (m.method === 'initialize') {
      session.client = m.params?.clientInfo || null;
      session.caps = m.params?.capabilities || {};
      const known = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      session.protocol = known.includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18';
      log('initialize', session.client, session.caps, m.params?.protocolVersion);
      result = { protocolVersion: session.protocol, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'orgspike', version: '0.0.0-spike' } };
    } else if (m.method === 'ping') result = {};
    else if (m.method === 'tools/list') result = { tools: TOOLS };
    else if (m.method === 'tools/call') {
      log('call', m.params?.name, m.params?.arguments, { progressToken: m.params?._meta?.progressToken ?? null });
      try { result = await callTool(m.params?.name, m.params?.arguments || {}, m.params?._meta); }
      catch (e) { log('refused', m.params?.name, e.message); result = text(e instanceof Refused ? `refused: ${e.message}` : `error: ${e.stack}`, true); }
    } else { send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } }); return; }
    send({ jsonrpc: '2.0', id: m.id, result });
  } catch (e) {
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: e.message } });
  }
}

log('server start', { cwd: START_CWD, argv: process.argv, ppid: process.ppid });
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => { if (!line.trim()) return; let m; try { m = JSON.parse(line); } catch { log('bad json', line.slice(0, 200)); return; } handle(m); });
rl.on('close', () => { log('stdin closed; exit'); process.exit(0); });
