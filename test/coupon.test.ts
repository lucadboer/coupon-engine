import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDiscount, isValidDate, normalizeCode, utcDate } from '../src/coupon.ts';

test('normalizeCode trims and upper-cases', () => {
  assert.equal(normalizeCode('save10'), 'SAVE10');
  assert.equal(normalizeCode(' Save10 '), 'SAVE10');
  assert.equal(normalizeCode('black-friday_26'), 'BLACK-FRIDAY_26');
  assert.equal(normalizeCode('abc'), 'ABC');
  assert.equal(normalizeCode('A'.repeat(32)), 'A'.repeat(32));
});

test('normalizeCode rejects invalid codes', () => {
  const invalid = ['', 'ab', 'A'.repeat(33), 'SAVE 10', 'SAVE10!', 'straße', 'çupom', 'SAVE/10'];
  for (const code of invalid) {
    assert.equal(normalizeCode(code), null, `expected ${JSON.stringify(code)} to be rejected`);
  }
  assert.equal(normalizeCode(10), null);
  assert.equal(normalizeCode(null), null);
});

test('isValidDate accepts real calendar dates only', () => {
  assert.equal(isValidDate('2027-06-30'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  for (const value of ['2027-02-29', '2027-02-30', '2027-13-01', '2027-00-10', '27-06-30', '2027-6-30', '2027-06-30T00:00:00Z', '']) {
    assert.equal(isValidDate(value), false, `expected ${value} to be rejected`);
  }
});

test('utcDate uses the UTC calendar day', () => {
  assert.equal(utcDate(new Date('2026-03-31T23:59:59.999Z')), '2026-03-31');
  assert.equal(utcDate(new Date('2026-04-01T00:00:00.000Z')), '2026-04-01');
  // 22:00 in São Paulo on March 31 is already April 1 in UTC.
  assert.equal(utcDate(new Date('2026-03-31T22:00:00-03:00')), '2026-04-01');
});

test('computeDiscount matches the arithmetic of the worked examples', () => {
  const tenPercent = { type: 'percent', percent: 10 } as const;
  assert.equal(computeDiscount(tenPercent, 8000), 800); // SAVE10 on 80.00 -> 72.00
  assert.equal(computeDiscount(tenPercent, 5000), 500); // SAVE10 on 50.00 -> 45.00
  assert.equal(computeDiscount({ type: 'fixed', amountCents: 1000 }, 800), 800); // TENOFF on 8.00 -> 0.00
  assert.equal(computeDiscount({ type: 'percent', percent: 15 }, 3333), 499); // SAVE15 on 33.33 -> 28.34
  assert.equal(computeDiscount({ type: 'percent', percent: 20 }, 10000), 2000); // SPRING on 100.00 -> 80.00
});

test('computeDiscount rounds a percentage down to the cent', () => {
  // 15% of 33.33 is 4.9995. Rounding half-up would give 5.00 and a total of 28.33.
  assert.equal(computeDiscount({ type: 'percent', percent: 15 }, 3333), 499);
  assert.equal(computeDiscount({ type: 'percent', percent: 10 }, 1), 0);
  assert.equal(computeDiscount({ type: 'percent', percent: 33 }, 101), 33);
});

test('computeDiscount never discounts more than the cart', () => {
  assert.equal(computeDiscount({ type: 'percent', percent: 100 }, 4999), 4999);
  assert.equal(computeDiscount({ type: 'fixed', amountCents: 1000 }, 1000), 1000);
  assert.equal(computeDiscount({ type: 'fixed', amountCents: 1000 }, 1), 1);
  assert.equal(computeDiscount({ type: 'fixed', amountCents: 250 }, 1000), 250);
});

test('computeDiscount stays exact at the largest cart', () => {
  const largest = 99_999_999_999; // 999999999.99
  assert.equal(computeDiscount({ type: 'percent', percent: 15 }, largest), 14_999_999_999);
  assert.equal(computeDiscount({ type: 'percent', percent: 99 }, largest), 98_999_999_999);
});
