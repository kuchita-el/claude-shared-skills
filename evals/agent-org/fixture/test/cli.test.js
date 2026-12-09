import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.js';

function capture(argv) {
  let buf = '';
  const code = run(argv, (s) => { buf += s; });
  return { code, out: buf };
}

test('add then balance', () => {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'l.json');
  assert.equal(capture(['add', '2026-03-01', 'salary', '100']).code, 0);
  assert.equal(capture(['add', '2026-03-02', 'food', '-12.5', 'lunch']).code, 0);
  assert.equal(capture(['balance']).out, '87.50\n');
});

test('unknown command fails', () => {
  process.env.LEDGER_FILE = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'l.json');
  assert.equal(capture(['nope']).code, 1);
});
