# Coupon Engine

A small coupon service with a simple web page. You can create coupons, apply them to a cart total and look up their current state, including how many times each one has been used.

## How to run

You need Node.js 24.11 or newer. The current LTS (26) works. Run `node --version` to check, and if it's older, get the LTS from https://nodejs.org. The commands below are for a Unix shell (macOS, Linux, or Git Bash or WSL on Windows).

```bash
git clone https://github.com/lucadboer/coupon-engine.git
cd coupon-engine
npm install
npm start
```

Then open http://localhost:3000. If port 3000 is busy, run `PORT=4000 npm start` instead.

Coupons are saved in a `coupons.db` file in the project folder. Delete it if you want to start from zero.

The server itself has no dependencies. `npm install` only brings TypeScript and Node's type definitions, which `npm run typecheck` uses.

To run the tests and the type check:

```bash
npm test
npm run typecheck
```

### Trying the API

Create a coupon:

```bash
curl -s -X POST localhost:3000/api/coupons \
  -H 'Content-Type: application/json' \
  -d '{"code": "SAVE10", "percentOff": 10, "expiresOn": "2027-06-30", "minOrderValue": "50.00", "usageLimit": 100}'
```

```json
{"code":"SAVE10","percentOff":10,"amountOff":null,"expiresOn":"2027-06-30","usageLimit":100,"minOrderValue":"50.00","timesUsed":0,"status":"active","createdAt":"2026-12-08T20:00:00.000Z"}
```

For a fixed discount, send `"amountOff": "10.00"` instead of `percentOff`. `usageLimit` and `minOrderValue` are optional.

Apply it to a cart:

```bash
curl -s -X POST localhost:3000/api/coupons/SAVE10/apply \
  -H 'Content-Type: application/json' \
  -d '{"cartTotal": "80.00"}'
```

```json
{"code":"SAVE10","cartTotal":"80.00","discount":"8.00","total":"72.00"}
```

With `"cartTotal": "49.99"` the cart is below the minimum, so you get a 422:

```json
{"error":{"code":"MIN_ORDER_NOT_MET","message":"This coupon needs a cart total of at least 50.00."}}
```

Look the coupon up:

```bash
curl -s localhost:3000/api/coupons/SAVE10
```

```json
{"code":"SAVE10","percentOff":10,"amountOff":null,"expiresOn":"2027-06-30","usageLimit":100,"minOrderValue":"50.00","timesUsed":1,"status":"active","createdAt":"2026-12-08T20:00:00.000Z"}
```

`timesUsed` went up after the apply. `status` is `active`, `expired` or `exhausted` (no uses left).

Every error has the same shape. These are the ones you can get:

