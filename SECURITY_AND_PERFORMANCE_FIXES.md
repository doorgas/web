# Security and performance fixes

This document lists every fix made to the storefront (`doorgas/web`) and, for
each one, what to look for in the admin panel repository. The admin panel was
not available when this work was done, so the admin-panel items are a checklist
to verify, not confirmed findings.

Sections:

1. [Urgent actions outside the code](#1-urgent-actions-outside-the-code)
2. [What the two apps share](#2-what-the-two-apps-share)
3. [Security fixes](#3-security-fixes)
4. [Performance fixes](#4-performance-fixes)
5. [Reusable building blocks](#5-reusable-building-blocks)
6. [Admin panel checklist](#6-admin-panel-checklist)
7. [How the fixes were verified](#7-how-the-fixes-were-verified)

---

## 1. Urgent actions outside the code

| # | Action | Why |
|---|--------|-----|
| 1 | Rotate the MySQL password and update it in **both** deployments | Three docs in this public repository contained the live host, user and password. They are replaced by placeholders now but remain in the git history. |
| 2 | Review the database for changes you do not recognise (new `approved` users, edited prices or points, admin users) | The credentials were readable by anyone. |
| 3 | Treat secrets stored in the database as exposed: licence keys, magic-link tokens, admin password hashes | Same reason. Reset admin passwords. |
| 4 | Rotate the Agora App Certificate | It was hard-coded in `src/app/api/chat/agora-token/route.ts` (deleted, still in history). |
| 5 | Set a new `NEXTAUTH_SECRET` | Old sessions are rejected anyway; a new secret makes that certain. |
| 6 | Apply `sql/add-performance-indexes.sql` once to the shared database | The storefront does not create indexes itself. |
| 7 | Check `loyalty_points_history` for rows with source `manual_test` | A test endpoint that awarded points was publicly reachable. |
| 8 | Search the admin repository and its history for the same leaks | See the checklist in section 6. |

---

## 2. What the two apps share

Changes in one app can break the other at these points.

### 2.1 Database

Both apps use the same MySQL database.

- **`verification_tokens`** is now also used for bookkeeping. Do not read codes
  from it and do not delete rows you did not create.

  | `identifier` | `token` | `otp` | Meaning |
  |---|---|---|---|
  | e-mail or `+phone` (non-ASCII addresses: `otp-id:<sha256>`) | bcrypt of link token | bcrypt of 6-digit code | pending sign-in code |
  | `otp-attempts:<sha256>` | attempts used | `otp-attempts` | attempt counter |
  | `login-ticket:<userId>` | sha256 of ticket | `login-ticket` | single-use login ticket, 2 minutes |
  | `budget:<sha256>` | uses | `rate-budget` | rate-limit counter |

  Codes are stored hashed. An admin screen that showed a customer's code can no
  longer do so.

- **`user.status`** (`pending`, `approved`, suspended values) is re-checked by
  the storefront at most every 30 seconds. A status change in the admin panel
  takes effect within that time, without the customer signing out.
- **`user.email`** for phone sign-ups is a placeholder:
  `<+phone>@phone.placeholder`. Never send mail to that domain. The same
  placeholder is stored in `orders.email` for those customers.
- **`orders.phone`, billing and shipping names** are the contact details typed
  at checkout. They can differ from the account's values.
- **`orders.email`** is always the account's address, never typed input.
- **Loyalty settings** (`points_earning_rate`, `points_redemption_value`,
  `points_expiry_months`, `points_max_redemption_percent`,
  `points_redemption_minimum`): a stored `0`, an empty value or a non-number
  means "use the default". To switch the programme off, set
  `loyalty_enabled` to anything other than `true`.
- **Public branding settings** are only served when `is_active` is set.
- **Dates**: datetime columns are written and read as UTC through the query
  builder. Do not mix in `NOW()` or raw `Date` values inside raw SQL.
- **Indexes**: the 19 indexes in `sql/add-performance-indexes.sql` exist only
  in the database and in the storefront's `src/lib/schema.ts`. If the admin
  panel runs `drizzle-kit push` with a schema that lacks them, they are
  dropped. Add them to the admin schema or stop using `push`.

### 2.2 Admin panel calls the storefront

`GET /api/admin/users` on the storefront. The request format was not changed.

- Header `x-timestamp`: sender's clock in epoch milliseconds, at most 5 minutes
  off.
- Header `x-signature`: hex HMAC-SHA256 with `ADMIN_API_SECRET` over
  `${timestamp}:${pathname}:${search}:` (empty body).
- Query: `limit` (1–200, default 50), `cursor` (last user id of the previous
  page), `q` (matched literally against the e-mail, at most 100 characters),
  `updated_since` (date).
- Changed: without `ADMIN_API_SECRET` the endpoint answers 503 instead of
  working unauthenticated; malformed values answer 400; the signature is
  compared in constant time.

### 2.3 Storefront calls the admin panel

Base URL: `ADMIN_PANEL_URL` (falls back to `NEXT_PUBLIC_ADMIN_PANEL_URL`, then
to the built-in default host). All calls have an 8 second timeout.

| Admin endpoint | Sent | Used for |
|---|---|---|
| `POST /api/saas/check-by-domain` | `{ domain }` | licence state of this storefront's domain |
| `POST /api/saas/check-domain` | `{ domain }` | whether the domain is registered |
| `POST /api/saas/verify-license` | licence key and domain | licence setup |
| `GET /api/saas/test` | – | reachability check |

These endpoints answer without authentication. The storefront now caches,
rate-limits and no longer mirrors their raw answers, but anyone can still call
the admin panel directly. See section 6.

---

## 3. Security fixes

### 3.1 Route protection never ran

- **Problem**: `middleware.ts` was in the repository root. The app uses `src/`,
  so Next.js never loaded it. Every page and API route was open to anonymous
  visitors.
- **Fix**: moved to `src/middleware.ts`. Everything requires a valid session
  except an explicit list (sign-in pages, licence setup, the endpoints those
  need, `/api/auth/*`, `/api/license/*`, `/api/admin/*` which has its own
  signature check). APIs answer 401 JSON, pages redirect to `/register`.
- **How to confirm it runs**: `next build` must list a "Middleware" line.

### 3.2 Sign-in needed only an e-mail address

- **Problem**: the credentials provider signed in whoever knew a customer's
  e-mail address. The verification code was checked in the browser flow only.
- **Fix** (`src/lib/otp.ts`, `src/lib/auth-flow.ts`, `src/lib/auth.ts`):
  - verifying a code or link returns a single-use login ticket; the credentials
    provider accepts only that ticket;
  - codes: 6 digits, bcrypt-hashed, 15 minutes, 5 attempts, counted before the
    comparison so parallel guesses cannot exceed the limit;
  - sending: 60 second cool-down, 6 codes per recipient per hour, per-IP
    limits, hourly overall caps (`EMAIL_OTP_MAX_PER_HOUR`, `SMS_MAX_PER_HOUR`),
    optional `SMS_ALLOWED_COUNTRY_CODES`;
  - the emailed link needs a click on "Continue" (a `GET` no longer signs in,
    so mail scanners cannot use the link up);
  - accounts and codes are matched by exact address. The database collation
    treats `o` and `ö` as equal, so look-alike addresses are compared again in
    code.

### 3.3 Sessions

- **Problem**: sessions carried no user id check and were never re-validated. A
  suspended or deleted account kept working until the token expired.
- **Fix**: the token carries `id`, a session version (`src/lib/session-version.ts`)
  and the sign-in method. The account is re-read at most every 30 seconds.
  Tokens from before the change are rejected, so everyone signs in once.

### 3.4 APIs trusted ids from the request

- **Problem**: routes used `?userId=`, `driverId` or ids in the body to decide
  whose data to return or change. Any signed-in user (and, because of 3.1, any
  visitor) could read other people's orders, chats, points and profile, mark
  orders delivered, or act as a driver.
- **Fix**: every handler starts with `requireUser()` or `requireDriver()`
  (`src/lib/api-auth.ts`) and uses the id from the session. Ownership or
  membership is checked for orders, conversations, messages, calls and call
  rooms. Inactive drivers are refused.

### 3.5 Checkout trusted prices and points from the browser

- **Problem**: the browser sent prices, totals, discounts and the number of
  points; the server stored them.
- **Fix** (`src/lib/order-service.ts`): the browser sends product, variant,
  quantity, fulfilment type and points to redeem. Prices, fees, tax, discounts
  and points are calculated from the database in one transaction. The total the
  customer saw is only compared; on a difference the order is refused and the
  new total shown. Points cannot be spent twice. Products with variants need a
  variant.

### 3.6 Order and loyalty rules

- Customers can only set their own order to `completed`, and only for pickup
  orders or deliveries already delivered.
- Pending points are released only when the order is delivered or paid.
- A driver marking an order delivered releases the points in the same
  transaction, once.
- Accepting an order is one conditional update: two drivers cannot both get it.
- A driver cannot accept or deliver an order they placed themselves.
- A driver taken off an order can read the chat but no longer write or call.

### 3.7 Test and debug endpoints

- **Deleted**: `/api/loyalty/test-award`, `/api/loyalty/init`, `/api/test/*`,
  `/api/debug/orders`, `/api/debug/products`, `/api/chat/cleanup`,
  `/api/chat/agora-token`, `/api/orders/[orderId]/chat`, `/test-driver-flow`.
- **Gated**: the remaining diagnostics answer 404 unless
  `ENABLE_DEBUG_TOOLS=true`.

### 3.8 Secrets in the repository

- Database credentials in `API_BASED_LICENSE_SUMMARY.md`, `DEBUGGING_STEPS.md`
  and `LICENSE_FIX_SUMMARY.md` replaced by placeholders.
- Hard-coded Agora certificate removed together with the unused Agora code.
- Hard-coded fallbacks for secrets removed; `env.example` lists every variable.

### 3.9 Input handling

- **SQL**: the mysql2 pool is created with `stringifyObjects: true`. Without
  it, a JSON body such as `{"id": {"email": 1}}` is expanded into SQL and can
  change the meaning of a query.
- **Validation**: ids, numbers, enums and text lengths are checked with the
  helpers in `src/lib/api-utils.ts` before use. `LIKE` wildcards in search
  terms are escaped.
- **HTML**: product descriptions are passed through DOMPurify before
  `dangerouslySetInnerHTML`.
- **Errors**: responses carry a generic message; details go to the server log.
- **Responses**: internal fields (cost price, other users' e-mail addresses)
  are no longer returned.

### 3.10 Profile

- The e-mail address cannot be changed in settings (it is the login).
- The phone number a session signed in with cannot be changed in settings.
- A Facebook sign-in is not linked automatically to an existing account with
  the same address.

### 3.11 Headers and configuration (`next.config.ts`)

`X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`,
`Permissions-Policy`, CSP `frame-ancestors 'none'; base-uri 'self';
object-src 'none'`, HSTS in production, `poweredByHeader: false`.

### 3.12 Dependencies

`npm audit`: 41 advisories (7 critical, 19 high) → 6 (0 critical, 1 high).

- Upgraded: `next` 15.5.31, `next-auth` 4.24.15, `drizzle-orm` 0.45.4,
  `mysql2` 3.27, `bcrypt` 6, `@auth/drizzle-adapter` 1.11.3.
- Removed (unused or replaced): `sib-api-v3-sdk` (replaced by a plain `fetch`
  to Brevo), `agora-rtc-sdk-ng`, `agora-rtm-sdk`, `bufferutil`,
  `utf-8-validate`, `zod`, `@tanstack/react-query`.
- Remaining: PostCSS bundled inside Next (needs Next 16) and the
  `drizzle-kit` / `esbuild` development chain (needs a major upgrade).

---

## 4. Performance fixes

- **Indexes**: 19 indexes on the columns used for filtering and joining
  (`sql/add-performance-indexes.sql`).
- **Connection pool**: one shared pool per server instance instead of one per
  module; size via `DB_POOL_SIZE` (default 5), optional `DB_SSL`.
- **Queries**: per-row queries replaced by batched ones (`IN (...)` or joins)
  in order history, driver orders, nearby orders, chat lists and checkout.
  Lists have an upper bound.
- **Caching**: settings and licence checks are cached in memory for a short
  time; catalogue responses send `Cache-Control` headers.
- **Polling**: licence checks every 60–120 seconds instead of every few
  seconds; the session is not refetched on every window focus.
- **Bundle**: the voice-call SDK and the map picker load on demand; unused
  packages and dead components removed; `console.log` stripped from production
  builds (errors and warnings stay).
- **External calls**: timeouts on calls to Brevo and the licence server, so a
  slow service cannot hold requests open.

---

## 5. Reusable building blocks

These files have no storefront-specific logic and can be copied.

| File | Purpose |
|---|---|
| `src/middleware.ts` | default-deny route gate with an explicit public list |
| `src/lib/api-auth.ts` | `requireUser()` / `requireDriver()` pattern; adapt to `requireAdmin()` |
| `src/lib/api-utils.ts` | body parsing and validation helpers, uniform error responses |
| `src/lib/otp.ts` | hashed codes, attempt counter, database-backed rate limits, login tickets |
| `src/lib/rate-limit.ts` | in-memory per-IP limiter |
| `src/lib/db.ts` | single pool with `stringifyObjects` |
| `src/lib/db-errors.ts` | duplicate-key and lock-contention detection |
| `src/lib/debug-tools.ts` | `ENABLE_DEBUG_TOOLS` switch |
| `next.config.ts` | security headers |

---

## 6. Admin panel checklist

### Secrets
- [ ] Search the code, docs and git history for the database host, user and
      password, API keys and certificates. Rotate whatever is found.
- [ ] No fallback values for secrets in code (`process.env.X || 'default'`).
- [ ] `ADMIN_API_SECRET` is set and identical in both deployments.

### Access control
- [ ] If the app has a `src/` directory, `middleware.ts` is inside it and the
      build output lists "Middleware".
- [ ] Every admin page and every API route checks an admin session on the
      server. Hiding a page in the UI is not a check.
- [ ] No route takes the acting admin's id or role from the request.
- [ ] Admin sign-in: passwords hashed with bcrypt, attempts rate-limited, no
      way to obtain a session with an e-mail address alone.
- [ ] Sessions are re-validated, so a removed admin loses access.
- [ ] Roles are enforced on the server for each action (users, prices, points,
      settings, drivers, licences).

### SaaS / licence API (`/api/saas/*`)
- [ ] The endpoints the storefront calls are public by design. Make sure they
      return only what the storefront needs: a status, never the full client
      record, contact e-mail or the licence key.
- [ ] Domain lookup uses an exact match, not a substring `LIKE`.
- [ ] Wrong key and unknown domain give the same answer, and requests are
      rate-limited, so the endpoint cannot be used to guess keys.
- [ ] Any endpoint that creates, changes or lists licences requires an admin
      session.

### Input handling
- [ ] mysql2 pool has `stringifyObjects: true`.
- [ ] Request values are validated before they reach a query; no string
      concatenation into SQL; `LIKE` terms escaped.
- [ ] File uploads: type and size checked, stored outside the web root or in
      object storage, served with a safe content type.
- [ ] Rich text (product descriptions) sanitised when saved or when rendered.
- [ ] Errors returned to the browser carry no stack traces or SQL.

### Test and debug code
- [ ] No test, seed, debug or "setup" routes reachable in production.

### Shared data (section 2)
- [ ] The admin schema contains the 19 indexes, or `drizzle-kit push` is not
      used against the shared database.
- [ ] Nothing reads codes from `verification_tokens` or clears the table.
- [ ] No mail is sent to `@phone.placeholder` addresses.
- [ ] Order status changes follow the same rules as the storefront: points are
      released only when the order is delivered or paid, and only once.
- [ ] Point adjustments and price edits are written in a transaction and
      logged with the acting admin.
- [ ] Loyalty settings: `0` means "default" on the storefront; the settings
      form should not offer `0` as a way to disable something.
- [ ] Calls to the storefront's `/api/admin/users` send the signature described
      in section 2.2 and a timestamp from a correct clock.

### Headers, dependencies, performance
- [ ] Security headers as in section 3.11.
- [ ] `npm audit` reviewed; Next.js, next-auth, drizzle-orm and mysql2 on the
      versions in section 3.12 or newer.
- [ ] One database pool per instance.
- [ ] List pages paginate in SQL (`LIMIT` / cursor) instead of loading all
      rows; no query inside a loop.
- [ ] Dashboard figures are computed with aggregate queries, not in memory.

---

## 7. How the fixes were verified

- Type-check, lint and production build pass.
- 187 automated checks against a local test database: anonymous access,
  sign-in bypass attempts, code limits, access to other users' data,
  server-side pricing, points, driver flow, session revocation.
- A browser run from sign-in to a placed order.

Not exercised, because the services were unreachable from the test
environment: SMS delivery (Twilio), e-mail delivery (Brevo), Google Maps,
voice calls (Daily), Google and Facebook sign-in, and the real admin panel.
Test these after deploying.
