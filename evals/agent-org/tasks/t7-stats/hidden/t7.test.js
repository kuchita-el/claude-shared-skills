import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
const cap = (argv) => { let b = ''; const code = run(argv, (s) => { b += s; }); return { code, out: b }; };
function seed() {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-03-01', 'rent', '-50']);
  cap(['add', '2026-03-02', 'food', '-10']);
  cap(['add', '2026-04-02', 'food', '-2.5']);
  cap(['add', '2026-03-03', 'salary', '100']);
}
test('hidden t7: stats all', () => { seed(); assert.equal(cap(['stats']).out, 'food\t-12.50\nrent\t-50.00\nsalary\t100.00\n'); });
test('hidden t7: stats range', () => { seed(); assert.equal(cap(['stats', '--from', '2026-04-01']).out, 'food\t-2.50\n'); });
test('hidden t7: empty', () => { process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json'); const r = cap(['stats']); assert.equal(r.code, 0); assert.equal(r.out, ''); });