| Status | Error code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` | Bad input. `details` lists every bad field. |
| 404 | `COUPON_NOT_FOUND`, `NOT_FOUND` | Unknown coupon or route |
| 409 | `COUPON_ALREADY_EXISTS` | The code is taken, in upper or lower case |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 10 KB |
| 422 | `COUPON_EXPIRED`, `USAGE_LIMIT_REACHED`, `MIN_ORDER_NOT_MET` | The coupon doesn't apply to this cart |
| 500 | `INTERNAL_ERROR` | A bug. Details go to the server log, not the response |

## Decisions

The brief leaves some things open. This is what I picked and why.

**Storage: SQLite, through `node:sqlite`.** It comes with Node, so there's nothing extra to install or compile. Coupons survive a restart, and the usage limit is protected by one SQL statement that would work the same on Postgres. I didn't go with in-memory (everything is lost on restart, and "Node is single threaded" stops helping once you run two processes), a JSON file (I'd have to write my own locking), `better-sqlite3` (a native addon that can fail to build on a fresh laptop) or Postgres (needs Docker or an install just to try the project).

**Coupon codes.** 3 to 32 ASCII letters, digits, `-` or `_`, starting with a letter or a digit. Codes are not case sensitive: I trim spaces and convert to upper case, so `save10` and ` SAVE10 ` are the same coupon. People copy codes from emails on their phones, and a capital letter or an extra space shouldn't break the checkout. ASCII only, so nobody can make a code with a Unicode character that looks like a different one. The code is the primary key, so the database itself refuses a duplicate.

**Money.** In the API, amounts are strings like `"80.00"` (`"80"` and `"80.5"` work too). Inside, everything is integer cents, so an amount is never a float like 49.99. A JSON number like `49.99` is refused, because it's already a float and I'd rather not guess what it meant. One currency, two decimals, up to 999999999.99. A cart total of 0.00 is refused too, since there's nothing to discount and it would only waste one use.

**Rounding.** The discount is rounded down to the cent, then subtracted from the cart. The SAVE15 example decides this one: 15% of 33.33 is 4.9995. Rounding to the nearest cent gives a total of 28.33, rounding the discount down gives 28.34, which is the expected result. It also means the shop never gives away a fraction of a cent. If a fixed discount is bigger than the cart, the total is 0.00 and never negative (TENOFF on 8.00).

**Percentages** are whole numbers from 1 to 100. None of the examples needs something like 12.5%.

**Expiry.** `expiresOn` is a date, and the coupon works for that whole day (the SPRING example). I use the UTC day for everyone. It's simple and doesn't depend on where the server runs. The downside is that for a shop in São Paulo the coupon stops at 21:00 local time. The real fix is the shop's time zone, see Production. You can create a coupon with a date in the past; it just gets rejected when someone tries to use it.

**Applying a coupon uses it.** A successful apply counts as one use, a rejected one counts nothing. Apply is the only operation that changes the counter, so that's where the limit is enforced. Downsides: a client that retries after a timeout uses the coupon twice, and a payment that fails after the apply loses that use. More on this in What I didn't build.

**Usage limit and minimum order are optional.** The examples say "none" for the minimum and never give a limit, so if they're missing or `null` there's no minimum and no limit. A cart exactly at the minimum is accepted, and the minimum is compared with the cart total before the discount: SAVE10 accepts 50.00 (the customer pays 45.00) and refuses 49.99.

**Usage limit when two checkouts happen at once.** The check and the increment are one statement:

```sql
UPDATE coupons SET times_used = times_used + 1
WHERE code = ? AND (usage_limit IS NULL OR times_used < usage_limit)
```

If it changes no row, the coupon is used up. Two checkouts racing for the last use can't both get it, even from two different processes, because SQLite runs one write at a time, so the second one sees the updated counter and its `WHERE` no longer matches. Inside one Node process the synchronous driver already handles requests one after the other, so one test uses two connections on the same file and another one fakes a lost race. A `CHECK` on the table also stops `times_used` from going over the limit.

**Order of checks on apply.** Expired first, then used up, then minimum order. There's no point telling someone to add items to the cart for a coupon that's already dead. Using the coupon is the last step and the only write.

**Validation.** All bad fields are reported at once. Unknown fields are rejected, so a typo like `usage_limit` can't create a coupon without a limit by accident. A code that isn't even valid gets a 404 on lookup and apply, since it can't exist.

**Errors.** Every error has the same JSON shape: `{"error": {"code", "message", "details"}}`. When a coupon doesn't apply to the cart, it's a 422. I didn't want to return `200` with `"applied": false`, because then any HTTP client thinks it worked.

**No runtime dependencies.** `node:http`, `node:sqlite` and `node:test` are enough for three API routes and a page, and it keeps the code small enough to explain every line. Node runs the TypeScript directly (type stripping), so there's no build step.

## What I didn't build

- **Safe retries on apply.** A client that retries after a timeout uses the coupon twice. The fix is a redemptions table keyed by checkout session or order id. There's no checkout in this project to give me that id, and inventing one would be a fake guarantee.
- **Preview, reserve and confirm.** Apply uses the coupon right away, so a failed payment loses a use. There's no payment step here to confirm against.
- **Editing, deactivating or deleting coupons.** Not part of the three operations. Also, once a field can change, every rule that reads it has to move into the guarded `UPDATE`.
- **Auth and rate limiting.** Anyone can create coupons and guess codes. That's fine for a local demo. In production, create is an admin action and apply is a target for brute force.
- **Per-customer limits, start dates, stacking, discount caps, product-specific coupons.** Not asked. Start dates and discount caps are a check in `evaluate()` plus a column. The others are bigger: per-customer limits need the redemptions table from Production, stacking needs several codes used in one transaction, and product-specific coupons need the items in the cart, not just its total.
- **Listing coupons.** You look them up by code only.
- **Frontend tests.** The page is a thin wrapper around `fetch`, and the API tests cover the behaviour.

## Production

If this were handling real checkouts, I'd change these things:

- Postgres or MySQL instead of a SQLite file, with several stateless app instances. The conditional `UPDATE` stays exactly the same. Also an async driver with a connection pool, because today a locked database can block the whole process for up to 5 seconds.
- A redemptions table (coupon, unique order or session id, customer, amounts, time). It gives safe retries, an audit trail, refunds that give the use back, and per-customer limits.
- Redemption in two steps: preview changes nothing, a use is reserved when the payment starts (with a timeout), and the payment result confirms or releases it.
- One very popular code during a big launch turns one row into a write hotspot. I'd keep the atomic check but hand out uses from Redis or split counters, and reconcile them later.
- Cache coupon definitions, but never the counter.
- Rate limit apply per session and IP. Show the customer a generic "invalid coupon" so codes can't be guessed one by one, and log the real reason.
- Expiry in the shop's time zone, start dates, and a currency per coupon with the right number of decimals.
- Auth and an audit log on create.
- Require `Content-Type: application/json`, so a random website can't POST to the API from a visitor's browser.
- Real migrations instead of `CREATE TABLE IF NOT EXISTS`.

## AI usage

I built this with Claude Code. I set the rules: TypeScript, as few dependencies as possible, the newest stable Node and packages, and code simple enough to explain line by line. Claude Fable wrote the design and reviewed each step. Claude Opus wrote the code and the tests. The reviews attacked a running server, ran a real race with three processes on the same database file, and used mutation testing (break the code on purpose and see if a test fails). Each fix went in as its own commit. Agents are fast, so the commits are only minutes apart, but they are in the order the work happened. If you want to extend the project with an AI agent, `AGENTS.md` has the commands, the layout and the rules that must not break.

Places where the AI's output was wrong or not good enough:

1. **Expiry could break without any error.** `evaluate()` took today's date as a plain `"YYYY-MM-DD"` string and compared it with `>`. If you passed it a full timestamp, which is an easy mistake when extending the code, every coupon would expire on its last day with no error, because the longer string compares greater. Now it takes a `Date` and works out the UTC day itself. Fixed in [34d1364](https://github.com/lucadboer/coupon-engine/commit/34d1364).
2. **A body over 10 KB broke the connection.** The first version stopped reading as soon as the body passed the limit. The 413 went out, but the next request on the same keep-alive connection hung and failed. Now the body is read to the end and only the first 10 KB are kept. Fixed in [75fd998](https://github.com/lucadboer/coupon-engine/commit/75fd998).
3. **Tests that passed for the wrong reason.** The worked examples test only checked the total, so `evaluate()` could return any discount and the test stayed green ([f7b761c](https://github.com/lucadboer/coupon-engine/commit/f7b761c)). The "20 parallel checkouts" test could never reach the branch where the redeem loses the race, because a single process doesn't interleave there, and ignoring the redeem result still passed every test. A fake store now forces that branch ([53d52c6](https://github.com/lucadboer/coupon-engine/commit/53d52c6)).

Other things fixed after review: percentage discounts weren't capped at the cart total ([aa5249e](https://github.com/lucadboer/coupon-engine/commit/aa5249e)), `new URL()` turned a request for `//[` into a 500 ([36849c8](https://github.com/lucadboer/coupon-engine/commit/36849c8)), and clicking "Fixed amount" in the form selected Percentage ([1e3c01d](https://github.com/lucadboer/coupon-engine/commit/1e3c01d)).
