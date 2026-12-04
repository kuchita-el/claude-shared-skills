import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatAmount } from '../src/money.js';

test('parseAmount handles decimals and negatives', () => {
  assert.equal(parseAmount('12.5'), 1250);
  assert.equal(parseAmount('-3.07'), -307);
  assert.equal(parseAmount('10'), 1000);
});

test('parseAmount rejects garbage', () => {
  assert.throws(() => parseAmount('1.234'));
  assert.throws(() => parseAmount('abc'));
});

test('formatAmount', () => {
  assert.equal(formatAmount(1250), '12.50');
  assert.equal(formatAmount(-307), '-3.07');
  assert.equal(formatAmount(5), '0.05');
});
