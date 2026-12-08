import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Agent, createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { openStore } from '../src/store.ts';
import type { Store } from '../src/store.ts';
import type { Coupon } from '../src/coupon.ts';

// JSON bodies are checked field by field, so `any` keeps the tests short.
type Reply = { status: number; body: any };

/**
 * Starts the real HTTP server on a free port, with an in-memory database
 * and a clock the test controls. It is shut down when the test ends.
 */
async function startApi(t: TestContext, store: Store = openStore(':memory:')) {
  let now = new Date('2026-12-08T12:00:00Z');
  const server = createServer(createApp(store, () => now));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    store.close();
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function call(method: string, path: string, body?: unknown): Promise<Reply> {
    // A string body is sent as is, to test broken JSON.
    const payload = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(base + path, { method, body: payload, headers: { 'Content-Type': 'application/json' } });
    return { status: response.status, body: await response.json() };
  }

  return {
    base,
    port,
    post: (path: string, body: unknown) => call('POST', path, body),
    get: (path: string) => call('GET', path),
    setNow: (iso: string) => {
      now = new Date(iso);
    },
  };
}

/**
 * A low-level request with node:http, for what fetch cannot do: send a raw
 * path such as "//[" or reuse one connection on purpose through an agent.
 */
function rawRequest(port: number, method: string, path: string, options: { body?: string; agent?: Agent } = {}) {
  return new Promise<{ status: number; reusedSocket: boolean }>((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, method, path, agent: options.agent }, (response) => {
      response.resume();
      response.on('end', () => resolve({ status: response.statusCode ?? 0, reusedSocket: request.reusedSocket }));
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

/** A store that does only what a test tells it to. */
function fakeStore(overrides: Partial<Store>): Store {
  return { insert: () => null, find: () => null, redeem: () => false, close: () => {}, ...overrides };
}

const SAVE10 = { code: 'SAVE10', percentOff: 10, expiresOn: '2027-06-30', minOrderValue: '50.00' };

test('POST /api/coupons creates a coupon', async (t) => {
  const api = await startApi(t);
  const reply = await api.post('/api/coupons', { ...SAVE10, code: 'save10', usageLimit: 100 });
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.body, {
    code: 'SAVE10',
    percentOff: 10,
    amountOff: null,
    expiresOn: '2027-06-30',
    usageLimit: 100,
    minOrderValue: '50.00',
    timesUsed: 0,
    status: 'active',
    createdAt: '2026-12-08T12:00:00.000Z',
  });
});

test('POST /api/coupons with a fixed amount and no minimum', async (t) => {
  const api = await startApi(t);
  const reply = await api.post('/api/coupons', { code: 'TENOFF', amountOff: '10.00', expiresOn: '2027-06-30' });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.percentOff, null);
  assert.equal(reply.body.amountOff, '10.00');
  assert.equal(reply.body.minOrderValue, null);
  assert.equal(reply.body.usageLimit, null);
});

test('POST /api/coupons refuses a code that exists in any case', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  const reply = await api.post('/api/coupons', { ...SAVE10, code: 'Save10' });
  assert.equal(reply.status, 409);
  assert.equal(reply.body.error.code, 'COUPON_ALREADY_EXISTS');
});

test('POST /api/coupons lists every invalid field', async (t) => {
  const api = await startApi(t);
  const reply = await api.post('/api/coupons', { code: 'x', percentOff: 10, amountOff: '5.00', expiresOn: '2027-02-30' });
  assert.equal(reply.status, 400);
  assert.equal(reply.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(
    reply.body.error.details.map((detail: { field: string }) => detail.field),
    ['code', 'discount', 'expiresOn'],
  );
});

test('POST /api/coupons rejects a body that is not a JSON object', async (t) => {
  const api = await startApi(t);
  for (const body of ['{"code": "SAVE10",', '[]', 'null', '"SAVE10"', '']) {
    const reply = await api.post('/api/coupons', body);
    assert.equal(reply.status, 400, `body ${body}`);
    assert.equal(reply.body.error.code, 'INVALID_JSON');
  }
});

test('POST /api/coupons rejects a body over 10 KB', async (t) => {
  const api = await startApi(t);
  const reply = await api.post('/api/coupons', { ...SAVE10, padding: 'x'.repeat(11 * 1024) });
  assert.equal(reply.status, 413);
  assert.equal(reply.body.error.code, 'PAYLOAD_TOO_LARGE');
});

test('a body over 10 KB does not break the connection for the next request', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  // One socket, kept alive, so the GET has to travel on the same connection.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());

  const tooLarge = await rawRequest(api.port, 'POST', '/api/coupons', { body: 'x'.repeat(2 * 1024 * 1024), agent });
  assert.equal(tooLarge.status, 413);
  const next = await rawRequest(api.port, 'GET', '/api/coupons/SAVE10', { agent });
  assert.equal(next.status, 200);
  assert.equal(next.reusedSocket, true);
});

