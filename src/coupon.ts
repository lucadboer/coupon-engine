// Coupon rules. Pure functions only: no database, no HTTP, no clock.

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

// ASCII letters, digits, '-' and '_', 3 to 32 characters.
const CODE_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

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
 * cent (15% of 33.33 is 4.9995, so 4.99). A fixed amount never exceeds the
 * cart, so the total never goes below zero.
 */
export function computeDiscount(discount: Discount, cartCents: number): number {
  if (discount.type === 'percent') {
    return Math.floor((cartCents * discount.percent) / 100);
  }
  return Math.min(discount.amountCents, cartCents);
}
