import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { openStore } from '../src/store.ts';

// JSON bodies are checked field by field, so `any` keeps the tests short.
type Reply = { status: number; body: any };

/**
 * Starts the real HTTP server on a free port, with an in-memory database
 * and a clock the test controls. It is shut down when the test ends.
 */
async function startApi(t: TestContext) {
  let now = new Date('2026-12-08T12:00:00Z');
  const store = openStore(':memory:');
  const server = createServer(createApp(store, () => now));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call(method: string, path: string, body?: unknown): Promise<Reply> {
    // A string body is sent as is, to test broken JSON.
    const payload = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(base + path, { method, body: payload, headers: { 'Content-Type': 'application/json' } });
    return { status: response.status, body: await response.json() };
  }

  return {
    post: (path: string, body: unknown) => call('POST', path, body),
    get: (path: string) => call('GET', path),
    setNow: (iso: string) => {
      now = new Date(iso);
    },
  };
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

test('unknown routes and methods are a 404', async (t) => {
  const api = await startApi(t);
  for (const reply of [await api.get('/api/nothing'), await api.get('/api/coupons'), await api.post('/api/coupons/SAVE10', {})]) {
    assert.equal(reply.status, 404);
    assert.equal(reply.body.error.code, 'NOT_FOUND');
  }
});
