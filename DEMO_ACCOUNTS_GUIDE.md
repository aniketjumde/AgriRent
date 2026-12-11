# Pune local demo: setup and accounts

Use the fictional credentials below only on a private, isolated development demo. They are public and must never be deployed against production. The Quick Demo Accounts section appears only in the Vite development server when started with `VITE_ENABLE_PUNE_DEMO=true`; `start.ps1` sets this for its frontend process automatically. The buttons fill the username and password for manual login, including the first five accounts per role under “View all 15 demo accounts (Pune)”. Production builds exclude the section even if the flag is set. On Windows, `start.ps1` selects and initializes the isolated `backend/demo.sqlite3` by default, verifies the 15 quick accounts before starting, and binds the demo services to loopback. It does not modify the historical database.

| Role | Email | Password |
| --- | --- | --- |
| Farmer | `demo_farmer_01@example.test` | `PuneDemo!2026` |
| Equipment Owner | `demo_owner_01@example.test` | `PuneDemo!2026` |
| Operator | `demo_operator_01@example.test` | `PuneDemo!2026` |

The optional destructive reset command creates `demo_admin` only if no active superuser exists; the non-destructive startup does not create an admin. Preserved administrators keep their existing passwords; if the seeded admin is absent or has changed credentials, use the preserved administrator account through the normal login form. Admin is not included in the 15 quick-autofill accounts. The demo-access API verifies all 15 listed identities against the isolated database before enabling their login-page autofill buttons. Other seeded accounts are farmers `demo_farmer_01`–`20`, owners `demo_owner_01`–`15`, and operators `demo_operator_01`–`30`, all with the fictional password above.

## Windows quick start

Run `.\start.ps1` from the project root; `.\restart.ps1` restarts the same demo configuration and `.\setup.ps1` prepares it without starting servers. The scripts ignore configured database and live payment credentials in demo mode, pass through configured Razorpay test-mode credentials, apply migrations to `backend/demo.sqlite3`, and seed the existing fictional Pune catalog only if that database is empty. Thereafter they check the 15 identities and add only missing ones. Conflicting or changed accounts stop startup without overwriting them. Backups and `backend/db.sqlite3` are not reset or migrated by demo mode. The demo uses fictional data, not a copy of unclassified historical records.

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

The command above does not delete or replace records. The separate `--confirm-reset-demo` option is destructive to **all app data in the isolated demo database**; it first creates a checked backup in `.demo_backups/`, preserves admin accounts, and never deletes previous backups. Do not use it unless a reset is intended. Both paths are gitignored; keep backups private. The historical `backend/db.sqlite3` has unclassified records and is not reset or migrated by these commands. The legacy `seed.py` and `seed_demo_accounts.py` are disabled. Historical migrations and legitimate multi-region language/place recognition remain; existing real records are not changed to Pune.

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

Nearby discovery, delivery pricing and nearest qualified operator matching use the saved equipment pickup location. Operators start offline without GPS; matching requires a location report received within 15 minutes, verification, skills, availability, radius and schedule checks. The server cannot prove a device GPS position is genuine. Payment remains 100% upfront before owner approval. No live payment was made; mock-provider tests do not prove provider connectivity. External scheduling is still required for dispatch retries and prepaid expiry.

## Verified locally and remaining limits

The isolated demo was initialized with 20 farmers, 15 owners, 30 operators and 60 Pune-region listings; no historical bookings or payment transactions were seeded. Seed coordinates represent fictional town centres, not actual properties. All listing images are locally served, type-appropriate illustrative photos shared across listings, not photos or model-specific representations of the fictional assets; credits are in `frontend/public/images/demo/CREDITS.txt`.

Chromium browser automation logged in through all four Quick Access buttons and successfully decoded all 60 listing images. It also created and edited one temporary listing via the Owner form, exercising GPS, map, search and reverse lookup; GPS was emulated and geocoding provider responses mocked. The temporary listing was removed afterwards. These checks do not verify external tiles, a real GPS device, the live geocoder, payment provider, or every visual layout. The SQLite API suite passed 140 tests with one PostgreSQL-only test skipped. The original database and backups were not deleted.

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

The worker runs prepaid expiry/refund processing and operator-offer expiry/retry sweeps every 15 seconds, logs failures and retries at the next interval. `scripts/run-pune-demo.sh` starts only the backend; Compose includes a dedicated worker. On other hosting, explicitly provision and monitor the worker or schedule both documented management commands; it is not automatic merely because the web application is running. The worker must use the same database as the web app. Never expose public demo credentials or run demo settings against production.

Current local verification: a fresh, isolated `backend/demo.sqlite3` contained 60 Pune-district fictional listings with valid coordinate fields and loadable illustrative images; all four Quick Access logins worked in Chromium. Temporary return-flow browser fixtures were removed and the database was left with zero bookings and payment transactions. The browser return test began from a fabricated paid/in-progress state and did not contact a payment provider. Coordinates represent fictional town centres, not verified farms. See `API_TESTING_REPORT.md` for the full results and limitations, including the untested PostgreSQL concurrency case and dependency advisories.
