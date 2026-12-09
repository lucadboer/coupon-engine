# AGENTS.md

Notes for coding agents working on this repo. README.md explains what the service does and why; this file is about how to change it safely.

## Commands

- `npm install`: dev dependencies only (TypeScript and `@types/node`). The server has no runtime dependencies; don't add one without a strong reason.
- `npm start`: runs `src/server.ts` on port 3000. Env vars: `PORT`, `DB_PATH` (default `coupons.db`).
- `npm test`: every `test/*.test.ts` with `node:test`.
- `npm run typecheck`: `tsc` with `noEmit`.
- One group of tests: `node --disable-warning=ExperimentalWarning --test --test-name-pattern="worked example" "test/*.test.ts"`

Both `npm test` and `npm run typecheck` must pass before a commit. Node 24.11 or newer (`engine-strict` in `.npmrc`). Use npm.

## Layout

- `src/money.ts`: decimal strings like `"80.00"` to integer cents and back.
- `src/coupon.ts`: types and pure rules (`normalizeCode`, `computeDiscount`, `statusOf`, `evaluate`). No I/O.
- `src/validation.ts`: request bodies. Reports every bad field at once and rejects fields not in `CREATE_FIELDS` / `APPLY_FIELDS`.
- `src/store.ts`: SQLite through `node:sqlite`. Schema, the `Store` type (`insert`, `find`, `redeem`, `close`) and `openStore(path)`; tests use `openStore(':memory:')`.
- `src/app.ts`: routes and handlers on `node:http`. `createApp(store, now)` takes the store and the clock, so tests inject both.
- `src/server.ts`: entry point. Opens the database file, uses the real clock, listens.
- `public/index.html`: the page. Plain JavaScript, no build.
- `test/`: one file per module, except that `api.test.ts` covers `src/app.ts` and `src/server.ts` has no tests. `api.test.ts` starts a real server on a random port with an in-memory store; its `fakeStore` covers branches a real store can't reach.

## TypeScript

Node runs the `.ts` files directly (type stripping), so there is no build step. That means:

- Import local files with the `.ts` extension.
- Use `import type` for imports that are only types.
- No enums, namespaces, parameter properties or other syntax that can't just be erased (`erasableSyntaxOnly` in `tsconfig.json`).

## Rules that must not break

- Money is integer cents inside. Money fields in the API (`amountOff`, `minOrderValue`, `cartTotal`) are strings, and a JSON number is refused. `percentOff` and `usageLimit` are JSON integers.
- `null` counts as absent for `percentOff`, `amountOff`, `usageLimit` and `minOrderValue` on create, the same way lookups return them. New optional fields should work the same way.
- Percent discount is `Math.floor(cart * percent / 100)`. Every discount is capped at the cart total, so a total is never negative.
- Expiry is inclusive and compared as UTC `YYYY-MM-DD` strings. `evaluate` and `statusOf` take a `Date`, never a date string.
- Codes are validated before upper-casing (`normalizeCode`) and stored upper case.
- Apply checks expired, then usage limit, then minimum order, then calls `store.redeem`. That is the only write: one conditional `UPDATE`. If it returns false, the answer is `USAGE_LIMIT_REACHED`. Any new rule that can change between read and write has to go into that `WHERE` too.
- Errors are thrown as `ApiError(status, code, message, details?)` (private to `src/app.ts`) and sent as `{"error": {"code", "message"}}`, plus `details` (a list of `{field, message}`) only on a 400 `VALIDATION_ERROR`. A coupon that doesn't apply to the cart is a 422. Anything that isn't an `ApiError` becomes a 500 with a generic message.
- The clock is injected (`now: () => Date`). Don't call `new Date()` for the current time in `src/coupon.ts` or `src/app.ts`.

## Adding a field to a coupon

1. `src/coupon.ts`: the `Coupon` type and, if it is a rule, `statusOf` / `evaluate`.
2. `src/validation.ts`: parse it and add it to `CREATE_FIELDS`, otherwise the request is rejected as an unknown field.
3. `src/store.ts`: the column in `SCHEMA`, the `CouponRow` type, the `INSERT` (column list, placeholders and the `run(...)` arguments, in the same order) and `toCoupon`. There are no migrations, and `CREATE TABLE IF NOT EXISTS` leaves an old file untouched, so delete your local `coupons.db` after a schema change.
4. `src/app.ts`: `toView`, so lookups return it. `public/index.html`: the create form builds the request body by hand, so add the input there (required if the field is required) and show the field in the lookup result.
5. Tests: the `coupon()` helper in `test/coupon.test.ts`, `newCoupon()` in `test/store.test.ts` and the `snapshot` coupon in `test/api.test.ts`. The API tests compare whole response bodies with `deepEqual`, so every expected body needs the new field. Then add validation, store round trip and API cases.
6. README.md: the API examples, and "Decisions" if the behaviour is a choice a reviewer should know about.

## Conventions

- English for code, comments, commits and docs.
- Small commits with an imperative subject, for example "Cap percentage discounts at the cart total too".
