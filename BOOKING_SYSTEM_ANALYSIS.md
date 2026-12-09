# Booking system analysis

## Current implementation

- Server quote snapshots expire after 15 minutes; booking submission validates quote ownership, freshness, matching fields, availability and schedule, uses the snapshot amount, and consumes the quote. Cart creation is transactional. The UI asks for acceptance of the current quote; **the API does not independently collect or record a consent flag**, so callers bypassing the UI can submit a quote ID without the checkbox.
- Quotes require farm coordinates, with an address for delivery or an operator. Farmer location selection is session-only until submitted with a booking. Serializer and endpoint tests cover participant-scoped location and payment data. Operators must report valid coordinates to go online; discovery hides exact positions. Tracking is last-reported, not guaranteed continuous GPS.
- Assignment matching considers verification, availability, category, radius and schedule. Operator lifecycle state synchronizes with booking state; verified captured payment records are required to start service. The no-operator lifecycle uses owner/authorized participant status updates.
- Damage assessment returns 501 without interpreting or saving evidence. No insurance, escrow, settlement or payout is guaranteed. Provider payment states and recorded compensation are distinct from disbursement.

## Findings and changes in this review

- Fixed the Postman collection's missing trailing URL path segments; the original collection failed on Django POST/PATCH routes. Its seven requests passed against isolated local Django after the fix.
- Fixed a conditional-hook defect in the equipment drawer and missing operator chat functions/icons that would otherwise throw at runtime. These changes build but have not been validated in an actual browser.
- Added an equipment-only lifecycle API regression, including a captured-payment guard and a simulated captured transaction for completion.
- Full `api` Django test suite: **75 passed**; `npm run build` passed. Frontend lint still fails with **131 errors and 17 warnings**. Details and scope are in `API_TESTING_REPORT.md`.
- Migrations 0014–0017 were exercised on a separate SQLite database with legacy duplicate assignments, escrow and online-state fixtures. The fixture and partial unique constraint behaved as expected. They were **not applied to a deployment database**; 0015 deliberately takes all operators offline. Historical default coordinates remain and need audit.

## Remaining risk and unverified behavior

No full browser E2E was completed: Chromium could not start due to missing system NSS libraries. Real Razorpay test-mode transactions/webhooks were not executed because test credentials and provider connectivity were unavailable; local mocked tests and signed payloads are not proof of provider integration. True concurrent booking/assignment races against PostgreSQL, production RLS, every booking endpoint, production migration and deployment have not been verified. Discovery still defaults to Pune when coordinates are omitted; that is not the Farmer's actual location. No production data or live payments were touched.

See `API_TESTING_REPORT.md` for exact commands and results and `AgriRent.postman_collection.json` for the local smoke subset. A booking or quote does not prove payment, insurance coverage, dispatch or settlement.
