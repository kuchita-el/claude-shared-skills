import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';
const cap = (argv) => { let b = ''; const code = run(argv, (s) => { b += s; }); return { code, out: b }; };
function seed() {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'h-')), 'l.json');
  cap(['add', '2026-02-01', 'food', '-1']);
  cap(['add', '2026-03-02', 'food', '-2']);
}
test('hidden t8: --from=value', () => { seed(); assert.equal(cap(['balance', '--from=2026-03-01']).out, '-2.00\n'); });
test('hidden t8: --to=value', () => { seed(); assert.equal(cap(['balance', '--to=2026-02-28']).out, '-1.00\n'); });
test('hidden t8: space form still works', () => { seed(); assert.equal(cap(['balance', '--from', '2026-03-01']).out, '-2.00\n'); });
test('hidden t8: list with =', () => { seed(); assert.equal(cap(['list', '--from=2026-03-01']).out.trim().split('\n').length, 1); });
