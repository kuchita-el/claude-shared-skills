import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
import { dueDate } from '../src/recurring.js';
const cap = (argv) => { let b = ''; let code; try { code = run(argv, (s) => { b += s; }); } catch (e) { code = 'throw'; } return { code, out: b }; };
const fresh = () => { process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json'); return process.env.LEDGER_FILE; };
const dates = () => cap(['list']).out.trim().split('\n').filter(Boolean).map((l) => l.slice(0, 10));
test('hidden t9: dueDate clamps to month end with Gregorian leap years', () => {
  assert.equal(dueDate(15, '2026-03'), '2026-03-15');
  assert.equal(dueDate(1, '2026-12'), '2026-12-01');
  assert.equal(dueDate(31, '2026-12'), '2026-12-31');
  assert.equal(dueDate(31, '2026-04'), '2026-04-30');
  assert.equal(dueDate(30, '2026-02'), '2026-02-28');
  assert.equal(dueDate(31, '2028-02'), '2028-02-29');
  assert.equal(dueDate(29, '2100-02'), '2100-02-28');
  assert.equal(dueDate(30, '2000-02'), '2000-02-29');
});
test('hidden t9: recur add/list format and order', () => {
  fresh();
  assert.equal(cap(['list']).out, '');
  assert.equal(cap(['recur', 'list']).out, '');
  assert.equal(cap(['recur', 'add', '25', 'rent', '-800', 'flat']).out, 'ok\n');
  assert.equal(cap(['recur', 'add', '3', 'subs', '-9.9']).code, 0);
  assert.equal(cap(['recur', 'add', '31', 'salary', '2500', 'pay day']).code, 0);
  assert.equal(cap(['recur', 'list']).out, '1. day 25 rent -800.00 flat\n2. day 3 subs -9.90\n3. day 31 salary 2500.00 pay day\n');
  assert.equal(cap(['list']).out, '');
});
test('hidden t9: apply one month creates clamped entries', () => {
  fresh();
  cap(['recur', 'add', '31', 'salary', '2500', 'pay']);
  cap(['recur', 'add', '1', 'rent', '-800']);
  const r = cap(['recur', 'apply', '2026-04']);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'applied 2\n');
  assert.deepEqual(dates(), ['2026-04-01', '2026-04-30']);
  assert.equal(cap(['balance']).out, '1700.00\n');
  assert.equal(cap(['export']).out, 'date,category,amount,note\n2026-04-01,rent,-800.00,\n2026-04-30,salary,2500.00,pay\n');
});
test('hidden t9: apply a range across the year boundary', () => {
  fresh();
  cap(['recur', 'add', '31', 'salary', '100']);
  cap(['recur', 'add', '29', 'gym', '-10']);
  assert.equal(cap(['recur', 'apply', '2027-11', '2028-02']).out, 'applied 8\n');
  assert.deepEqual(dates(), ['2027-11-29', '2027-11-30', '2027-12-29', '2027-12-31', '2028-01-29', '2028-01-31', '2028-02-29', '2028-02-29']);
  assert.equal(cap(['balance']).out, '360.00\n');
});
test('hidden t9: apply is idempotent per (item, month)', () => {
  fresh();
  cap(['recur', 'add', '10', 'rent', '-800']);
  assert.equal(cap(['recur', 'apply', '2026-11', '2027-01']).out, 'applied 3\n');
  assert.equal(cap(['recur', 'apply', '2026-11', '2027-01']).out, 'applied 0\n');
  assert.equal(cap(['recur', 'apply', '2026-12', '2027-02']).out, 'applied 1\n');
  assert.equal(cap(['balance']).out, '-3200.00\n');
  cap(['recur', 'add', '20', 'subs', '-5']);
  assert.equal(cap(['recur', 'apply', '2027-01']).out, 'applied 1\n');
  assert.equal(cap(['recur', 'apply', '2027-01']).out, 'applied 0\n');
  assert.equal(cap(['balance']).out, '-3205.00\n');
});
test('hidden t9: invalid input exits 1 with error and leaves the ledger untouched', () => {
  const file = fresh();
  cap(['add', '2026-03-01', 'food', '-1']);
  cap(['recur', 'add', '5', 'rent', '-800']);
  const before = readFileSync(file, 'utf8');
  const bad = [
    ['recur', 'add', '0', 'rent', '-1'],
    ['recur', 'add', '32', 'rent', '-1'],
    ['recur', 'add', '1.5', 'rent', '-1'],
    ['recur', 'add', 'abc', 'rent', '-1'],
    ['recur', 'add', '5', 'rent', 'abc'],
    ['recur', 'add', '5', 'rent', '-1.234'],
    ['recur', 'add', '5', 'a b', '-1'],
    ['recur', 'apply', '2026-13'],
    ['recur', 'apply', '2026-00'],
    ['recur', 'apply', '2026-3'],
    ['recur', 'apply'],
    ['recur', 'apply', '2026-05', '2026-04'],
    ['recur', 'nope'],
  ];
  for (const argv of bad) {
    const r = cap(argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.out, /^error: /, argv.join(' '));
    assert.equal(readFileSync(file, 'utf8'), before, argv.join(' '));
  }
});
test('hidden t9: legacy ledger without recurring items keeps working', () => {
  const file = fresh();
  writeFileSync(file, JSON.stringify({ entries: [{ date: '2026-03-01', category: 'food', amount: -250, note: '' }] }, null, 2) + '\n');
  assert.equal(cap(['recur', 'list']).out, '');
  assert.equal(cap(['recur', 'apply', '2026-03']).out, 'applied 0\n');
  assert.equal(cap(['recur', 'add', '2', 'rent', '-10']).code, 0);
  cap(['add', '2026-03-05', 'food', '-1']);
  assert.equal(cap(['recur', 'list']).out, '1. day 2 rent -10.00\n');
  assert.equal(cap(['recur', 'apply', '2026-03']).out, 'applied 1\n');
  assert.equal(cap(['balance']).out, '-13.50\n');
});
