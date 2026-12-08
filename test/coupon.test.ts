import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDiscount, evaluate, isValidDate, normalizeCode, statusOf, utcDate } from '../src/coupon.ts';
import type { Coupon } from '../src/coupon.ts';

// A valid coupon to override field by field in each test.
function coupon(fields: Partial<Coupon>): Coupon {
  return {
    code: 'TEST',
    discount: { type: 'percent', percent: 10 },
    expiresOn: '2027-06-30',
    usageLimit: null,
    minOrderCents: 0,
    timesUsed: 0,
    createdAt: '2026-12-08T12:00:00.000Z',
    ...fields,
  };
}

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
  // Validation stops percentages above 100, but the maths must not rely on it.
  assert.equal(computeDiscount({ type: 'percent', percent: 150 }, 1000), 1000);
});

test('computeDiscount stays exact at the largest cart', () => {
  const largest = 99_999_999_999; // 999999999.99
  assert.equal(computeDiscount({ type: 'percent', percent: 15 }, largest), 14_999_999_999);
  assert.equal(computeDiscount({ type: 'percent', percent: 99 }, largest), 98_999_999_999);
});

// The table from the brief, one row per case. Applied on 2026-12-08 unless
// the row says otherwise.
const workedExamples = [
  { name: 'SAVE10 on 80.00', discount: { type: 'percent', percent: 10 }, minOrderCents: 5000, expiresOn: '2027-06-30', cartCents: 8000, today: '2026-12-08', totalCents: 7200 },
  { name: 'SAVE10 on 50.00', discount: { type: 'percent', percent: 10 }, minOrderCents: 5000, expiresOn: '2027-06-30', cartCents: 5000, today: '2026-12-08', totalCents: 4500 },
  { name: 'SAVE10 on 49.99', discount: { type: 'percent', percent: 10 }, minOrderCents: 5000, expiresOn: '2027-06-30', cartCents: 4999, today: '2026-12-08', rejected: 'MIN_ORDER_NOT_MET' },
  { name: 'TENOFF on 8.00', discount: { type: 'fixed', amountCents: 1000 }, minOrderCents: 0, expiresOn: '2027-06-30', cartCents: 800, today: '2026-12-08', totalCents: 0 },
  { name: 'SAVE15 on 33.33', discount: { type: 'percent', percent: 15 }, minOrderCents: 0, expiresOn: '2027-06-30', cartCents: 3333, today: '2026-12-08', totalCents: 2834 },
  { name: 'SPRING on 100.00 on its expiry day', discount: { type: 'percent', percent: 20 }, minOrderCents: 0, expiresOn: '2026-03-31', cartCents: 10000, today: '2026-03-31', totalCents: 8000 },
] as const;

for (const example of workedExamples) {
  test(`worked example: ${example.name}`, () => {
    const { discount, minOrderCents, expiresOn } = example;
    const result = evaluate(coupon({ discount, minOrderCents, expiresOn }), example.cartCents, example.today);
    if ('rejected' in example) {
      assert.deepEqual(result, { ok: false, reason: example.rejected });
    } else {
      assert.ok(result.ok, `expected ${example.name} to apply`);
      assert.equal(result.totalCents, example.totalCents);
    }
  });
}

test('evaluate rejects a coupon the day after it expires', () => {
  const spring = coupon({ discount: { type: 'percent', percent: 20 }, expiresOn: '2026-03-31' });
  assert.deepEqual(evaluate(spring, 10000, '2026-04-01'), { ok: false, reason: 'COUPON_EXPIRED' });
});

test('evaluate treats the minimum order as inclusive', () => {
  const save10 = coupon({ minOrderCents: 5000 });
  assert.equal(evaluate(save10, 5000, '2026-12-08').ok, true);
  assert.deepEqual(evaluate(save10, 4999, '2026-12-08'), { ok: false, reason: 'MIN_ORDER_NOT_MET' });
});

test('evaluate enforces the usage limit, and null means unlimited', () => {
  assert.deepEqual(evaluate(coupon({ usageLimit: 3, timesUsed: 3 }), 1000, '2026-12-08'), { ok: false, reason: 'USAGE_LIMIT_REACHED' });
  assert.equal(evaluate(coupon({ usageLimit: 3, timesUsed: 2 }), 1000, '2026-12-08').ok, true);
  assert.equal(evaluate(coupon({ usageLimit: null, timesUsed: 1_000_000 }), 1000, '2026-12-08').ok, true);
});

test('evaluate checks expiry, then usage limit, then minimum order', () => {
  const everythingWrong = coupon({ expiresOn: '2026-01-01', usageLimit: 1, timesUsed: 1, minOrderCents: 5000 });
  assert.deepEqual(evaluate(everythingWrong, 100, '2026-12-08'), { ok: false, reason: 'COUPON_EXPIRED' });
  const usedUpAndBelowMinimum = coupon({ usageLimit: 1, timesUsed: 1, minOrderCents: 5000 });
  assert.deepEqual(evaluate(usedUpAndBelowMinimum, 100, '2026-12-08'), { ok: false, reason: 'USAGE_LIMIT_REACHED' });
});

test('statusOf reports active, exhausted or expired', () => {
  assert.equal(statusOf(coupon({}), '2026-12-08'), 'active');
  assert.equal(statusOf(coupon({ usageLimit: 1, timesUsed: 1 }), '2026-12-08'), 'exhausted');
  assert.equal(statusOf(coupon({ expiresOn: '2026-12-07' }), '2026-12-08'), 'expired');
  assert.equal(statusOf(coupon({ expiresOn: '2026-12-08' }), '2026-12-08'), 'active');
  assert.equal(statusOf(coupon({ expiresOn: '2026-12-07', usageLimit: 1, timesUsed: 1 }), '2026-12-08'), 'expired');
});
