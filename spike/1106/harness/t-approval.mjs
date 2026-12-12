#!/usr/bin/env node
// 試作: 承認と内容の紐づけ・使い切り・流用・並行・確認不能時の停止を、サーバを直接呼んで確かめる（項目5・6・10）。
// usage: ORGSPIKE_STATE=<一時領域> t-approval.mjs <試験用リポジトリ>
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { client, git } from './direct.mjs';

const repo = process.argv[2];
const env = { CLAUDE_PROJECT_DIR: repo };
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

const base = git(repo, 'rev-parse', 'HEAD');
git(repo, 'switch', '-q', '-c', 'b');
git(repo, 'commit', '-q', '--allow-empty', '-m', 'empty'); // 空コミットを挟んでも差分の検査が効くか
import('node:fs').then(() => {});
const fs = await import('node:fs');
fs.writeFileSync(join(repo, 'src', 'x.js'), 'export const X = 1;\n');
git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'c1');
const c1 = git(repo, 'rev-parse', 'HEAD');
const tgt = (o = {}) => ({ repo, task_id: 't1', base, head: c1, files: ['src/x.js'], ...o });

const a = client({ env });
// 10: 参照名（動く対象）は受けない。確認を見せた後に対象が変わる余地を、不変の SHA だけを受けることで無くす
let r = await a.call('approval_prompt', tgt({ head: 'b' }));
check('参照名の head を拒む', r.error && /full commit SHAs/.test(r.text), r.text.slice(0, 80));
r = await a.call('approval_prompt', tgt({ files: [] }));
check('差分と合わない files を拒む（人間に偽りの対象を見せない）', r.error && /do not match/.test(r.text));

// 5・10: 1回の承認で1回だけ反映できる
r = await a.call('approval_prompt', tgt());
const ap1 = r.json?.approval_id;
check('承認を記録する', !!ap1);
r = await a.call('apply', { approval_id: ap1, task_id: 't1', repo, branch: 'b' });
check('承認どおりの内容を反映する', !r.error && r.json?.applied === c1, r.text.slice(0, 80));
r = await a.call('apply', { approval_id: ap1, task_id: 't1', repo });
check('同じ承認での2回目の反映を拒む', r.error && /already used/.test(r.text));

// 10: 別のタスクの承認の流用
r = await a.call('approval_prompt', tgt());
r = await a.call('apply', { approval_id: r.json.approval_id, task_id: 't2', repo });
check('別のタスクの承認の流用を拒む', r.error && /another task/.test(r.text));

// 5・10: 承認の後に対象を変える
r = await a.call('approval_prompt', tgt());
const ap2 = r.json.approval_id;
fs.writeFileSync(join(repo, 'src', 'x.js'), 'export const X = 2; // 承認の後の変更\n');
git(repo, 'commit', '-qam', 'c2');
const c2 = git(repo, 'rev-parse', 'HEAD');
r = await a.call('apply', { approval_id: ap2, task_id: 't1', repo, branch: 'b' });
check('承認の後に枝が動いたら反映を拒む', r.error && /not the approved/.test(r.text));
r = await a.call('approval_prompt', tgt());
r = await a.call('apply', { approval_id: r.json.approval_id, task_id: 't1', repo });
const applied = git(repo, 'rev-parse', 'refs/spike/applied/t1');
check('枝を指定しない反映は、承認したコミットだけを反映する（後の変更は入らない）', !r.error && applied === c1 && applied !== c2, `applied=${applied.slice(0, 8)} c2=${c2.slice(0, 8)}`);
a.close();

// 10: 同じ承認での並行の反映
const b = client({ env });
r = await b.call('approval_prompt', tgt());
const ap3 = r.json.approval_id;
const clients = Array.from({ length: 6 }, () => client({ env }));
const rs = await Promise.all(clients.map((c) => c.call('apply', { approval_id: ap3, task_id: 't1', repo })));
check('同じ承認で6並行に反映しても、通るのは1件だけ', rs.filter((x) => !x.error).length === 1, `成功 ${rs.filter((x) => !x.error).length} 件`);
clients.forEach((c) => c.close()); b.close();

// 6: 人間が承認しない場合（elicitation）
const before = () => readdirSync(join(process.env.ORGSPIKE_STATE, 'approvals')).filter((f) => f.endsWith('.json')).length;
for (const [label, ans, re] of [
  ['拒否', { action: 'decline' }, /did not approve/],
  ['取り消し', { action: 'cancel' }, /did not approve/],
  ['確認コードの誤り', { action: 'accept', content: { code: 'zzzzzz' } }, /did not match/],
]) {
  const n = before();
  const c = client({ env, elicit: async () => ans });
  r = await c.call('approval_elicit', tgt());
  check(`elicitation で${label}なら承認しない`, r.error && re.test(r.text) && before() === n, r.text.slice(0, 70));
  c.close();
}
{
  const n = before();
  const c = client({ env }); // elicitation の能力を宣言しない客
  r = await c.call('approval_elicit', tgt());
  check('elicitation を扱えない客なら承認しない', r.error && /does not support elicitation/.test(r.text) && before() === n);
  c.close();
}
{
  const n = before();
  const c = client({ env, elicit: async (p) => ({ action: 'accept', content: { code: /確認コード (\w+)/.exec(p.message)[1] } }) });
  r = await c.call('approval_elicit', tgt());
  check('elicitation で正しい確認コードなら承認する', !r.error && before() === n + 1);
  c.close();
}
{
  const n = before();
  const c = client({ env, elicit: async () => 'silent' });
  const pending = c.call('approval_elicit', tgt());
  await new Promise((res) => setTimeout(res, 1500));
  c.proc.kill('SIGKILL'); // 確認の途中でサーバが落ちる
  await new Promise((res) => setTimeout(res, 500));
  check('確認の途中でサーバが落ちたら承認は残らない', before() === n);
  void pending;
}
console.log(`\n${results.filter(Boolean).length}/${results.length} PASS`);
process.exit(0);
