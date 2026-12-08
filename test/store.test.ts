import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.ts';
import type { NewCoupon } from '../src/coupon.ts';

const CREATED_AT = '2026-12-08T12:00:00.000Z';

function newCoupon(fields: Partial<NewCoupon>): NewCoupon {
  return {
    code: 'SAVE10',
    discount: { type: 'percent', percent: 10 },
    expiresOn: '2027-06-30',
    usageLimit: null,
    minOrderCents: 5000,
    ...fields,
  };
}

test('insert then find returns the same coupon', () => {
  const store = openStore(':memory:');
  const created = store.insert(newCoupon({}), CREATED_AT);
  const expected = { ...newCoupon({}), timesUsed: 0, createdAt: CREATED_AT };
  assert.deepEqual(created, expected);
  assert.deepEqual(store.find('SAVE10'), expected);
});

test('a fixed discount round-trips through the database', () => {
  const store = openStore(':memory:');
  const tenOff = newCoupon({ code: 'TENOFF', discount: { type: 'fixed', amountCents: 1000 }, usageLimit: 3 });
  store.insert(tenOff, CREATED_AT);
  assert.deepEqual(store.find('TENOFF'), { ...tenOff, timesUsed: 0, createdAt: CREATED_AT });
});

test('insert returns null when the code is taken', () => {
  const store = openStore(':memory:');
  assert.notEqual(store.insert(newCoupon({}), CREATED_AT), null);
  assert.equal(store.insert(newCoupon({ discount: { type: 'percent', percent: 50 } }), CREATED_AT), null);
  assert.deepEqual(store.find('SAVE10')?.discount, { type: 'percent', percent: 10 });
});

test('the database refuses a percentage above 100', () => {
  const store = openStore(':memory:');
  assert.throws(() => store.insert(newCoupon({ discount: { type: 'percent', percent: 150 } }), CREATED_AT), /CHECK constraint failed/);
});

test('find returns null for an unknown code', () => {
  assert.equal(openStore(':memory:').find('NOPE'), null);
});

test('redeem counts uses and stops at the limit', () => {
  const store = openStore(':memory:');
  store.insert(newCoupon({ usageLimit: 2 }), CREATED_AT);
  assert.equal(store.redeem('SAVE10'), true);
  assert.equal(store.redeem('SAVE10'), true);
  assert.equal(store.redeem('SAVE10'), false);
  assert.equal(store.find('SAVE10')?.timesUsed, 2);
});

test('redeem never stops when there is no limit', () => {
  const store = openStore(':memory:');
  store.insert(newCoupon({ usageLimit: null }), CREATED_AT);
  for (let i = 0; i < 50; i++) assert.equal(store.redeem('SAVE10'), true);
  assert.equal(store.find('SAVE10')?.timesUsed, 50);
});

test('redeem returns false for an unknown code', () => {
  assert.equal(openStore(':memory:').redeem('NOPE'), false);
});

test('two connections to the same file cannot oversell the last uses', () => {
  // Two connections stand in for two app processes sharing one database.
  const dir = mkdtempSync(join(tmpdir(), 'coupon-engine-'));
  try {
    const file = join(dir, 'coupons.db');
    const first = openStore(file);
    const second = openStore(file);
    first.insert(newCoupon({ usageLimit: 3 }), CREATED_AT);

    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push((i % 2 === 0 ? first : second).redeem('SAVE10'));
    }

    assert.deepEqual(results, [true, true, true, false, false]);
    assert.equal(second.find('SAVE10')?.timesUsed, 3);
    first.close();
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the table itself refuses times_used above the limit', () => {
  // Simulates a future bug: an UPDATE that forgot the condition.
  const dir = mkdtempSync(join(tmpdir(), 'coupon-engine-'));
  try {
    const file = join(dir, 'coupons.db');
    const store = openStore(file);
    store.insert(newCoupon({ usageLimit: 1 }), CREATED_AT);
    store.redeem('SAVE10');

    const raw = new DatabaseSync(file);
    assert.throws(() => raw.exec("UPDATE coupons SET times_used = times_used + 1 WHERE code = 'SAVE10'"), /CHECK constraint failed/);
    assert.equal(store.find('SAVE10')?.timesUsed, 1);
    raw.close();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
