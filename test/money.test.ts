import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, parseMoney } from '../src/money.ts';

test('parseMoney reads decimal strings as exact cents', () => {
  assert.equal(parseMoney('80.00'), 8000);
  assert.equal(parseMoney('80'), 8000);
  assert.equal(parseMoney('80.5'), 8050);
  assert.equal(parseMoney('33.33'), 3333);
  assert.equal(parseMoney('0.01'), 1);
  assert.equal(parseMoney('0'), 0);
  assert.equal(parseMoney('999999999.99'), 99_999_999_999);
  // Leading zeros are harmless, so they are accepted.
  assert.equal(parseMoney('0080.00'), 8000);
});

test('parseMoney rejects anything that is not a plain amount string', () => {
  const invalid = ['', ' 5', '5 ', '-1', '+1', '1.999', '.5', '5.', '1e3', '1,000', '$5', '1000000000', 'abc'];
  for (const value of invalid) {
    assert.equal(parseMoney(value), null, `expected ${JSON.stringify(value)} to be rejected`);
  }
});

test('parseMoney rejects numbers and other non-strings', () => {
  for (const value of [80, 33.33, null, undefined, {}, []]) {
    assert.equal(parseMoney(value), null);
  }
});

test('formatMoney always prints two decimals', () => {
  assert.equal(formatMoney(0), '0.00');
  assert.equal(formatMoney(5), '0.05');
  assert.equal(formatMoney(2834), '28.34');
  assert.equal(formatMoney(7200), '72.00');
  assert.equal(formatMoney(99_999_999_999), '999999999.99');
});

test('formatMoney refuses negative or fractional cents', () => {
  for (const cents of [-150, -5, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => formatMoney(cents), RangeError, `expected ${cents} to throw`);
  }
});

test('parse then format round-trips', () => {
  assert.equal(formatMoney(parseMoney('33.33')!), '33.33');
  assert.equal(formatMoney(parseMoney('8')!), '8.00');
});
