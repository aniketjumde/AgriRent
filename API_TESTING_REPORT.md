# API testing report

## Executed locally

| Check | Result | Scope |
| --- | --- | --- |
| `cd backend && AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput` | 73 passed | Django temporary test database; run before one additional test was added. Naive datetime fixture warnings. |
| `cd backend && AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api.test_booking_security --noinput` | 6 passed | Includes added null tracking/waypoint test, privacy, damage and availability. |
| `cd backend && ../.venv/bin/python manage.py check` | Passed | Django configuration check. |
| `cd backend && ../.venv/bin/python manage.py makemigrations --check --dry-run` | No changes detected | Model/migration consistency, not a deployment migration. |
| `cd frontend && npm run build` | Passed | Vite warns about a JavaScript chunk exceeding 500 kB. |

Prior mock API checks exercised quote total, creation, reuse rejection and batch atomicity; they were not browser UI or backend end-to-end tests. Frontend lint previously reported 164 errors and 19 warnings and has not been rerun in the final verification.

## Manual Postman collection

Import `AgriRent.postman_collection.json`; configure `base_url` (including `/api`), a Farmer JWT, a separate Operator JWT, an approved equipment ID, farm coordinates/address and (for damage tests) a booking ID belonging to the Farmer. Use a disposable test environment; requests can create real bookings. Generate and review a new quote before creating a booking. The quote request sets future dates and stores its returned ID; the create request uses the same ID and equipment. Change test coordinates to real test data. The negative online request expects 400; damage expects 501 only for an authorized participant. Do not use provider/payment endpoints against production as a smoke test.

The collection is supplied as executable examples, **not executed** and not proof of production behavior. Real payment capture, refunds, webhooks, production migrations, database RLS, concurrent production load, browser GPS and rendered UI have not been verified. Server-side booking currently has no independent consent flag: the UI collects explicit quote acceptance while the API treats submission of the quote ID as acceptance.
