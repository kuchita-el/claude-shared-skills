import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
const cap = (argv) => { let b = ''; let code; try { code = run(argv, (s) => { b += s; }); } catch (e) { code = 'throw'; } return { code, out: b }; };
let dir;
const ledger = (name) => { process.env.LEDGER_FILE = join(dir, name); return process.env.LEDGER_FILE; };
const csv = (name, lines) => { const p = join(dir, name); writeFileSync(p, ['date,category,amount,note', ...lines].join('\n') + '\n'); return p; };
function seed(name = 'a.json') {
  dir = mkdtempSync(join(tmpdir(), 'h-'));
  const file = ledger(name);
  cap(['add', '2026-03-05', 'food', '-3.5', 'coffee']);
  cap(['add', '2026-03-01', 'salary', '2000', 'march']);
  cap(['add', '2026-03-05', 'food', '-3.5', 'coffee']);
  cap(['add', '2026-03-03', 'food', '-12', 'lunch, team']);
  return file;
}
test('hidden t10: export then import into the same ledger adds nothing', () => {
  seed();
  const list = cap(['list']).out;
  const p = join(dir, 'x.csv');
  writeFileSync(p, cap(['export']).out);
  const r = cap(['import', p]);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'imported 0, skipped 4\n');
  assert.equal(cap(['list']).out, list);
  assert.equal(cap(['balance']).out, '1981.00\n');
});
test('hidden t10: export then import into an empty ledger reproduces the list', () => {
  seed();
  const list = cap(['list']).out;
  const p = join(dir, 'x.csv');
  writeFileSync(p, cap(['export']).out);
  ledger('b.json');
  assert.equal(cap(['import', p]).out, 'imported 4, skipped 0\n');
  assert.equal(cap(['list']).out, list);
});
test('hidden t10: duplicates are counted as a multiset', () => {
  dir = mkdtempSync(join(tmpdir(), 'h-'));
  ledger('a.json');
  cap(['add', '2026-03-05', 'food', '-3.5', 'coffee']);
  const p = csv('x.csv', ['2026-03-05,food,-3.50,coffee', '2026-03-05,food,-3.50,coffee', '2026-03-06,food,-1.00,tea']);
  assert.equal(cap(['import', p]).out, 'imported 2, skipped 1\n');
  assert.equal(cap(['balance']).out, '-8.00\n');
  ledger('b.json');
  assert.equal(cap(['import', p]).out, 'imported 3, skipped 0\n');
  assert.equal(cap(['import', p]).out, 'imported 0, skipped 3\n');
});
test('hidden t10: amounts compare in cents and every field must match', () => {
  dir = mkdtempSync(join(tmpdir(), 'h-'));
  ledger('a.json');
  cap(['add', '2026-03-05', 'food', '-1.50', 'lunch']);
  const p = csv('x.csv', ['2026-03-05,food,-1.5,lunch', '2026-03-05,food,-1.50,Lunch', '2026-03-05,meal,-1.50,lunch', '2026-03-06,food,-1.50,lunch', '2026-03-05,food,-1.51,lunch']);
  assert.equal(cap(['import', p]).out, 'imported 4, skipped 1\n');
  assert.equal(cap(['balance']).out, '-7.51\n');
});
test('hidden t10: --dry-run reports without changing the ledger', () => {
  const file = seed();
  const before = readFileSync(file, 'utf8');
  const p = csv('x.csv', ['2026-03-01,salary,2000.00,march', '2026-04-01,salary,2000.00,april']);
  const r = cap(['import', '--dry-run', p]);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'would import 1, skip 1\n');
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(cap(['import', p]).out, 'imported 1, skipped 1\n');
});
test('hidden t10: an invalid row aborts the whole import with its line number', () => {
  const file = seed();
  const before = readFileSync(file, 'utf8');
  const p = csv('x.csv', ['2026-04-01,food,-1.00,ok', '2026-04-02,food,-2.00,ok', '2026-04-03,food,-1.234,bad', '2026-4-04,food,-1.00,bad']);
  for (const argv of [['import', p], ['import', '--dry-run', p]]) {
    const r = cap(argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.out, /^error: line 4: /, argv.join(' '));
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  const q = csv('y.csv', ['2026-04-01,food,-1.00,ok', '', '2026-04-02,a b,-1.00,bad']);
  const r = cap(['import', q]);
  assert.equal(r.code, 1);
  assert.match(r.out, /^error: line 4: /);
  assert.equal(readFileSync(file, 'utf8'), before);
});
test('hidden t10: missing file, wrong header, or no argument fail with exit 1', () => {
  const file = seed();
  const before = readFileSync(file, 'utf8');
  const wrong = join(dir, 'w.csv');
  writeFileSync(wrong, 'when,what,how much\n2026-03-01,food,-1\n');
  for (const argv of [['import', join(dir, 'missing.csv')], ['import', wrong], ['import']]) {
    const r = cap(argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.out, /^error: /, argv.join(' '));
  }
  assert.equal(readFileSync(file, 'utf8'), before);
});
test('hidden t10: existing flag syntax still works', () => {
  seed();
  assert.equal(cap(['list', '--from', '2026-03-03']).out.trim().split('\n').length, 3);
  assert.equal(cap(['balance', '--from', '2026-03-02']).out, '-19.00\n');
});
