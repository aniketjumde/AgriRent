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
