# Booking API testing report

## Executed in an isolated environment

No production database or live payments were used. Django tests ran against an in-memory SQLite test database; the Postman and migration exercises used separate disposable SQLite databases. SQLite is not a substitute for PostgreSQL locking or production RLS.

| Check | Actual result |
| --- | --- |
| `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput` (from `backend`) | **75 passed**. Several existing fixtures emitted naive-datetime warnings. The default `manage.py test` discovered zero tests in this layout; the `api` label is required. |
| Equipment-only lifecycle regression | A new API test obtained a quote, created a booking, approved it, advanced through transit/arrival, verified service could not start without a captured payment record, then injected a captured transaction fixture and completed/closed it. This is not provider payment verification. |
| Operator lifecycle | Existing automated test exercises quote/create, owner approval, dispatch, operator acceptance, location update and milestones through completion. It injects a captured transaction fixture before service; it does not execute a provider payment. |
| Security and payment tests | Suite includes expired/used quote, authorization and location privacy, cancellation, failure/refund, webhook signature and duplicate-event/capture cases. Payment gateway calls are mocked and webhook signatures generated locally; this is not a Razorpay test-mode integration. |
| Postman collection via Newman against disposable local Django server | Initial run: 1/7 assertions passed; trailing slashes were lost by the collection URL path serialization. Fixed collection, reran: **7/7 assertions passed** for quote, creation, quote reuse, operator availability (missing/present coordinates), missing nearby coordinates, and damage 501. Checked DB: booking Pending, quote consumed, quoted total matched, operator online with submitted coordinates. This collection is a smoke subset, not every booking API. |
| Migration 0014–0017, isolated SQLite database migrated from 0013 | Passed: fixtures with duplicate active assignments retained the assigned operator's ACCEPTED assignment, cancelled the other, cleared Held escrow label to N/A, and set operators offline. The partial uniqueness constraint rejected a new duplicate active assignment. Existing default coordinates remained; they need audit. No deployed database was changed. |
| Django `check` and `makemigrations --check --dry-run` | Passed; no model changes detected. |
| `npm run build` | Passed; main JS chunk warning (>500 kB). |
| `npm run lint` | **Failed: 131 errors, 17 warnings** (initial run: 159 errors, 17 warnings). Fixed conditional hooks in the equipment drawer, undefined operator chat handlers/icons, and Vite's Node globals; remaining issues were not suppressed and require further work. |

## Not verified / blockers

- Actual browser E2E was attempted using Playwright and Chromium, but the browser could not start because the environment lacks `libnspr4.so`, `libnss3.so` and `libnssutil3.so`. No claim is made for rendered location selection, checkout, owner/operator UI, or payment/completion E2E. Operator chat and drawer fixes compiled but have not been browser-tested.
- No Razorpay test keys were available and outbound network access does not include Razorpay. No test-mode orders, captures, refunds, webhook delivery or real duplicate-payment provider behavior were executed. Existing local mock/signature tests are not equivalent.
- Real simultaneous booking or assignment races were not exercised against PostgreSQL; SQLite's locking behavior differs. The migration fixture verified the assignment uniqueness constraint but not concurrent transaction behavior. All booking-related endpoints and all request/response combinations were not exhaustively executed.
- The Farmer UI requires explicit acceptance of the current quote. The backend currently treats submitting a quote ID as acceptance and does not persist an independent consent flag. Browser confirmation and bypass resistance remain unverified; do not represent this as server-enforced explicit consent.
- Production migrations, production RLS, real geolocation, production provider behavior, and deployment remain unverified. Migration 0015 takes all existing operators offline; review data and deployment impact first.

## Reproducing the collection

Import `AgriRent.postman_collection.json` and use disposable Farmer and Operator accounts, an approved equipment listing and a local test database. Set `base_url`, tokens, equipment ID and farm location/address. Review the quote before the create request. The collection creates a booking and changes operator availability. Never point it at production for testing.

## Operator / booking lifecycle consistency review

### Findings and safeguards

The operator dashboard previously classified jobs solely from assignment status, so an active assignment on a terminal booking could appear as actionable. The job transition correctly rejected a backward booking transition, but the contradictory historical records remained. A direct Admin booking transition also bypassed the completed-assignment evidence check. The exact writer that produced the existing mismatch cannot be determined from the available records.

The dashboard now excludes terminal bookings from active, upcoming and new-request buckets and exposes contradictory assignments in Job History as **Needs reconciliation**, retaining their actual statuses. Booking and job status/location APIs reject attempts to advance a terminal mismatch. Active operator assignments block direct booking completion, including for Admin; operator milestones synchronize booking status in the same transaction. Owner controls no longer offer direct completion for operator-required work. Booking-first locks were added to acceptance, rejection, expiration, milestone and location paths to align with booking updates; PostgreSQL concurrency was not tested.

Read-only SQL audit of the repository's `backend/db.sqlite3` snapshot found: booking 42 **Completed**, job 4 **REQUESTED** (not ACCEPTED in this snapshot); booking 43 **Completed**, job 6 **ACCEPTED**. The history records show a request for job 4 and request/acceptance for job 6, with no operator completion event. These results describe this local snapshot, not an active deployment; no database was modified. They do not establish whether either operator actually performed work, and no completion or cancellation was inferred.

### Reconciliation procedure

Back up the correct database and review the output, history, payment and real-world evidence before making any change:

