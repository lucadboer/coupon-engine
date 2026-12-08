// All SQL lives here. node:sqlite ships with Node, so there is nothing to
// install, and its API is synchronous.

import { DatabaseSync } from 'node:sqlite';
import type { Coupon, NewCoupon } from './coupon.ts';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS coupons (
    code            TEXT    PRIMARY KEY,
    discount_type   TEXT    NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_value  INTEGER NOT NULL CHECK (discount_value > 0),  -- whole percent, or cents
    expires_on      TEXT    NOT NULL,
    usage_limit     INTEGER CHECK (usage_limit IS NULL OR usage_limit > 0),
    min_order_cents INTEGER NOT NULL CHECK (min_order_cents >= 0),
    times_used      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL,
    CHECK (discount_type = 'fixed' OR discount_value <= 100),
    -- Last line of defence: the database itself refuses to oversell.
    CHECK (usage_limit IS NULL OR times_used <= usage_limit)
  ) STRICT`;

export type Store = {
  /** Saves a new coupon. Returns null if the code is already taken. */
  insert(coupon: NewCoupon, createdAt: string): Coupon | null;
  find(code: string): Coupon | null;
  /** Consumes one use. Returns false if no use was left. */
  redeem(code: string): boolean;
  close(): void;
};

type CouponRow = {
  code: string;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  expires_on: string;
  usage_limit: number | null;
  min_order_cents: number;
  times_used: number;
  created_at: string;
};

export function openStore(path: string): Store {
  // timeout: if another process holds the write lock, wait up to 5 s instead
  // of failing at once. The driver is synchronous, so the wait blocks this
  // whole process, and running out of time ends in a 500.
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(SCHEMA);

  // ON CONFLICT DO NOTHING lets the insert itself decide if the code is
  // taken. Checking with a SELECT first would leave a gap for a race.
  const insertCoupon = db.prepare(`
    INSERT INTO coupons (code, discount_type, discount_value, expires_on, usage_limit, min_order_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (code) DO NOTHING`);

  const findCoupon = db.prepare('SELECT * FROM coupons WHERE code = ?');

  // Check and increment in one statement, so there is no gap between
  // reading times_used and writing it. If two checkouts race for the last
  // use, the second one finds the condition false and changes no row.
  const redeemCoupon = db.prepare(`
    UPDATE coupons SET times_used = times_used + 1
    WHERE code = ? AND (usage_limit IS NULL OR times_used < usage_limit)`);

  return {
    insert(coupon, createdAt) {
      const { discount } = coupon;
      const value = discount.type === 'percent' ? discount.percent : discount.amountCents;
      const result = insertCoupon.run(
        coupon.code,
        discount.type,
        value,
        coupon.expiresOn,
        coupon.usageLimit,
        coupon.minOrderCents,
        createdAt,
      );
      if (result.changes === 0) return null;
      return { ...coupon, timesUsed: 0, createdAt };
    },

    find(code) {
      const row = findCoupon.get(code) as CouponRow | undefined;
      return row ? toCoupon(row) : null;
    },

    redeem(code) {
      return redeemCoupon.run(code).changes === 1;
    },

    close() {
      db.close();
    },
  };
}

function toCoupon(row: CouponRow): Coupon {
  return {
    code: row.code,
    discount:
      row.discount_type === 'percent'
        ? { type: 'percent', percent: row.discount_value }
        : { type: 'fixed', amountCents: row.discount_value },
    expiresOn: row.expires_on,
    usageLimit: row.usage_limit,
    minOrderCents: row.min_order_cents,
    timesUsed: row.times_used,
    createdAt: row.created_at,
  };
}