test('GET /api/coupons/:code returns the coupon, whatever the case', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  const reply = await api.get('/api/coupons/save10');
  assert.equal(reply.status, 200);
  assert.equal(reply.body.code, 'SAVE10');
  assert.equal(reply.body.timesUsed, 0);
});

test('GET /api/coupons/:code is a 404 for unknown or invalid codes', async (t) => {
  const api = await startApi(t);
  for (const path of ['/api/coupons/NOPE', '/api/coupons/a', '/api/coupons/%E0%A4%A', '/api/coupons/SAVE%2010']) {
    const reply = await api.get(path);
    assert.equal(reply.status, 404, path);
    assert.equal(reply.body.error.code, 'COUPON_NOT_FOUND');
  }
});

test('GET /api/coupons/:code reports an expired coupon', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', { ...SAVE10, code: 'SPRING', expiresOn: '2026-03-31' });
  assert.equal((await api.get('/api/coupons/SPRING')).body.status, 'expired');
});

test('a malformed request target is a 404, not a server error', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  for (const path of ['//[', '//a:99999/x', 'http://other.example/api/coupons/SAVE10', '/api/coupons\\SAVE10']) {
    assert.equal((await rawRequest(api.port, 'GET', path)).status, 404, path);
  }
});

test('the query string is ignored', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  assert.equal((await api.get('/api/coupons/SAVE10?utm_source=email')).status, 200);
});

test('unknown routes and methods are a 404', async (t) => {
  const api = await startApi(t);
  for (const reply of [await api.get('/api/nothing'), await api.get('/api/coupons'), await api.post('/api/coupons/SAVE10', {})]) {
    assert.equal(reply.status, 404);
    assert.equal(reply.body.error.code, 'NOT_FOUND');
  }
});

// The brief's table, end to end: create the coupon, apply it, check the reply.
const workedExamples = [
  { coupon: SAVE10, cartTotal: '80.00', discount: '8.00', total: '72.00' },
  { coupon: SAVE10, cartTotal: '50.00', discount: '5.00', total: '45.00' },
  { coupon: { code: 'TENOFF', amountOff: '10.00', expiresOn: '2027-06-30' }, cartTotal: '8.00', discount: '8.00', total: '0.00' },
  { coupon: { code: 'SAVE15', percentOff: 15, expiresOn: '2027-06-30' }, cartTotal: '33.33', discount: '4.99', total: '28.34' },
  { coupon: { code: 'SPRING', percentOff: 20, expiresOn: '2026-03-31' }, cartTotal: '100.00', discount: '20.00', total: '80.00', now: '2026-03-31T23:59:59.999Z' },
];

for (const example of workedExamples) {
  test(`POST /api/coupons/:code/apply: ${example.coupon.code} on ${example.cartTotal} gives ${example.total}`, async (t) => {
    const api = await startApi(t);
    if (example.now) api.setNow(example.now);
    await api.post('/api/coupons', example.coupon);
    const reply = await api.post(`/api/coupons/${example.coupon.code}/apply`, { cartTotal: example.cartTotal });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body, {
      code: example.coupon.code,
      cartTotal: example.cartTotal,
      discount: example.discount,
      total: example.total,
    });
  });
}

test('POST /api/coupons/:code/apply: SAVE10 on 49.99 is rejected', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  const reply = await api.post('/api/coupons/SAVE10/apply', { cartTotal: '49.99' });
  assert.equal(reply.status, 422);
  assert.deepEqual(reply.body.error, {
    code: 'MIN_ORDER_NOT_MET',
    message: 'This coupon needs a cart total of at least 50.00.',
  });
});

