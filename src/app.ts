// The HTTP layer: routing, reading JSON bodies, and turning coupons and
// errors into JSON responses. The rules themselves live in coupon.ts.

import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { evaluate, normalizeCode, statusOf } from './coupon.ts';
import type { Coupon, Rejection } from './coupon.ts';
import { formatMoney } from './money.ts';
import type { Store } from './store.ts';
import { parseApplyRequest, parseCreateRequest } from './validation.ts';
import type { FieldError } from './validation.ts';

// The whole frontend is one static file, read once at startup.
const INDEX_HTML = readFileSync(new URL('../public/index.html', import.meta.url));
const MAX_BODY_BYTES = 10 * 1024;
const COUPON_PATH = /^\/api\/coupons\/([^/]+)$/;
const APPLY_PATH = /^\/api\/coupons\/([^/]+)\/apply$/;

/** An error that becomes a JSON response with this status and code. */
class ApiError extends Error {
  status: number;
  code: string;
  details?: FieldError[];

  constructor(status: number, code: string, message: string, details?: FieldError[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Builds the request handler. The store and the clock are passed in, so
 * tests can use an in-memory database and pick the date.
 */
export function createApp(store: Store, now: () => Date) {
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The path without the query string. Not new URL(): it throws on targets
    // like "//[" and quietly rewrites others (a backslash becomes a slash).
    const pathname = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(INDEX_HTML);
      return;
    }
    if (req.method === 'POST' && pathname === '/api/coupons') {
      return createCoupon(req, res);
    }
    const couponMatch = COUPON_PATH.exec(pathname);
    if (req.method === 'GET' && couponMatch) {
      return getCoupon(couponMatch[1], res);
    }
    const applyMatch = APPLY_PATH.exec(pathname);
    if (req.method === 'POST' && applyMatch) {
      return applyCoupon(applyMatch[1], req, res);
    }
    throw new ApiError(404, 'NOT_FOUND', 'No such route.');
  }

  async function createCoupon(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = parseCreateRequest(await readJsonBody(req));
    if (!parsed.ok) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Request is invalid.', parsed.errors);
    }
    const coupon = store.insert(parsed.value, now().toISOString());
    if (coupon === null) {
      throw new ApiError(409, 'COUPON_ALREADY_EXISTS', `Coupon ${parsed.value.code} already exists.`);
    }
    sendJson(res, 201, toView(coupon));
  }

  function getCoupon(rawCode: string, res: ServerResponse): void {
    sendJson(res, 200, toView(findCoupon(rawCode)));
  }

  /** Applying a coupon redeems it: a successful apply consumes one use. */
  async function applyCoupon(rawCode: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = parseApplyRequest(await readJsonBody(req));
    if (!parsed.ok) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Request is invalid.', parsed.errors);
    }
    const { cartCents } = parsed.value;
    const coupon = findCoupon(rawCode);

    // First the rules, which only read, so a rejected cart consumes nothing.
    const result = evaluate(coupon, cartCents, now());
    if (!result.ok) {
      throw new ApiError(422, result.reason, rejectionMessage(result.reason, coupon));
    }
    // Build the reply before the write, so nothing can fail once a use is consumed.
    const reply = {
      code: coupon.code,
      cartTotal: formatMoney(cartCents),
      discount: formatMoney(result.discountCents),
      total: formatMoney(result.totalCents),
    };
    // Then the only write. The rules above saw a snapshot; this conditional
    // UPDATE is what enforces the limit when checkouts race for the last use.
    if (!store.redeem(coupon.code)) {
      throw new ApiError(422, 'USAGE_LIMIT_REACHED', rejectionMessage('USAGE_LIMIT_REACHED', coupon));
    }
    sendJson(res, 200, reply);
  }

  /** A code that is not even valid cannot exist, so it is a 404 as well. */
  function findCoupon(rawCode: string): Coupon {
    const code = normalizeCode(decodePathSegment(rawCode));
    const coupon = code === null ? null : store.find(code);
    if (coupon === null) {
      throw new ApiError(404, 'COUPON_NOT_FOUND', 'No coupon with this code.');
    }
    return coupon;
  }

  /** The JSON shape of a coupon: money as strings, status worked out for today. */
  function toView(coupon: Coupon) {
    const { discount } = coupon;
    return {
      code: coupon.code,
      percentOff: discount.type === 'percent' ? discount.percent : null,
      amountOff: discount.type === 'fixed' ? formatMoney(discount.amountCents) : null,
      expiresOn: coupon.expiresOn,
      usageLimit: coupon.usageLimit,
      minOrderValue: coupon.minOrderCents > 0 ? formatMoney(coupon.minOrderCents) : null,
      timesUsed: coupon.timesUsed,
      status: statusOf(coupon, now()),
      createdAt: coupon.createdAt,
    };
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        const details = error.details ? { details: error.details } : {};
        sendJson(res, error.status, { error: { code: error.code, message: error.message, ...details } });
      } else {
        console.error(error);
        sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
      }
    }
  };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Read to the end even when the body is too large, but stop keeping it.
  // Leaving the rest unread would break the next request on this connection.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is larger than 10 KB.');
  }

  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

function rejectionMessage(reason: Rejection, coupon: Coupon): string {
  switch (reason) {
    case 'COUPON_EXPIRED':
      return `This coupon expired on ${coupon.expiresOn}.`;
    case 'USAGE_LIMIT_REACHED':
      return 'This coupon has no uses left.';
    case 'MIN_ORDER_NOT_MET':
      return `This coupon needs a cart total of at least ${formatMoney(coupon.minOrderCents)}.`;
  }
}

/** decodeURIComponent throws on a broken escape like "%E0%A4%A"; treat it as no code. */
function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
