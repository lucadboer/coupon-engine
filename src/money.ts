// Money is integer cents inside the service. At the API edge amounts are
// decimal strings like "80.00", so a float never enters the calculation.

// Up to 9 digits before the point and up to 2 after: "80", "80.5", "80.50".
const MONEY_PATTERN = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/** Parses a money string into cents. Returns null for anything else. */
export function parseMoney(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = MONEY_PATTERN.exec(value);
  if (!match) return null;
  const whole = Number(match[1]);
  // "5" becomes "50" cents, a missing fraction becomes "00".
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  return whole * 100 + fraction;
}

/** Formats cents with exactly two decimals: 2834 -> "28.34". */
export function formatMoney(cents: number): string {
  // Only whole, non-negative cents make sense here. Fail loudly on a bug
  // instead of printing something like "-2.-50".
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError(`Cannot format ${cents} cents as money`);
  }
  const whole = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, '0');
  return `${whole}.${fraction}`;
}