test('a successful apply consumes a use, a rejected one does not', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', SAVE10);
  await api.post('/api/coupons/save10/apply', { cartTotal: '80.00' });
  await api.post('/api/coupons/SAVE10/apply', { cartTotal: '60.00' });
  await api.post('/api/coupons/SAVE10/apply', { cartTotal: '10.00' }); // below the minimum
  await api.post('/api/coupons/SAVE10/apply', { cartTotal: 'ten' }); // invalid
  assert.equal((await api.get('/api/coupons/SAVE10')).body.timesUsed, 2);
});

test('apply stops at the usage limit', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', { ...SAVE10, usageLimit: 1 });
  assert.equal((await api.post('/api/coupons/SAVE10/apply', { cartTotal: '80.00' })).status, 200);
  const second = await api.post('/api/coupons/SAVE10/apply', { cartTotal: '80.00' });
  assert.equal(second.status, 422);
  assert.equal(second.body.error.code, 'USAGE_LIMIT_REACHED');
  const lookup = await api.get('/api/coupons/SAVE10');
  assert.equal(lookup.body.timesUsed, 1);
  assert.equal(lookup.body.status, 'exhausted');
});

test('apply rejects a coupon once its expiry day is over (UTC)', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', { code: 'SPRING', percentOff: 20, expiresOn: '2026-03-31' });
  api.setNow('2026-04-01T00:00:00Z');
  const reply = await api.post('/api/coupons/SPRING/apply', { cartTotal: '100.00' });
  assert.equal(reply.status, 422);
  assert.deepEqual(reply.body.error, { code: 'COUPON_EXPIRED', message: 'This coupon expired on 2026-03-31.' });
  assert.equal((await api.get('/api/coupons/SPRING')).body.timesUsed, 0);
});

test('apply: unknown coupon is a 404, a bad cart total is a 400', async (t) => {
  const api = await startApi(t);
  const unknown = await api.post('/api/coupons/NOPE/apply', { cartTotal: '80.00' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'COUPON_NOT_FOUND');

  await api.post('/api/coupons', SAVE10);
  const invalid = await api.post('/api/coupons/SAVE10/apply', { cartTotal: 80 });
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.body.error.details, [{ field: 'cartTotal', message: 'must be a string like "80.00", greater than zero' }]);
});

test('apply refuses when another checkout took the last use after the coupon was read', async (t) => {
  // The read shows one use left, but the guarded UPDATE finds none: what
  // happens when another process wins the race between the two steps.
  const snapshot: Coupon = {
    code: 'SAVE10',
    discount: { type: 'percent', percent: 10 },
    expiresOn: '2027-06-30',
    usageLimit: 1,
    minOrderCents: 0,
    timesUsed: 0,
    createdAt: '2026-12-08T12:00:00.000Z',
  };
  const api = await startApi(t, fakeStore({ find: () => snapshot, redeem: () => false }));
  const reply = await api.post('/api/coupons/SAVE10/apply', { cartTotal: '80.00' });
  assert.equal(reply.status, 422);
  assert.deepEqual(reply.body.error, { code: 'USAGE_LIMIT_REACHED', message: 'This coupon has no uses left.' });
});

test('an unexpected error is a 500 that hides the details', async (t) => {
  t.mock.method(console, 'error', () => {}); // keep the expected stack trace out of the test output
  const api = await startApi(t, fakeStore({ find: () => { throw new Error('disk failure at /var/lib/coupons.db'); } }));
  const reply = await api.get('/api/coupons/SAVE10');
  assert.equal(reply.status, 500);
  assert.deepEqual(reply.body, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
});

// A behaviour check, not proof of atomicity: inside one process the apply
// path has no await between reading and redeeming, so requests cannot
// interleave. The race itself is covered by the test above and by the
// two-connection test in store.test.ts.
test('20 parallel checkouts on a coupon with 5 uses: exactly 5 get it', async (t) => {
  const api = await startApi(t);
  await api.post('/api/coupons', { ...SAVE10, usageLimit: 5 });

  const replies = await Promise.all(
    Array.from({ length: 20 }, () => api.post('/api/coupons/SAVE10/apply', { cartTotal: '80.00' })),
  );

  const statuses = replies.map((reply) => reply.status);
  assert.equal(statuses.filter((status) => status === 200).length, 5);
  assert.equal(statuses.filter((status) => status === 422).length, 15);
  assert.equal((await api.get('/api/coupons/SAVE10')).body.timesUsed, 5);
});

test('GET / serves the page', async (t) => {
  const api = await startApi(t);
  const response = await fetch(api.base + '/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(await response.text(), /<h1>Coupon Engine<\/h1>/);
});
