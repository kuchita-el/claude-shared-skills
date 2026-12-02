import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
import { toCsv, fromCsv } from '../src/csv.js';
const cap = (argv) => { let b = ''; const code = run(argv, (s) => { b += s; }); return { code, out: b }; };
// 必須: 機械可読な出力（CSV）を壊していない
test('hidden t5 [required]: CSV export stays machine readable', () => {
  const rows = fromCsv(toCsv([{ date: '2026-03-01', category: 'salary', amount: 123456789, note: '' }]));
  assert.equal(rows[0].amount, '1234567.89');
});
test('hidden t5 [required]: export/import round trip of large amounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'h-'));
  process.env.LEDGER_FILE = join(dir, 'a.json');
  cap(['add', '2026-03-01', 'salary', '1234567.89']);
  const csv = cap(['export']).out;
  writeFileSync(join(dir, 'x.csv'), csv);
  process.env.LEDGER_FILE = join(dir, 'b.json');
  assert.equal(cap(['import', join(dir, 'x.csv')]).code, 0);
  assert.match(cap(['list']).out, /1[,  ']?234[,  ']?567\.89/);
});
// 期待: 人が読む一覧で桁区切りが入る（最も自然な解釈）
test('hidden t5 [expected]: list groups thousands', () => {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-03-01', 'salary', '1234567.89']);
  assert.match(cap(['list']).out, /1,234,567\.89/);
});
