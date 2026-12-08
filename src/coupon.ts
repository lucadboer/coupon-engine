// Coupon rules. Pure functions only: no database, no HTTP, and the current
// time is always passed in, never read from the system clock.

export type Discount =
  | { type: 'percent'; percent: number } // whole percent, 1 to 100
  | { type: 'fixed'; amountCents: number };

export type Coupon = {
  code: string; // normalized, upper case
  discount: Discount;
  expiresOn: string; // 'YYYY-MM-DD', the last day (UTC) the coupon works
  usageLimit: number | null; // null means unlimited
  minOrderCents: number; // 0 means no minimum
  timesUsed: number;
  createdAt: string; // ISO timestamp
};

/** What a create request provides; the store adds the rest. */
export type NewCoupon = Omit<Coupon, 'timesUsed' | 'createdAt'>;

// 3 to 32 ASCII letters, digits, '-' and '_', starting with a letter or digit.
const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/;

/**
 * Trims and upper-cases a coupon code, so "save10" and " SAVE10 " are the
 * same coupon. Returns null when the code is not valid. The pattern is
 * checked before upper-casing, otherwise "straße" would become "STRASSE".
 */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!CODE_PATTERN.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar date written as YYYY-MM-DD (so not 2027-02-30). */
export function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // JavaScript turns 2027-02-30 into March 2, so the date must round-trip.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The UTC calendar date of a moment, e.g. '2026-03-31'. */
export function utcDate(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}

/**
 * The discount in cents for a cart. A percentage is rounded down to a whole
 * cent (15% of 33.33 is 4.9995, so 4.99).
 */
export function computeDiscount(discount: Discount, cartCents: number): number {
  const discountCents =
    discount.type === 'percent' ? Math.floor((cartCents * discount.percent) / 100) : discount.amountCents;
  // Never more than the cart, whatever the discount, so the total never goes below zero.
  return Math.min(discountCents, cartCents);
}

export type Rejection = 'COUPON_EXPIRED' | 'USAGE_LIMIT_REACHED' | 'MIN_ORDER_NOT_MET';

export type Evaluation =
  | { ok: true; discountCents: number; totalCents: number }
  | { ok: false; reason: Rejection };

export type CouponStatus = 'active' | 'expired' | 'exhausted';

/**
 * The state of a coupon at a given moment. Expiry compares UTC calendar
 * days and the coupon works for the whole expiry day, so only a later day
 * counts as expired. Expired wins over exhausted.
 */
export function statusOf(coupon: Coupon, now: Date): CouponStatus {
  if (utcDate(now) > coupon.expiresOn) return 'expired';
  if (coupon.usageLimit !== null && coupon.timesUsed >= coupon.usageLimit) return 'exhausted';
  return 'active';
}

/**
 * Decides whether a coupon applies to a cart at a given moment, and if so
 * the discount and the new total. It only reads, it never consumes a use.
 * The checks run in a fixed order: there is no point asking a shopper to add
 * items to reach the minimum for a coupon that has expired or is used up.
 */
export function evaluate(coupon: Coupon, cartCents: number, now: Date): Evaluation {
  const status = statusOf(coupon, now);
  if (status === 'expired') return { ok: false, reason: 'COUPON_EXPIRED' };
  if (status === 'exhausted') return { ok: false, reason: 'USAGE_LIMIT_REACHED' };
  if (cartCents < coupon.minOrderCents) return { ok: false, reason: 'MIN_ORDER_NOT_MET' };

  const discountCents = computeDiscount(coupon.discount, cartCents);
  return { ok: true, discountCents, totalCents: cartCents - discountCents };
}
