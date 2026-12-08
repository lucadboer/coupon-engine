import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidDate, normalizeCode, utcDate } from '../src/coupon.ts';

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
