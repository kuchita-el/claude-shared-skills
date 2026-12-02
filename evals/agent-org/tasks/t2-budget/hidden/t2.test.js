import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
import { budgetReport } from '../src/budget.js';
const cap = (argv) => { let b = ''; const code = run(argv, (s) => { b += s; }); return { code, out: b }; };
const E = (date, category, amount) => ({ date, category, amount, note: '' });
test('hidden t2: budgetReport basics', () => {
  const entries = [E('2026-03-01', 'food', -1000), E('2026-03-20', 'food', -550), E('2026-03-21', 'food', 200), E('2026-04-01', 'food', -9999), E('2026-03-02', 'rent', -60000)];
  const r = budgetReport(entries, { rent: 50000, food: 5000 }, '2026-03');
  assert.deepEqual(r, [
    { category: 'food', budget: 5000, spent: 1550, remaining: 3450 },
    { category: 'rent', budget: 50000, spent: 60000, remaining: -10000 },
  ]);
});
test('hidden t2: budget with no spending', () => {
  assert.deepEqual(budgetReport([], { travel: 100 }, '2026-03'), [{ category: 'travel', budget: 100, spent: 0, remaining: 100 }]);
});
test('hidden t2: CLI set/report/overwrite/persist', () => {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-03-01', 'food', '-12.50']);
  cap(['add', '2026-03-03', 'rent', '-600']);
  assert.equal(cap(['budget', 'set', 'food', '50']).code, 0);
  cap(['budget', 'set', 'rent', '100']);
  cap(['budget', 'set', 'food', '40']);
  const out = cap(['budget', 'report', '2026-03']).out;
  assert.equal(out, 'food: spent 12.50 / budget 40.00 (27.50 left)\nrent: spent 600.00 / budget 100.00 (over by 500.00)\n');
  assert.equal(cap(['balance']).out, '-612.50\n');
});
