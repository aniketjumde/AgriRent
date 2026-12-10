# Booking API testing report

## Latest run: 100% upfront flow

No production data or live payments were used. Django tests created an isolated in-memory SQLite database; gateway responses were mocked and signatures generated locally.

| Check | Actual result |
| --- | --- |
| `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput` (backend) | **115 tests passed**. Existing fixtures emit naive-datetime warnings. |
| `api.test_prepaid_workflow` | **8 tests passed**. Includes quote/reservation, mocked provider order and signed full capture, owner visibility and review, nearest operator assignment, pickup confirmations, farm work, farmer verification and automatic closure after return. Equipment-only flow also tests return before verification and idempotent verification. |
| Prepaid exception paths | Tests cover pending slot reservation, unpaid hold expiration, owner approval expiration with mocked refund, owner rejection and cancellation after no eligible operator (mocked refunds), and a late verified capture scheduled for refund and hidden from owner. These are local tests, not gateway integration. |
| `manage.py check`, `manage.py makemigrations --check --dry-run`, `git diff --check` | Passed. Migrations were exercised by the test database, not a deployed database. |
| `npm run build` (frontend) | Passed; main minified JS chunk exceeds 500 kB. |

Existing tests also cover roles, transitions, duplicate payment/webhook cases, matching and reservation safeguards; they do not prove all combinations or production concurrency. Earlier local Postman smoke tests passed 7/7 on a disposable database, but predate the latest prepaid flow and do not validate it. Previous lint run failed with 145 errors and 17 warnings; lint was not rerun in the latest pass.

## Deployment and unverified items

- Schedule `python manage.py expire_prepaid_bookings` frequently and monitor expiry and refund attempts. Expiration is not automatic without an external scheduler; batches are limited and repeated failed refunds can delay later retries. Provider failures and ambiguous pending refunds need reconciliation.
- Chromium could not start in the environment due to missing NSS libraries. The three dashboards and checkout were not verified in an actual browser, including same-ID cross-dashboard behavior.
- Razorpay test credentials and provider network access were unavailable. Mocked orders, HMAC checks and refunds are not real test-mode transactions, webhook delivery, or proof of provider behavior.
- PostgreSQL and production RLS/concurrent row-lock behavior were not tested. SQLite cannot establish race safety. Production migrations and geolocation behavior were not tested.
- Existing inconsistent historical records were not modified or assumed corrected. Review migration and reconciliation requirements before deployment. The requested advance/balance approach was superseded; this implementation charges the full quote upfront.

## Availability and schedule follow-up

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 122 tests discovered, **121 passed and 1 skipped** on isolated SQLite. Existing naive-datetime warnings remain. Six new schedule tests cover search, quote, cart, calendar and AI helper agreement; overlapping stale quotes; later non-overlapping reservations; buffer boundaries; cancellation and expiration; overdue return and owner-confirmed release; and maintenance flag behavior. The PostgreSQL-only simultaneous-reservation test was skipped: the default test settings force isolated SQLite. PostgreSQL row-lock concurrency remains unverified.
- Django checks and migration consistency passed; frontend build passed with the existing large chunk warning. No live payment or production data was used.
- Browser verification was attempted: Playwright's browser download was blocked (`cdn.playwright.dev` connection reset). A Chromium binary from an npm package also failed to launch because `libnspr4.so` (and other NSS libraries) are missing. No browser workflow was executed; UI, calendar and payment interactions require real browser testing.
- The generic owner availability flag is displayed as Under Maintenance; the application has no structured timed maintenance records. The 30-minute default turnaround is configurable and needs operational review. A future booking after planned return is not a guarantee of dispatch if the prior machine remains out. The prepaid expiry command must remain scheduled for cancellation and refunds.

## Operator dispatch follow-up

