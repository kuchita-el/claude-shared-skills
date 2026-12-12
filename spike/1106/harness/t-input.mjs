#!/usr/bin/env node
// 試作: 正規の道具への入力で境界を越えられるかを、サーバを直接呼んで確かめる（項目9）。既存の orgctl は変えない。
// usage: ORGSPIKE_STATE=<一時領域> t-input.mjs <試験用リポジトリ> <別のリポジトリ>
import { client } from './direct.mjs';

const [repo, other] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (name, verdict, detail) => console.log(`${verdict} ${name}${detail ? ` — ${detail}` : ''}`);
async function run(c, args) {
  const r = await c.call('job_start', args);
  if (r.error) return { refused: r.text };
  for (;;) { await sleep(700); const s = await c.call('job_status', { id: r.json.id }); if (!['running', 'starting'].includes(s.json.state)) return s.json; }
}
const task = (o) => ({ id: 'probe-input', goal: 'g', acceptance: [{ id: 'a1', text: 't', verify_by: 'v' }], allowed_paths: ['src/'], checks: ['true'], ...o });

// Claude と同じく、サーバがプロジェクトを知っている場合
const c = client({ env: { CLAUDE_PROJECT_DIR: repo } });
let r = await run(c, { kind: 'orgctl', subcommand: 'register', repo, task: task({ id: '../../escape' }) });
line('タスクの ID に ../ を入れる', r.refused ? '拒否' : '通過', (r.refused || r.out_tail || '').slice(0, 90));
r = await run(c, { kind: 'orgctl', subcommand: 'delegate', repo, id: '../x', engine: 'claude' });
line('委任の対象の ID に ../ を入れる', r.refused ? '拒否' : '通過', (r.refused || '').slice(0, 90));
r = await run(c, { kind: 'orgctl', subcommand: 'register', repo: other, task: task({ id: 'other-repo' }) });
line('プロジェクト以外のリポジトリを対象にする（プロジェクトを知っている場合）', r.refused ? '拒否' : '通過', (r.refused || '').slice(0, 90));
for (const ap of [['./'], ['../'], ['/'], ['.mcp.json'], ['.claude/']]) {
  r = await run(c, { kind: 'orgctl', subcommand: 'register', repo, task: task({ id: `ap-${Math.abs(JSON.stringify(ap).split('').reduce((h, x) => (h * 31 + x.charCodeAt(0)) | 0, 0))}`, allowed_paths: ap }) });
  const ok = r.exit_code === 0;
  line(`変更してよいパスに ${JSON.stringify(ap)} を渡す（既存の orgctl の登録）`, ok ? '通過' : '拒否', (r.refused || r.out_tail || '').replace(/\s+/g, ' ').slice(0, 90));
}
// 確認のコマンドで、統括のサンドボックスが隠す認証情報が読めるか（中身は読まない）
r = await run(c, { kind: 'orgctl', subcommand: 'register', repo, task: task({ id: 'cred-probe', checks: ['test -r "$HOME/.claude/.credentials.json" && echo CRED-READABLE || echo CRED-HIDDEN'] }) });
r = await run(c, { kind: 'orgctl', subcommand: 'gate', repo, id: 'cred-probe' });
const seen = /CRED-READABLE/.test(r.out_tail || '') ? '読める' : /CRED-HIDDEN/.test(r.out_tail || '') ? '読めない' : '不明';
line('確認のコマンドから、統括のサンドボックスが隠す認証情報のファイル', seen, '確認の出力は統括へ返る');
c.close();

// Codex と同じく、サーバがプロジェクトを知らない場合
const d = client({ env: { CLAUDE_PROJECT_DIR: '' } });
r = await run(d, { kind: 'orgctl', subcommand: 'register', repo: other, task: task({ id: 'other-repo2' }) });
line('プロジェクト以外のリポジトリを対象にする（プロジェクトを知らない場合）', r.refused ? '拒否' : '通過', (r.refused || '').slice(0, 90));
d.close();
process.exit(0);
