# Operator dashboard investigation and verification

## Root causes and changes

- The dashboard selected the first requested/active job only once, while polling captured an old selection; later updates could leave an obsolete job displayed. It also fetched tracking data without using it. The dashboard now reconciles the selection against current active assignments, prefers ongoing work, polls authorized tracking, displays failures and refreshes after failed transitions.
- There was no real location-update control: the previous movement control was a mock-only simulation. Operators can now explicitly start/stop browser location sharing; coordinates are sent to the assigned job's location endpoint. The watch is stopped on job change/unmount or terminal transition. HTTPS or a browser-trusted local origin and location permission are required.
- The map used hardcoded distance, ETA and telephone fallbacks and "Open Full GPS Navigation" only opened the internal map. The UI now displays unavailable data as unavailable and offers an external Google Maps directions link only when the current pickup/farm waypoint has valid coordinates. Map lines and ETA are straight-line estimates, not turn-by-turn routes; ETA assumes 25 km/h. Map popup text is escaped.
- The schedule treated all accepted jobs as both active and upcoming and truncated completed/history lists. The API now separates future accepted jobs from due/ongoing assignments and supplies complete completed and cancelled lists; the UI groups and counts them, showing booking dates and IDs. `active_jobs` remains the compatibility union of accepted/nonterminal jobs. Cancelled offers, including expired offers, appear in the cancelled category. Accepted jobs whose start time is due are ongoing even if still awaiting departure.
- Legacy missing farm coordinates were silently replaced with pickup coordinates during matching/dispatch. Such bookings are now ineligible for automatic matching until a valid destination exists. Acceptance now tolerates an absent ETA; leg transitions recalculate or clear ETA as appropriate. Location updates lock the assignment and update only location/ETA fields to avoid overwriting a concurrent milestone.
- Dispatch/acceptance already lock the operator profile and check overlapping active assignments. Tests cover rejection of a sequential overlapping acceptance; this is not evidence of race safety on every database.

## Executed checks

- `cd backend && AGRIRENT_TEST_MODE=1 ../.venv/bin/python manage.py test api --noinput`: **82 tests passed** against an isolated in-memory SQLite database. Existing fixtures emitted naive-datetime warnings. Added seven focused tests for schedule categories/counts and untruncated history, access control, location/ETA, missing farm coordinates, null ETA acceptance, overlapping acceptance, expired offers and booking synchronization. Existing operator workflow tests exercise progression to completion with a captured-payment fixture.
- `cd backend && ../.venv/bin/python manage.py check` and `makemigrations --check --dry-run`: passed; no migration generated.
- `cd frontend && npm run build`: passed, with a >500 kB chunk warning. A lint run before the last small UI changes still failed with 131 errors and 16 warnings across the project; it was not rerun after those final changes.
- Actual browser testing was attempted using Playwright/Chromium but Chromium could not launch: `libnspr4.so` is absent (other NSS libraries are also absent). Therefore no claim is made that browser permission handling, map rendering, external directions, or the full interactive operator journey works end-to-end. External map tiles and Google Maps availability were not tested.

## Remaining limitations

No production database records were inspected or modified. No PostgreSQL concurrent-transaction test, browser E2E, real mobile GPS, or real provider payment was executed. The 12-second polling model is not a real-time guarantee; location sharing is opt-in and subject to browser lifecycle and permission. Scheduling overlap was tested sequentially on SQLite, not under concurrent PostgreSQL load. No production migrations or deployment were performed.