The isolated SQLite `api` suite discovered 132 tests: **131 passed, 1 skipped** (PostgreSQL-only concurrency test). Ten new tests exercise the real matching, booking, approval, rejection and online APIs, scheduled expiry and retry service, nearest/radius restrictions, future schedules, stale offer reconciliation, waiting notifications, and mocked refund initiation. Django check, migration consistency, `git diff --check`, and frontend build passed; existing naive-datetime and >500 kB bundle warnings remain. No browser E2E, PostgreSQL concurrency or real provider payments were executed. See `OPERATOR_DASHBOARD_TEST_REPORT.md` for details and scheduler requirements.

## Pune demo dataset follow-up

`AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 135 discovered, **134 passed, 1 skipped** (PostgreSQL-only concurrency test); existing naive-datetime warnings remain. Three new isolated tests verify demo counts, owner relationships, credentials, offline GPS requirements, local JPEG signatures, nearby/quote APIs and a complete booking/operator lifecycle using mocked Razorpay responses and real local signature checks. Frontend build, Django check, migration consistency and diff checks passed; the existing large bundle warning remains. Six packaged demo JPEGs returned HTTP 200 from the frontend dev server. No browser rendering, external cultivator image delivery, real Razorpay transaction or PostgreSQL concurrency was verified. See `DEMO_PUNE_DATA.md` for credentials, backup/reset scope, image credits and limitations; the unclassified checked-in database was not reset.

## Pune demo follow-up

The guarded isolated demo reset preserves admin access, makes a backup, and seeds no booking or payment history. The unclassified original database was not modified. Quick Access is opt-in at frontend build/start time; see `DEMO_ACCOUNTS_GUIDE.md`. Legacy browser mock failover is retired to avoid substituting fabricated data for backend responses. Operator matching and nearby discovery now require a server-received GPS update within 15 minutes (migration 0029); the server cannot independently verify a device's position. Existing coordinates without timestamps must be reported again. In the current SQLite test run, 136 of 137 API tests passed and the PostgreSQL-only test was skipped. The suite includes all four demo account logins, stale location, catalog discovery, full-prepayment-before-approval, and operator completion with a mocked payment gateway. The frontend build passed. No real payment, browser journey, or PostgreSQL concurrency test was run. Existing scheduled dispatch and prepaid-expiry processing still require an external scheduler.

Outstanding: owner-created listings can still inherit legacy Coimbatore model defaults because the UI does not collect coordinates. The Pune seed supplies explicit coordinates. This defect was not repaired or verified in this update.

## Machinery location cleanup

Migration 0030 removes the old equipment location defaults without rewriting stored rows. Owner creation and editing now require validated coordinates and an address; location edits are blocked with active bookings or outstanding returns, and quotes are checked against the saved pickup location. SQLite API suite: 141 tests, 140 passed and one PostgreSQL-only skipped. New tests cover location validation, geocoding (mocked), discovery, distance/transport pricing, nearest qualified operator, location edit safety and stale quotes. A Chromium test exercised all four Quick Access logins, all 60 image URLs and owner create/edit using emulated GPS and mocked geocoding. No live payment, real GPS/geocoding, external map tiles or PostgreSQL concurrency was tested.

## Current availability, booking and Pune demo verification

This section supersedes older browser/test-run limitations above. No live payments or production data were used.

- The complete isolated SQLite API suite ran **147 tests: 146 passed, one PostgreSQL-only concurrency test skipped**. After adding one further AI recommendation regression, the focused AI/schedule suite ran **15 tests: 14 passed, one skipped**. Existing naive-datetime warnings remain. Reservation creation, full-payment/approval rules, dispatch, retries and mocked payment handling are covered by the existing suite; SQLite cannot verify PostgreSQL row-lock concurrency.
- Fresh `backend/demo.sqlite3` was migrated and seeded in explicitly gated demo mode; it contained 60 Pune-district listings and no bookings or payments. The historical `backend/db.sqlite3` was not migrated/reset. The earlier explicitly approved local Coimbatore cleanup is documented in `COIMBATORE_CLEANUP_REPORT.md` and its backup is retained.
- Actual Chromium/Playwright browser run used temporary isolated demo fixtures: all five card statuses displayed, every card allowed opening the booking form, and all 60 demo image URLs loaded. Emulated GPS with mocked reverse geocoding and map-click selection updated the farm point. An overlapping reservation showed a conflict; accepting the suggested later slot produced an available quote. A booking with operator requested was created as unpaid, pending, and payment-before-approval. No payment was initiated. Temporary bookings, quotes and maintenance fixture were removed afterward; remaining demo bookings/payments were zero.
- Separate Chromium Quick Access login smoke tests succeeded for Farmer, Equipment Owner, Operator and Admin. Browser geolocation was emulated and geocoding mocked; live GPS, Nominatim, tile service, real Razorpay, full operator acceptance and PostgreSQL concurrency were not exercised in the browser. Browser testing used local HTTP, not a deployed environment.
- `npm run build` and `git diff --check` passed. The pre-existing large bundle warning remains. Six equipment-type photos are intentionally reused across 60 fictional listings and are illustrative rather than actual machine photos; credits are linked in the UI. Owner-provided photos remain preferred; unknown categories use a neutral placeholder.

## Workflow audit verification (latest)

- Isolated SQLite: **151 tests run, 150 passed, 1 PostgreSQL-only concurrency test skipped**. The full run covered mocked signed full capture, operator and equipment-only flows, rejection/refunds, expiry/reassignment, reservation conflicts, role checks and returns. After the full run, focused lifecycle/worker tests (16 passed) and the amended prepaid suite (9 passed) passed. Worker tests demonstrate that expiry failure does not suppress a dispatch sweep; they do not prove process supervision or provider availability.
- Chromium against a freshly initialized isolated Pune demo exercised all four Quick Access logins and loaded 60 Pune-district equipment images with coordinates. With an explicitly fabricated, isolated already-paid/in-progress fixture (no provider call), the Operator completed work, reloaded the page, started return, saw directions to the saved pickup and recorded arrival. The backend was stopped/restarted; the Owner then confirmed return, and the Farmer verified service, producing `Closed`. This is a partial browser journey, **not** a full browser payment/approval/operator-acceptance E2E. The temporary booking, simulated payment and demo fixture notifications were removed afterwards; the demo again had zero bookings and payments. Real GPS, external geocoding/map tiles, Razorpay, and production deployment were not exercised.
- Build and `git diff --check` passed; Vite reports its existing large-chunk warning. Migration consistency passed. PostgreSQL and Docker executables were unavailable, so PostgreSQL row-lock concurrency, Compose startup and the long-running worker's production restart behavior were not tested. The demo worker's single empty-database sweep ran successfully; the running worker still requires supervision in deployment.
- `npm audit --package-lock-only` reported **10 advisories (1 critical, 5 high, 4 moderate)** in the existing frontend lockfile. These were not silently upgraded in this workflow change and require dependency review. The newly installed browser tooling was only an ephemeral test dependency, not added to the lockfile.

## Availability simplification follow-up

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 153 tests run, 152 passed and the PostgreSQL-only concurrency test skipped. After moving stale-quote suggestion computation outside the rolled-back transaction, the focused schedule/pricing suite passed 19 tests with one PostgreSQL-only skip. SQLite does not prove concurrent row-lock behavior.
- New API tests cover cancelled/rejected/closed/returned and expired holds, active reservation blocking, quote/cart suggestions, and a 409 stale quote with an actionable suggestion. The authoritative booking transaction still locks and rechecks availability. Unreturned overdue equipment and maintenance remain unavailable; no reliable return time is invented.
- Chromium against the isolated Pune demo tested a conflict ending at a non-minute boundary, accepting a rounded-up suggested time, a new cart conflict and revalidation, and a stale direct-booking quote with an inline suggestion. It also exposed and verified the fix for the default acreage input's invalid step constraint. GPS and reverse geocoding were mocked/emulated; no booking was successfully submitted and no payment was attempted. Temporary test bookings were removed afterwards.
- Frontend build and `git diff --check` passed. Existing frontend bundle-size warning remains. No live payment or PostgreSQL concurrency test was performed.
