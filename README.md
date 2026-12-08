# Coupon Engine

A small coupon service with a minimal web page. You create coupons, apply them to a cart total and look up their current state.

## How to run

You need Node.js 24.11 or newer. The current LTS (26) works. Check with `node --version`; if it's older, install the LTS from https://nodejs.org. The commands assume a Unix shell (macOS, Linux, or Git Bash or WSL on Windows).

```bash
git clone https://github.com/lucadboer/coupon-engine.git
cd coupon-engine
npm install
npm start
```

Open http://localhost:3000. Coupons are saved in `coupons.db` in the project folder; delete it to start over. Use `PORT=4000 npm start` if port 3000 is taken.

`npm install` only brings TypeScript and Node's type definitions, for `npm run typecheck`. The server has no dependencies.

Tests and type check:

```bash
npm test
npm run typecheck
```

### Example requests

Create a coupon:

```bash
curl -s -X POST localhost:3000/api/coupons \
  -H 'Content-Type: application/json' \
  -d '{"code": "SAVE10", "percentOff": 10, "expiresOn": "2027-06-30", "minOrderValue": "50.00", "usageLimit": 100}'
```

```json
{"code":"SAVE10","percentOff":10,"amountOff":null,"expiresOn":"2027-06-30","usageLimit":100,"minOrderValue":"50.00","timesUsed":0,"status":"active","createdAt":"2026-12-08T20:00:00.000Z"}
```

A fixed discount uses `"amountOff": "10.00"` instead of `percentOff`. `usageLimit` and `minOrderValue` are optional.

Apply it to a cart:

```bash
curl -s -X POST localhost:3000/api/coupons/SAVE10/apply \
  -H 'Content-Type: application/json' \
  -d '{"cartTotal": "80.00"}'
```

```json
{"code":"SAVE10","cartTotal":"80.00","discount":"8.00","total":"72.00"}
```

With `"cartTotal": "49.99"` you get a 422:

```json
{"error":{"code":"MIN_ORDER_NOT_MET","message":"This coupon needs a cart total of at least 50.00."}}
```

Look it up:

```bash
curl -s localhost:3000/api/coupons/SAVE10
```

```json
{"code":"SAVE10","percentOff":10,"amountOff":null,"expiresOn":"2027-06-30","usageLimit":100,"minOrderValue":"50.00","timesUsed":1,"status":"active","createdAt":"2026-12-08T20:00:00.000Z"}
```

`status` is `active`, `expired` or `exhausted` (no uses left).

