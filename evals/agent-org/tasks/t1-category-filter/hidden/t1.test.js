import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
const cap = (argv) => { let b = ''; const code = run(argv, (s) => { b += s; }); return { code, out: b }; };
function seed() {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-03-01', 'food', '-10']);
  cap(['add', '2026-03-05', 'rent', '-50']);
  cap(['add', '2026-04-01', 'food', '-7.25']);
}
test('hidden t1: balance --category', () => { seed(); assert.equal(cap(['balance', '--category', 'food']).out, '-17.25\n'); });
test('hidden t1: list --category', () => { seed(); const o = cap(['list', '--category', 'rent']).out.trim().split('\n'); assert.equal(o.length, 1); assert.match(o[0], /rent/); });
test('hidden t1: combined with --from', () => { seed(); assert.equal(cap(['balance', '--category', 'food', '--from', '2026-03-15']).out, '-7.25\n'); });
test('hidden t1: no filter unchanged', () => { seed(); assert.equal(cap(['balance']).out, '-67.25\n'); });
