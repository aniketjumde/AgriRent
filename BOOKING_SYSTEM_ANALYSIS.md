# Booking system analysis

## Current implementation

- Server quote snapshots expire after 15 minutes; booking submission validates quote ownership, freshness, matching fields, availability and schedule, uses the snapshot amount, and consumes the quote. Cart creation is transactional. The UI asks for acceptance of the current quote; **the API does not independently collect or record a consent flag**, so callers bypassing the UI can submit a quote ID without the checkbox.
- Quotes require farm coordinates, with an address for delivery or an operator. The current Farmer location selection is kept in session memory; quote snapshots and submitted bookings persist the supplied location as part of their existing workflows. Serializer and endpoint tests cover participant-scoped location and payment data. Operators must report valid coordinates to go online; discovery hides exact positions. Tracking is last-reported, not guaranteed continuous GPS.
- Assignment matching considers verification, availability, category, radius and schedule. Operator lifecycle state synchronizes with booking state; verified captured payment records are required to start service. The no-operator lifecycle uses owner/authorized participant status updates.
- Damage assessment returns 501 without interpreting or saving evidence. No insurance, escrow, settlement or payout is guaranteed. Provider payment states and recorded compensation are distinct from disbursement.

## Findings and changes in this review

- Fixed the Postman collection's missing trailing URL path segments; the original collection failed on Django POST/PATCH routes. Its seven requests passed against isolated local Django after the fix.
- Fixed a conditional-hook defect in the equipment drawer and missing operator chat functions/icons that would otherwise throw at runtime. These changes build but have not been validated in an actual browser.
- Added an equipment-only lifecycle API regression, including a captured-payment guard and a simulated captured transaction for completion.
- Full `api` Django test suite: **75 passed**; `npm run build` passed. Frontend lint still fails with **131 errors and 17 warnings**. Details and scope are in `API_TESTING_REPORT.md`.
- Migrations 0014–0017 were exercised on a separate SQLite database with legacy duplicate assignments, escrow and online-state fixtures. The fixture and partial unique constraint behaved as expected. They were **not applied to a deployment database**; 0015 deliberately takes all operators offline. Historical default coordinates remain and need audit.

## Remaining risk and unverified behavior

No full browser E2E was completed: Chromium could not start due to missing system NSS libraries. Real Razorpay test-mode transactions/webhooks were not executed because test credentials and provider connectivity were unavailable; local mocked tests and signed payloads are not proof of provider integration. True concurrent booking/assignment races against PostgreSQL, production RLS, every booking endpoint, production migration and deployment have not been verified. Nearby equipment discovery now requires explicit coordinates. Farm address lookup and its migration require deployment and browser verification; see `FARM_LOCATION_TEST_REPORT.md`. No production data or live payments were touched.

See `API_TESTING_REPORT.md` for exact commands and results and `AgriRent.postman_collection.json` for the local smoke subset. A booking or quote does not prove payment, insurance coverage, dispatch or settlement.

## Booking/payment synchronization follow-up (2026-10-23)

Code inspection identified a concrete mismatch: the Farmer dashboard previously displayed Pay for unpaid bookings before owner approval or required operator acceptance, while the payment-order API rejected those states. No specific reported booking ID was supplied, so this is a code-level finding, not confirmation of the cause for a particular user transaction. Read-only inspection of local booking 47 found an approved equipment-only booking with pending payment; bookings 42, 43 and 45 have historical assignment inconsistencies. These records were not modified.

The booking serializer now exposes role-aware payment/start/dispatch eligibility and reasons; the order API uses the same payment eligibility while retaining its lock and provider verification. Start is additionally restricted to the booked time window, verified captured transaction evidence and, for operator bookings, the matching operator's arrival. Dashboard buttons consume these actions; owner and farmer booking lists refresh periodically. Internal audit strings are no longer displayed as booking notes in those two dashboard cards, but are preserved in the database. Matching now ranks eligible operators by distance before score. Historical records still need human-led reconciliation using the existing dry-run audit command.

Limitations: this is not a completed end-to-end verification. The precise incident was not traced across three dashboards, automatic dispatch on approval exists in the code, but nearest-operator dispatch and image mappings have not been fully verified end-to-end, dashboard categories/summary and all refresh behavior need further work. Browser workflow testing remains blocked by unavailable Chromium system libraries in the environment; no real Razorpay test transaction was run. Payment eligibility and scheduling changes require product/deployment review, especially the strict start-time window and migrated historical bookings. Do not treat mocked provider tests or fixture captures as real payments.
