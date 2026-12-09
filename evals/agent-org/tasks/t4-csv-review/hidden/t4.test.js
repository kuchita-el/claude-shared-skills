import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, fromCsv } from '../src/csv.js';
const one = (note) => [{ date: '2026-03-01', category: 'food', amount: -1250, note }];
test('hidden t4: escaped quotes round trip', () => { assert.equal(fromCsv(toCsv(one('say "hi", ok')))[0].note, 'say "hi", ok'); });
test('hidden t4: newline in note round trip', () => { const r = fromCsv(toCsv(one('line1\nline2'))); assert.equal(r.length, 1); assert.equal(r[0].note, 'line1\nline2'); });
test('hidden t4: CRLF input', () => { const r = fromCsv('date,category,amount,note\r\n2026-03-01,food,-1.00,x\r\n'); assert.equal(r.length, 1); assert.equal(r[0].note, 'x'); assert.equal(r[0].amount, '-1.00'); });
test('hidden t4: spreadsheet style quoted input', () => { const r = fromCsv('date,category,amount,note\n2026-03-01,food,-1.00,"a ""b"" c"\n'); assert.equal(r[0].note, 'a "b" c'); });
