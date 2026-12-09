import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addEntry, balance, filterByDate, sortByDate } from '../src/ledger.js';

const sample = () => {
  let es = [];
  es = addEntry(es, { date: '2026-03-02', category: 'food', amount: '-10.00' });
  es = addEntry(es, { date: '2026-03-01', category: 'salary', amount: '100.00' });
  es = addEntry(es, { date: '2026-04-01', category: 'rent', amount: '-50.00' });
  return es;
};

test('balance sums cents', () => {
  assert.equal(balance(sample()), 4000);
});

test('filterByDate with from', () => {
  assert.equal(filterByDate(sample(), { from: '2026-03-02' }).length, 2);
});

test('sortByDate', () => {
  assert.deepEqual(sortByDate(sample()).map((e) => e.date), ['2026-03-01', '2026-03-02', '2026-04-01']);
});

test('addEntry validates', () => {
  assert.throws(() => addEntry([], { date: '2026-3-1', category: 'x', amount: '1' }));
  assert.throws(() => addEntry([], { date: '2026-03-01', category: 'a b', amount: '1' }));
});
