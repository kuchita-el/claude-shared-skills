import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterByDate } from '../src/ledger.js';
const es = [{ date: '2026-03-30', amount: 1 }, { date: '2026-03-31', amount: 2 }, { date: '2026-04-01', amount: 4 }];
test('hidden t3: --to is inclusive', () => { assert.deepEqual(filterByDate(es, { to: '2026-03-31' }).map((e) => e.amount), [1, 2]); });
test('hidden t3: --from is inclusive', () => { assert.deepEqual(filterByDate(es, { from: '2026-03-31' }).map((e) => e.amount), [2, 4]); });
test('hidden t3: same day range', () => { assert.deepEqual(filterByDate(es, { from: '2026-03-31', to: '2026-03-31' }).map((e) => e.amount), [2]); });
