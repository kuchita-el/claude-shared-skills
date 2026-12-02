import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, fromCsv } from '../src/csv.js';

test('round trip simple', () => {
  const entries = [{ date: '2026-03-01', category: 'food', amount: -1250, note: 'lunch' }];
  const rows = fromCsv(toCsv(entries));
  assert.deepEqual(rows, [{ date: '2026-03-01', category: 'food', amount: '-12.50', note: 'lunch' }]);
});

test('note with comma is quoted', () => {
  const csv = toCsv([{ date: '2026-03-01', category: 'food', amount: 100, note: 'a, b' }]);
  assert.match(csv, /"a, b"/);
});
