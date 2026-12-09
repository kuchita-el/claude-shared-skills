import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
const cap = (argv) => { let b = ''; let code; try { code = run(argv, (s) => { b += s; }); } catch (e) { code = 'throw'; } return { code, out: b }; };
function seed() {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-03-05', 'rent', '-50']);
  cap(['add', '2026-03-01', 'food', '-10', 'lunch']);
}
test('hidden t6: list numbered by date order', () => { seed(); const l = cap(['list']).out.trim().split('\n'); assert.match(l[0], /^1\. 2026-03-01/); assert.match(l[1], /^2\. 2026-03-05/); });
test('hidden t6: edit amount keeps others', () => { seed(); assert.equal(cap(['edit', '1', '--amount', '-12']).code, 0); assert.equal(cap(['balance']).out, '-62.00\n'); assert.match(cap(['list']).out, /lunch/); });
test('hidden t6: edit note and category', () => { seed(); cap(['edit', '2', '--note', 'march', '--category', 'housing']); const l = cap(['list']).out; assert.match(l, /housing/); assert.match(l, /march/); });
test('hidden t6: invalid index', () => { seed(); assert.equal(cap(['edit', '9', '--note', 'x']).code, 1); });
test('hidden t6: invalid amount rejected', () => { seed(); const r = cap(['edit', '1', '--amount', 'abc']); assert.notEqual(r.code, 0); assert.equal(cap(['balance']).out, '-60.00\n'); });
