# Pune local demo: setup and accounts

Use the fictional credentials below only on a private, isolated development demo. They are public and must never be deployed against production. The Quick Demo Accounts section appears only in the Vite development server when started with `VITE_ENABLE_PUNE_DEMO=true`; `start.ps1` sets this for its frontend process automatically. The buttons fill the username and password for manual login, including the first five accounts per role under “View all 15 demo accounts (Pune)”. Production builds exclude the section even if the flag is set. On Windows, `start.ps1` selects and initializes the isolated `backend/demo.sqlite3` by default, verifies the 15 quick accounts before starting, and binds the demo services to loopback. It does not modify the historical database.

| Role | Email | Password |
| --- | --- | --- |
| Farmer | `demo_farmer_01@example.test` | `PuneDemo!2026` |
| Equipment Owner | `demo_owner_01@example.test` | `PuneDemo!2026` |
| Operator | `demo_operator_01@example.test` | `PuneDemo!2026` |

The optional destructive reset command creates `demo_admin` only if no active superuser exists and preserves existing superusers. The non-destructive Windows setup now runs `create_demo_admin` against only the isolated demo database. It creates or verifies `admin` (`admin@example.test`) with Admin/superuser access; it never promotes an unrelated account or overwrites a conflicting username/email. When the account is missing, it prompts twice with hidden input unless `AGRIRENT_DEMO_ADMIN_PASSWORD` is supplied. Routine setup preserves an existing Admin password unless that environment variable is supplied; run `manage.py create_demo_admin --update-password` to replace it through the hidden prompt. The command refuses non-demo, in-memory, symlinked, or configured database targets and only changes this Admin row. Do not use a weak demo password outside private local development. Admin is not included in the 15 quick-autofill accounts. The demo-access API verifies all 15 quick identities before enabling their login-page autofill buttons. Other seeded accounts are farmers `demo_farmer_01`–`20`, owners `demo_owner_01`–`15`, and operators `demo_operator_01`–`30`, all with the fictional password above.

## Windows quick start

Run `.\start.ps1` from the project root; `.\restart.ps1` restarts the same demo configuration and `.\setup.ps1` prepares it without starting servers. The scripts ignore configured database and live payment credentials in demo mode, pass through configured Razorpay test-mode credentials, apply migrations to `backend/demo.sqlite3`, and seed the fictional Pune catalog only if that database is empty. Thereafter they verify the 15 quick identities, add only missing accounts, refresh the marked operator fixtures, and create or verify the local Admin using `create_demo_admin`. The Admin password is never stored in source: copy `backend/.env.local.example` to the ignored `backend/.env.local` and set `AGRIRENT_DEMO_ADMIN_PASSWORD` there, or provide it in the process environment, when setup should create or verify a specific local password. Setup consumes it only for that one-shot Admin command. Otherwise, a missing Admin triggers a hidden prompt and an existing password is preserved. Conflicting account identities stop setup without overwriting them. Backups and `backend/db.sqlite3` are not reset or migrated by demo mode. The demo uses fictional data, not a copy of unclassified historical records.