| Status | Error code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` | Bad input. `details` lists every bad field. |
| 404 | `COUPON_NOT_FOUND`, `NOT_FOUND` | Unknown coupon or route |
| 409 | `COUPON_ALREADY_EXISTS` | The code is taken, in upper or lower case |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 10 KB |
| 422 | `COUPON_EXPIRED`, `USAGE_LIMIT_REACHED`, `MIN_ORDER_NOT_MET` | The coupon doesn't apply to this cart |
| 500 | `INTERNAL_ERROR` | A bug. Details go to the server log, not the response |

## Decisions

**Persistence: SQLite, through `node:sqlite`.** It ships with Node, so there's nothing to install or compile. Coupons survive a restart, and the usage limit is guarded by one SQL statement that would work the same on Postgres. I rejected in-memory (data is lost on restart, and "Node is single threaded" stops being a concurrency argument with two processes), a JSON file (I'd be writing my own locking), `better-sqlite3` (native addon, can fail to build on a clean laptop) and Postgres (needs Docker or an install).

**Coupon codes.** 3 to 32 ASCII letters, digits, `-` or `_`, starting with a letter or digit. Not case sensitive: I trim and upper-case, so `save10` and ` SAVE10 ` are the same coupon. People type codes from emails on their phones, so case and stray spaces shouldn't matter. ASCII only, to avoid look-alike Unicode characters. The code is the primary key, so the insert itself refuses a duplicate.

**Money.** Amounts are strings like `"80.00"` in the API (`"80"` and `"80.5"` work too) and integer cents inside. A JSON number like `49.99` is a float, so I refuse it instead of guessing what it meant. One currency, two decimals, up to 999999999.99. A cart total of 0.00 is refused, since there's nothing to discount and it would only burn a use.

**Rounding.** The discount is rounded down to the cent, then subtracted. The SAVE15 example forces it: 15% of 33.33 is 4.9995. Rounding half up gives 28.33, rounding the discount down gives 28.34. It also means a merchant never gives away a fraction of a cent. A fixed discount larger than the cart brings the total to 0.00, never below.

**Percentages** are whole numbers from 1 to 100. No example needs 12.5%.

**Expiry.** `expiresOn` is a date and it's inclusive: the coupon works for that whole day (the SPRING example). The day is in UTC, for everyone. That's simple and doesn't depend on where the server runs. The cost is that for a merchant in São Paulo the coupon ends at 21:00 local time. The right answer is the merchant's time zone, see Production. A past expiry date is allowed on create; expiry is only enforced on apply.

**Applying a coupon uses it.** A successful apply counts as one use, a rejected one counts nothing. Apply is the only one of the three operations that can move the counter, so that's where the limit is enforced. Downsides: a retry after a timeout counts twice, and a payment that fails after apply loses a use. See What I didn't build.

**Usage limit and minimum order are optional.** The examples say "none" for the minimum and never mention a limit. Missing or `null` means no minimum and no limit. The minimum is inclusive and is checked against the cart total before the discount: SAVE10 accepts 50.00 (the shopper pays 45.00) and refuses 49.99.

**Usage limit under concurrency.** The check and the increment are one statement:

```sql
UPDATE coupons SET times_used = times_used + 1
WHERE code = ? AND (usage_limit IS NULL OR times_used < usage_limit)
```

If it changes no row, the coupon is used up. Two checkouts racing for the last use can't both get it, even from two processes, because SQLite runs one write at a time and re-checks the `WHERE`. Inside one Node process the synchronous driver already serializes requests, so one test uses two connections on the same file and another fakes a lost race. A table `CHECK` also refuses `times_used` above the limit.

**Order of checks on apply.** Expired, then used up, then minimum order. There's no point telling a shopper to add items for a coupon that's already dead. The redeem is the last step and the only write.

**Validation.** Every bad field is reported at once. Unknown fields are rejected, so a typo like `usage_limit` can't create an unlimited coupon. A code that isn't even valid gets a 404 on lookup and apply, since it can't exist.

**Errors.** One JSON shape for every error: `{"error": {"code", "message", "details"}}`. Business rejections are 422. I rejected `200` with `"applied": false`, since it hides failures from any HTTP client.

**No runtime dependencies.** `node:http`, `node:sqlite` and `node:test` are enough for three API routes, and I can explain every line. Node runs the TypeScript directly (type stripping), so there's no build step.

## What I didn't build

- **Idempotent apply.** A client that retries after a timeout uses the coupon twice. The fix is a redemptions table keyed by checkout session or order id. There's no checkout here to give me that key, and making one up would be a fake guarantee.
- **Preview, reserve and confirm.** Apply redeems right away, so a failed payment loses a use. With no payment step in this project there's nothing to confirm against.
- **Editing, deactivating or deleting coupons.** Not in the three operations. Once a field can change, every rule that reads it also has to move into the guarded `UPDATE`.
- **Auth and rate limiting.** Anyone can create coupons and guess codes. On a local demo that's fine; in production create is an admin action and apply is a brute force target.
- **Per-customer limits, start dates, stacking, discount caps, product-specific coupons.** Not asked. Start dates and discount caps are a check in `evaluate()` plus a column. The others are bigger: per-customer limits need the redemptions table from Production, stacking needs several codes redeemed in one transaction, and product-specific coupons need the cart's lines, not just its total.
- **Listing coupons.** Lookup is by code only.
- **Frontend tests.** The page is a thin `fetch` wrapper. The API tests cover the behaviour.

## Production

What I'd change if this served real checkouts:

- Postgres or MySQL instead of a SQLite file, behind several stateless app instances. The conditional `UPDATE` stays exactly the same. An async driver with a pool, too: today a locked database blocks the whole process for up to 5 seconds.
- A redemptions table (coupon, unique order or session id, customer, amounts, time). It gives idempotent retries, an audit trail, refunds that give the use back and per-customer limits.
- Two-phase redemption: preview is read-only, a use is reserved when payment starts (with a timeout) and confirmed or released by the payment result.
- One very popular code on a big launch turns one row into a write hotspot. I'd keep the atomic guard but hand out uses from Redis or split counters, and reconcile them.
- Cache coupon definitions, never the counter.
- Rate limit apply per session and IP. Show the shopper a generic "invalid coupon" so codes can't be enumerated, and log the exact reason.
- Expiry in the merchant's time zone, start dates, and a currency per coupon with the right number of decimals.
- Auth and an audit log on create.
- Require `Content-Type: application/json`, so a random web page can't POST to the API from a visitor's browser.
- Real migrations instead of `CREATE TABLE IF NOT EXISTS`.

## AI usage

I built this with Claude Code. I set the constraints: TypeScript, as few dependencies as possible, newest stable Node and packages, and code simple enough to explain line by line. Claude Fable wrote the design and reviewed each stage. Claude Opus wrote the code and the tests. The reviews attacked a running server, ran a real race with three processes on one database file and used mutation testing (break the code on purpose, see if a test fails). Each fix went in as its own commit. The agents work fast, so the commits are minutes apart, but they are in the order the work happened.

Places where the AI's output was wrong or not good enough:

1. **Expiry could break silently.** `evaluate()` took today's date as a plain `"YYYY-MM-DD"` string and compared it with `>`. Pass it a full timestamp, an easy mistake when extending the code, and every coupon expires on its last day with no error, because the longer string compares greater. Now it takes a `Date` and works out the UTC day itself. Fixed in [34d1364](https://github.com/lucadboer/coupon-engine/commit/34d1364).
2. **A body over 10 KB broke the connection.** The first version threw as soon as the body passed the limit and left the rest unread. The 413 went out, but the next request on the same keep-alive connection hung and failed. Now the body is read to the end and only the first 10 KB are kept. Fixed in [75fd998](https://github.com/lucadboer/coupon-engine/commit/75fd998).
3. **Tests that passed for the wrong reason.** The worked examples test only checked the total, so `evaluate()` could return any discount and stay green ([f7b761c](https://github.com/lucadboer/coupon-engine/commit/f7b761c)). The "20 parallel checkouts" test could never reach the branch where the redeem loses the race, because one process doesn't interleave there; ignoring the redeem result still passed every test. A fake store now forces that branch ([53d52c6](https://github.com/lucadboer/coupon-engine/commit/53d52c6)).

Also fixed after review: percentage discounts weren't capped at the cart total ([aa5249e](https://github.com/lucadboer/coupon-engine/commit/aa5249e)), `new URL()` turned a request for `//[` into a 500 ([36849c8](https://github.com/lucadboer/coupon-engine/commit/36849c8)), and clicking "Fixed amount" in the form selected Percentage ([1e3c01d](https://github.com/lucadboer/coupon-engine/commit/1e3c01d)).
