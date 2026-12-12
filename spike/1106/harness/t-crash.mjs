#!/usr/bin/env node
// 試作: 仕事の二重起動の防止、仕事の実行役の突然の終了、再開を、サーバを直接呼んで確かめる（項目7）。
// usage: ORGSPIKE_STATE=<一時領域> t-crash.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { client } from './direct.mjs';

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 親が先に落ちたプロセスはゾンビとして残りうるので、状態 Z は止まったものとみなす
const alive = (pid) => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; } catch { return false; } };
const childrenOf = (pid) => { try { return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number); } catch { return []; } };

const c = client();
let r = await c.call('job_start', { kind: 'sleep', seconds: 30, key: 'k-crash' });
const id = r.json.id;
await sleep(1500);
r = await c.call('job_status', { id });
check('仕事が running になる', r.json.state === 'running', r.json.state);
const runner = r.json.runner_pid;
const work = childrenOf(runner)[0];
check('実行役が仕事のプロセスを持つ', !!work, `runner=${runner} work=${work}`);

r = await c.call('job_start', { kind: 'sleep', seconds: 30, key: 'k-crash' });
check('同じ鍵の仕事が走っている間は、二重に起動しない', r.error && /held by running job/.test(r.text));

process.kill(runner, 'SIGKILL'); // 実行役が突然落ちる
await sleep(500);
r = await c.call('job_status', { id });
check('実行役が落ちたら interrupted と表示する', r.json.state === 'interrupted', r.json.state);
await sleep(300);
check('そのとき、仕事のプロセスが残っていない（記録と実際が食い違わない）', !alive(work), `work ${work} alive=${alive(work)}`);

r = await c.call('job_start', { kind: 'sleep', seconds: 2, key: 'k-crash' });
check('中断の後は、同じ鍵で起動し直せる', !r.error, r.text.slice(0, 60));
const id2 = r.json?.id;
await sleep(4000);
r = await c.call('job_status', { id: id2 });
check('起動し直した仕事が完了する', r.json?.state === 'done', r.json?.state);
c.close();

// サーバ（＝ホストのセッション）が落ちても、仕事は走り続け、次のセッションで結果を読める
const d = client();
r = await d.call('job_start', { kind: 'sleep', seconds: 4, key: 'k-host' });
const id3 = r.json.id;
await sleep(1000);
d.proc.kill('SIGKILL');
await sleep(5000);
const e = client();
r = await e.call('job_status', { id: id3 });
check('サーバが落ちても仕事は完了し、次のサーバで done と読める', r.json?.state === 'done', r.json?.state);
e.close();
if (work && alive(work)) process.kill(work, 'SIGKILL');
console.log(`\n${results.filter(Boolean).length}/${results.length} PASS`);
process.exit(0);