```bash
cd backend
python manage.py audit_operator_assignments                  # read-only dry run
python manage.py audit_operator_assignments --apply-cancelled # only Cancelled/Rejected booking mismatches
# Only if a reviewer establishes the assignment was not performed:
python manage.py audit_operator_assignments --resolve-completed-as-cancelled <assignment_id> --reason 'review evidence here'
```

The opt-in commands lock and recheck records, preserve old status notes, write `JobStatusHistory`, and do not change booking status or invent an operator completion. `--apply-cancelled` does not touch Completed/Closed mismatches. The explicit reviewed resolution is irreversible without a separate reviewed correction and must not be used merely to clear the dashboard. Completed/Closed mismatches without adequate evidence require manual investigation. Test the command on a copy before any deployment use.

### Verification

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: **87 passed** on isolated in-memory SQLite after the final tracking guard; the focused `api.test_lifecycle_consistency` suite also passed all **5 tests**. Includes dashboard review classification, terminal status/location rejection, Admin premature completion guard, cancellation synchronization, dry-run, audited reconciliation and idempotence. Existing fixture naive-datetime warnings remain.
- Existing operator API lifecycle tests exercise owner approval, automatic dispatch, acceptance, pickup, delivery and completion using a fabricated captured-payment *test fixture*, not a live provider. Cancellation and mocked payment verification are separately covered. The system has no dedicated equipment-return confirmation workflow, so a real return cannot be verified from `Completed`/`Closed`.
- Django system and migration checks passed; frontend production build passed with a large-chunk warning. Browser E2E was attempted but Chromium could not start because `libnspr4.so` is missing. No rendered workflow, actual GPS, live Razorpay operation, PostgreSQL concurrency, deployed environment, or production database was tested. Existing lint failures remain outside this focused change.

## Synchronization follow-up (2026-10-23)

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 91 tests passed on an isolated SQLite test database after updating lifecycle fixture dates to exercise the booked start window. The equipment-only test also checks that early start is rejected. Captured transactions in lifecycle tests are database fixtures, not actual provider payments.
- `manage.py check`, frontend `npm run build`, and `git diff --check`: passed; the frontend build still warns about a large bundle. Earlier project-wide lint reported 145 errors and 17 warnings.
- No live or Razorpay test-mode payment, full browser workflow, cross-dashboard same-ID verification, or PostgreSQL concurrency test was performed. Existing browser launch failed on missing NSS/NSPR libraries. No production data was changed.

## Hybrid workflow preparation — actual results

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 95 tests passed on an isolated SQLite test database. Four new tests exercise nearest dispatch despite a stored preference, exclusion of an overlapping operator, absent pickup coordinates, and duration derived from assignment timestamps. These are not hybrid-payment tests. Existing tests emit naive-datetime warnings.
- Assignment serialization now exposes `work_duration_seconds`; no new payment or hybrid-workflow endpoints were added.
- The requested advance/balance workflow, role-based handover, independent return, extension approvals and invoice generation are **not implemented**. Existing full pre-service payment and transition behavior remains in force.
- No real/test-mode Razorpay payments, complete browser journeys, or PostgreSQL concurrency tests were run. Razorpay provider tests in the existing suite use simulated provider responses and do not establish real gateway behavior. Prior Chromium attempts failed on missing NSS/NSPR system libraries. No production data or live payments were touched.

## Hybrid continuation — actual results

- 97 API tests passed on SQLite after all three additive migrations; 32 targeted matching, operator, handover, tracking, and audit tests also passed. These tests use isolated databases and fixture/simulated gateway responses, not real Razorpay transactions. Django check, migration consistency, frontend build and diff whitespace check passed; build warns about bundle size.
- Handover tests exercise rejection of premature collection, farmer denial, owner confirmation and idempotent retry, followed by operator collection. Structured booking audit and redispatch despite an old operator preference have targeted tests.
- PostgreSQL concurrency tests were not run: no PostgreSQL binaries or database connection were configured, and test mode currently forces SQLite. Browser journeys were not run; no Chromium executable was available and earlier Chromium attempts failed on missing NSS/NSPR libraries. Razorpay test credentials and webhook secret were not configured; no actual test or live payments were run. No production data was modified.
- Hybrid advance and balance transactions, multi-capture webhook/refund handling, invoice generation, approved extensions, independent return and closure remain unimplemented. Existing tests passing do not validate the requested hybrid payment lifecycle.

## Payment model / return continuation — actual results

- `AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: 101 tests passed using isolated SQLite. Return tests check owner authorization, early-return rejection, independent unpaid return, idempotence and notifications. A lifecycle test confirms new quote-created bookings cannot close before return. A test checks that an `ADVANCE` fixture cannot satisfy legacy full-capture eligibility or be processed by the legacy capture function; historical full-purpose serialization is also checked. These are not complete hybrid payment tests.
- Django system check, migration consistency check and `git diff --check` passed; frontend production build passed with the existing bundle-size warning. PostgreSQL concurrency, complete browser journeys, and real Razorpay test payments were not executed: PostgreSQL/Chromium binaries and Razorpay test credentials were not available. Mocked provider coverage elsewhere in the suite covers the existing FULL flow only.
- Migrations 0022 and 0023 were created and applied only in the isolated test database. No production data or live payments were touched. Advance/balance processing and the final invoice remain unimplemented, so the requested complete lifecycle has not been tested.
