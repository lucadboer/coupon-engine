// Turns request bodies (already parsed JSON objects) into typed input, or a
// list of every field that is wrong so the client can fix them in one go.

import { isValidDate, normalizeCode } from './coupon.ts';
import type { Discount, NewCoupon } from './coupon.ts';
import { parseMoney } from './money.ts';

export type FieldError = { field: string; message: string };

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

const CREATE_FIELDS = ['code', 'percentOff', 'amountOff', 'expiresOn', 'usageLimit', 'minOrderValue'];
const APPLY_FIELDS = ['cartTotal'];
const MAX_USAGE_LIMIT = 1_000_000_000;

export function parseCreateRequest(body: Record<string, unknown>): Parsed<NewCoupon> {
  const errors = unknownFields(body, CREATE_FIELDS);

  const code = normalizeCode(body.code);
  if (code === null) {
    errors.push({ field: 'code', message: 'must be 3 to 32 letters, digits, "-" or "_", starting with a letter or digit' });
  }

  // Exactly one of percentOff and amountOff. null counts as absent, so the
  // shape returned by GET (with "amountOff": null) can be sent back as is.
  let discount: Discount | null = null;
  const hasPercent = isPresent(body.percentOff);
  const hasAmount = isPresent(body.amountOff);
  if (hasPercent === hasAmount) {
    errors.push({ field: 'discount', message: 'send exactly one of percentOff or amountOff' });
  } else if (hasPercent) {
    const percent = body.percentOff;
    if (typeof percent === 'number' && Number.isInteger(percent) && percent >= 1 && percent <= 100) {
      discount = { type: 'percent', percent };
    } else {
      errors.push({ field: 'percentOff', message: 'must be a whole number from 1 to 100' });
    }
  } else {
    const amountCents = parseMoney(body.amountOff);
    if (amountCents !== null && amountCents > 0) {
      discount = { type: 'fixed', amountCents };
    } else {
      errors.push({ field: 'amountOff', message: 'must be a string like "10.00", greater than zero' });
    }
  }

  const expiresOn = typeof body.expiresOn === 'string' && isValidDate(body.expiresOn) ? body.expiresOn : null;
  if (expiresOn === null) {
    errors.push({ field: 'expiresOn', message: 'must be a date like "2027-06-30"' });
  }

  // Optional. Missing or null means unlimited.
  let usageLimit: number | null = null;
  if (isPresent(body.usageLimit)) {
    const limit = body.usageLimit;
    if (typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= MAX_USAGE_LIMIT) {
      usageLimit = limit;
    } else {
      errors.push({ field: 'usageLimit', message: `must be a whole number from 1 to ${MAX_USAGE_LIMIT}, or null for unlimited` });
    }
  }

  // Optional. Missing or null means no minimum.
  let minOrderCents: number | null = 0;
  if (isPresent(body.minOrderValue)) {
    minOrderCents = parseMoney(body.minOrderValue);
    if (minOrderCents === null) {
      errors.push({ field: 'minOrderValue', message: 'must be a string like "50.00", or null for no minimum' });
    }
  }

  // The null checks repeat what errors already says, but they let TypeScript
  // see that every value below is set.
  if (errors.length > 0 || code === null || discount === null || expiresOn === null || minOrderCents === null) {
    return { ok: false, errors };
  }
  return { ok: true, value: { code, discount, expiresOn, usageLimit, minOrderCents } };
}

export function parseApplyRequest(body: Record<string, unknown>): Parsed<{ cartCents: number }> {
  const errors = unknownFields(body, APPLY_FIELDS);

  // A zero cart has nothing to discount and would only burn a use.
  const cartCents = parseMoney(body.cartTotal);
  if (cartCents === null || cartCents === 0) {
    errors.push({ field: 'cartTotal', message: 'must be a string like "80.00", greater than zero' });
  }

  if (errors.length > 0 || cartCents === null) {
    return { ok: false, errors };
  }
  return { ok: true, value: { cartCents } };
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

// A typo such as "usage_limit" must not silently create an unlimited coupon.
function unknownFields(body: Record<string, unknown>, allowed: string[]): FieldError[] {
  return Object.keys(body)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({ field: key, message: 'unknown field' }));
}
