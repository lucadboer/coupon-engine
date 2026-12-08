import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseApplyRequest, parseCreateRequest } from '../src/validation.ts';

// The field names that failed, to keep the assertions short.
function failedFields(result: ReturnType<typeof parseCreateRequest | typeof parseApplyRequest>): string[] {
  return result.ok ? [] : result.errors.map((error) => error.field);
}

test('create: a percent coupon with only the required fields', () => {
  const result = parseCreateRequest({ code: ' save10 ', percentOff: 10, expiresOn: '2027-06-30' });
  assert.deepEqual(result, {
    ok: true,
    value: { code: 'SAVE10', discount: { type: 'percent', percent: 10 }, expiresOn: '2027-06-30', usageLimit: null, minOrderCents: 0 },
  });
});

test('create: a fixed coupon with every field', () => {
  const result = parseCreateRequest({
    code: 'TENOFF',
    amountOff: '10.00',
    expiresOn: '2027-06-30',
    usageLimit: 100,
    minOrderValue: '50.00',
  });
  assert.deepEqual(result, {
    ok: true,
    value: { code: 'TENOFF', discount: { type: 'fixed', amountCents: 1000 }, expiresOn: '2027-06-30', usageLimit: 100, minOrderCents: 5000 },
  });
});

test('create: null optional fields mean unlimited and no minimum', () => {
  const result = parseCreateRequest({ code: 'SAVE10', percentOff: 10, amountOff: null, expiresOn: '2027-06-30', usageLimit: null, minOrderValue: null });
  assert.ok(result.ok);
  assert.equal(result.value.usageLimit, null);
  assert.equal(result.value.minOrderCents, 0);
});

test('create: needs exactly one of percentOff and amountOff', () => {
  assert.deepEqual(failedFields(parseCreateRequest({ code: 'BOTH', percentOff: 10, amountOff: '5.00', expiresOn: '2027-06-30' })), ['discount']);
  assert.deepEqual(failedFields(parseCreateRequest({ code: 'NONE', expiresOn: '2027-06-30' })), ['discount']);
});

test('create: percentOff must be a whole number from 1 to 100', () => {
  for (const percentOff of [0, 101, 12.5, -10, '10', true]) {
    const result = parseCreateRequest({ code: 'PCT', percentOff, expiresOn: '2027-06-30' });
    assert.deepEqual(failedFields(result), ['percentOff'], `percentOff ${JSON.stringify(percentOff)}`);
  }
  assert.ok(parseCreateRequest({ code: 'PCT', percentOff: 100, expiresOn: '2027-06-30' }).ok);
  assert.ok(parseCreateRequest({ code: 'PCT', percentOff: 1, expiresOn: '2027-06-30' }).ok);
});

test('create: amountOff must be a money string above zero', () => {
  for (const amountOff of ['0.00', '0', 10, '-5.00', '10.001', 'ten']) {
    const result = parseCreateRequest({ code: 'FIX', amountOff, expiresOn: '2027-06-30' });
    assert.deepEqual(failedFields(result), ['amountOff'], `amountOff ${JSON.stringify(amountOff)}`);
  }
});

test('create: expiresOn must be a real date', () => {
  for (const expiresOn of [undefined, '2027-02-30', '30/06/2027', 20270630, '2027-06-30T23:59:59Z']) {
    const result = parseCreateRequest({ code: 'DATE', percentOff: 10, expiresOn });
    assert.deepEqual(failedFields(result), ['expiresOn'], `expiresOn ${JSON.stringify(expiresOn)}`);
  }
});

test('create: an expiry date in the past is allowed', () => {
  assert.ok(parseCreateRequest({ code: 'SPRING', percentOff: 20, expiresOn: '2026-03-31' }).ok);
});

test('create: usageLimit must be a whole number from 1', () => {
  for (const usageLimit of [0, -1, 1.5, '5', 1_000_000_001]) {
    const result = parseCreateRequest({ code: 'LIMIT', percentOff: 10, expiresOn: '2027-06-30', usageLimit });
    assert.deepEqual(failedFields(result), ['usageLimit'], `usageLimit ${JSON.stringify(usageLimit)}`);
  }
});

test('create: minOrderValue must be a money string', () => {
  for (const minOrderValue of [50, '-1', '50.001']) {
    const result = parseCreateRequest({ code: 'MIN', percentOff: 10, expiresOn: '2027-06-30', minOrderValue });
    assert.deepEqual(failedFields(result), ['minOrderValue'], `minOrderValue ${JSON.stringify(minOrderValue)}`);
  }
  const zero = parseCreateRequest({ code: 'MIN', percentOff: 10, expiresOn: '2027-06-30', minOrderValue: '0.00' });
  assert.ok(zero.ok);
  assert.equal(zero.value.minOrderCents, 0);
});

test('create: unknown fields are rejected by name', () => {
  const result = parseCreateRequest({ code: 'TYPO', percentOff: 10, expiresOn: '2027-06-30', usage_limit: 5 });
  assert.deepEqual(failedFields(result), ['usage_limit']);
});

test('create: reports every bad field at once', () => {
  const result = parseCreateRequest({ code: 'x', percentOff: 0, expiresOn: 'tomorrow', usageLimit: 0 });
  assert.deepEqual(failedFields(result), ['code', 'percentOff', 'expiresOn', 'usageLimit']);
});

test('apply: reads the cart total as cents', () => {
  assert.deepEqual(parseApplyRequest({ cartTotal: '33.33' }), { ok: true, value: { cartCents: 3333 } });
});

test('apply: cartTotal must be a money string above zero', () => {
  for (const cartTotal of [undefined, 80, '0.00', 'abc', '-1.00', '80.001']) {
    assert.deepEqual(failedFields(parseApplyRequest({ cartTotal })), ['cartTotal'], `cartTotal ${JSON.stringify(cartTotal)}`);
  }
});

test('apply: unknown fields are rejected', () => {
  assert.deepEqual(failedFields(parseApplyRequest({ cartTotal: '80.00', code: 'SAVE10' })), ['code']);
});