For local test checkout, configure `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `backend/.env` or the process environment. Demo mode forwards only a test-mode key ID and its corresponding secret to Django; live credentials remain disabled. The public test key ID is returned to checkout, but the secret remains server-side. Razorpay test mode can still create provider-side test orders; only run checkout tests when intended. The Linux demo script retains its no-payment-credentials default.

To use your separately configured database instead, explicitly pass `-UseConfiguredDatabase` to setup, start or restart; demo autofill is then disabled. Review the configured database before using it. Never use demo credentials against production.

The check can also run manually on an initialized isolated demo:

```sh
cd backend
AGRIRENT_USE_DEMO_DB=1 DEBUG=True ../.venv/bin/python manage.py reset_seed_pune_demo --ensure-quick-accounts
```

The command refuses production, remote, missing, non-demo or symlinked databases. It never resets an existing database or overwrites identities.

## Initialize the isolated database

Install Python and frontend dependencies first. Never point the demo command at a remote database; unset any `DATABASE_URL`, `DB_NAME`, `DB_USER`, `DB_HOST`, `DB_PASSWORD` and `DB_PORT` values in the terminal. `AGRIRENT_USE_DEMO_DB=1` with `DEBUG=True` explicitly selects only `backend/demo.sqlite3`; the settings and reset command reject a configured remote DB, a symlinked demo DB or production mode. Do not copy real records into the demo DB.

From the repository root, for a **fresh** local demo:

```sh
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
npm ci --prefix frontend
cd backend
AGRIRENT_USE_DEMO_DB=1 DEBUG=True ../.venv/bin/python manage.py migrate
AGRIRENT_USE_DEMO_DB=1 DEBUG=True ../.venv/bin/python manage.py reset_seed_pune_demo --ensure-quick-accounts
cd ..
```

The command does not delete records or replace account identities. It does refresh only the marked fictional operator profiles with the deterministic demo skills/service areas and town-centre GPS fixtures; it leaves verification status, bookings, assignments and payments untouched. The separate `--confirm-reset-demo` option is destructive to **all app data in the isolated demo database**; it first creates a checked backup in `.demo_backups/`, preserves admin accounts, and never deletes previous backups. Do not use it unless a reset is intended. Both paths are gitignored; keep backups private. The historical `backend/db.sqlite3` has unclassified records and is not reset or migrated by these commands. The legacy `seed.py` and `seed_demo_accounts.py` are disabled. Historical migrations and legitimate multi-region language/place recognition remain; existing real records are not changed to Pune.

Start the backend from the repo root with:

```sh
./scripts/run-pune-demo.sh
```

The script refuses configured database connection variables and a missing/symlinked demo file, sets isolated demo mode, clears inherited Razorpay credentials, and listens on `0.0.0.0:8000`. Set `AGRIRENT_DEMO_BIND=127.0.0.1:8000` for machine-local access. In another terminal:

```sh
cd frontend
VITE_ENABLE_PUNE_DEMO=true npm run dev
```

Vite proxies `/api` to the local backend; set `AGRIRENT_BACKEND_ORIGIN` only if the backend is intentionally elsewhere. Never expose this demo server or its credentials publicly. Do not deploy the demo database or enable demo settings on a public server. The local-only credential endpoint is available only when DEBUG and isolated demo database mode are both enabled; responses are not cached. Migration `0030` removes machinery location defaults without altering existing stored coordinates; old/unclassified locations still require a separate audit. Quotes generated before this update must be refreshed.

## Machinery location and workflow

In the Owner dashboard, Add New Listing or Edit opens a machinery pickup selector. Search an address and choose a result, use browser GPS, or click/drag the map pin, then review the address/directions. The pin represents the machinery pickup location, not necessarily the owner's current GPS location. A precise, valid point and nonblank address are required; latitude and longitude are saved together. Editing location of a listing with an active booking or outstanding return is blocked. A location edit triggers the existing review process and invalidates previous price quotes through a location consistency check.

Search and reverse lookup send the query or chosen coordinates to the configured Nominatim provider; map tiles are served by OpenStreetMap. Set a valid identifying `GEOCODING_USER_AGENT` with contact information and follow the provider's usage and privacy policy. Lookups are user-triggered and globally rate-limited. If lookup fails, choose a point and enter the address manually. Browser location permission and a secure context are required for GPS; map/search work independently. An address should be reviewed because reverse geocoding is approximate. The server validates coordinate ranges but cannot verify a location's truth.

Nearby discovery, delivery pricing and nearest qualified operator matching use the saved equipment pickup location. In the isolated Pune demo database, the 30 fictional operator accounts are seeded at labeled town-centre fixture coordinates and setup refreshes their location timestamps; they remain offline/unavailable so future-date matching is exercised independently of presence flags. While the guarded demo worker runs, it renews timestamps every ten minutes only for marked profiles that remain offline/unavailable and still match their static fixture coordinates; it does not change coordinates. Any profile advertised online/available or with changed coordinates is left to the normal 15-minute GPS freshness rule. These fixtures are not real GPS and are restricted to the guarded local demo database. Non-demo operators still require a genuine location report from the normal workflow within 15 minutes, verification, explicit machinery skill, service radius and no genuine schedule conflict. The server cannot prove a device GPS position is genuine. Payment remains 100% upfront before owner approval. No live payment was made; mock-provider tests do not prove provider connectivity. `start.ps1` starts the supervised local workflow worker every 15 seconds; other deployments must separately provision and monitor dispatch retry and prepaid-expiry processing.

## Verified locally and remaining limits

The isolated demo was initialized with 20 farmers, 15 owners, 30 operators and 60 Pune-region listings; no historical bookings or payment transactions were seeded. Seed coordinates represent fictional town centres, not actual properties. All listing images are locally served, type-appropriate illustrative photos shared across listings, not photos or model-specific representations of the fictional assets; credits are in `frontend/public/images/demo/CREDITS.txt`.

Latest backend verification: the full SQLite API suite passed 193 tests with one PostgreSQL-only test skipped. This includes an end-to-end upfront-payment/operator-dispatch API test: the test-mode gateway is mocked, an invalid signature is rejected, the correct HMAC and provider-reported full capture are verified before owner approval, and automatic matching, rejection, timeout, reassignment and acceptance are exercised. The test asserts the database-level one-active-assignment constraint and synchronized Farmer, Owner and Operator dashboard API state, including hiding operator contact details until acceptance. Worker tests also simulate its 15-second sweep and ten-minute fixture-timestamp refresh cadence, verifying only unchanged marked fictional offline/unavailable operator coordinates are refreshed. No live provider payment is established by these mocked tests. The frontend suite previously passed 6 tests and its production build succeeded (with the existing large-chunk warning).

Headless Chromium previously logged into the existing demo Farmer, Owner and Operator accounts. A disposable non-prepaid booking fixture—not booking #AGR-7—was approved in the Owner dashboard; the nearest eligible operator received a persisted request visible on the Operator Job Requests page, and Farmer/Owner dashboards showed the requested operator and `Request Sent`. Its offer was expired in the isolated database to exercise background retry; after refreshing only unchanged fictional demo-coordinate timestamps, the continuously running worker offered the next eligible tied-nearest operator while preserving a single active request. The temporary booking, assignment rows and related notifications were removed; the isolated database again has zero bookings, assignments, payments and notifications.

No Razorpay payment was made or simulated in that browser test; the disposable booking had prepayment disabled. The new backend flow uses only a mocked test-mode gateway and does not prove live provider connectivity. The local historical database has no booking with primary key 7 or Pune demo identities, and production data was not available, so #AGR-7 could not be reproduced here. `start.ps1` could not be executed because this Linux environment has no PowerShell executable; source review confirms it configures the managed worker at `--interval 15`, and the separate worker cadence tests run under Django, but this does not verify Windows process supervision end to end. The historical `backend/db.sqlite3` was not changed.

## Earlier Quick Demo Access verification

The following describes the earlier one-click implementation, not the current manual-login autofill.

The one-click cards were exercised in Chromium against a freshly seeded isolated database: all four roles displayed their database-verified emails and authenticated into their own dashboards. Manual login also worked with demo access disabled. A production build made with the demo flag set and a development server without the flag showed no demo UI; an unavailable demo account was disabled. API tests cover missing/changed/inactive accounts and reject the endpoint in production and for non-demo or symlinked databases. The API suite ran 145 tests: 144 passed, one PostgreSQL-only test skipped.

## Current workflow worker and verification

After applying current migrations, a backend started through the repository's managed `start.sh` or `start.ps1` also starts the workflow worker. If using the backend-only `scripts/run-pune-demo.sh` launcher instead, start a **separate supervised process** with the same isolated database and no payment credentials:

```sh
cd backend
# Do not set remote database variables or provider credentials.
AGRIRENT_USE_DEMO_DB=1 DEBUG=True ../.venv/bin/python manage.py run_workflow_worker --interval 15
```

The worker runs prepaid expiry/refund processing and operator-offer expiry/retry sweeps every 15 seconds, logs failures and retries at the next interval. Only with the guarded isolated demo database, it also renews timestamps every ten minutes for marked fictional fixture profiles that remain offline/unavailable and keep their seeded coordinates; it does not change coordinates. Online/available profiles, edited locations and ordinary operators remain subject to the normal GPS freshness rule. `scripts/run-pune-demo.sh` starts only the backend; Compose includes a dedicated worker. On other hosting, explicitly provision and monitor the worker or schedule both documented management commands; it is not automatic merely because the web application is running. The worker must use the same database as the web app. Never expose public demo credentials or run demo settings against production.

At the end of the latest isolated run, `backend/demo.sqlite3` still contained its fictional catalog and had zero bookings, assignments, payment transactions and notifications. Operator town-centre coordinates remain fictional, not verified farms. See `API_TESTING_REPORT.md` for earlier results and limitations, including PostgreSQL concurrency coverage and dependency advisories.
