# AgriRent — Project Guide

> **Maturity:** prototype/demo-oriented. This guide describes what is present in the checked-in source, and distinguishes working application flows from heuristic, simulated, and incomplete integrations. It is not a production-readiness or security certification.

AgriRent is a web application for discovering and renting agricultural machinery. It brings farmers, equipment owners, operators, and administrators into one booking workflow, with listings, scheduling, price estimates, operator job coordination, payment records, and dashboards.

## At a glance

| Area | Implementation |
| --- | --- |
| Web client | React 19 single-page application, Vite, Tailwind CSS, React Router `HashRouter`, Leaflet maps, Lucide icons |
| API | Django REST Framework; API routes are mounted below `/api/` |
| Authentication | SimpleJWT bearer access/refresh tokens; a separate browser-local mock auth/data path also exists |
| Database | SQLite by default; PostgreSQL can be selected with environment variables |
| Payments | Razorpay SDK / Checkout paths with test and synthetic fallbacks; not a verified escrow or payout service |
| AI-labelled features | Local, mostly deterministic rules, formulas, or small sample datasets; no general-purpose external AI service is configured |
| Local assets | Django media storage; no cloud object-storage integration is configured in the upload view |
| API size | 55 route declarations in `backend/api/urls.py` |

## Architecture

```text
Browser
  └── React SPA (frontend/src)
        ├── role-specific dashboards and shared UI
        ├── AuthContext.apiFetch (bearer token + mock fallback behavior)
        └── JSON requests to /api/*
              └── Django REST Framework (backend/api)
                    ├── auth, listings, bookings, pricing, payments, jobs, support, analytics
                    ├── domain logic in workflow_service.py, pricing_engine.py, and backend/ai/
                    └── Django ORM → SQLite (default) or configured PostgreSQL

Django uploads → local MEDIA_ROOT (backend/media by default)
```

The frontend uses hash-based routes and chooses a dashboard from the signed-in user's `role`. The backend is a conventional Django/DRF application with serializers, views, migrations, and a custom `api.User` model. The browser calls ordinary HTTP endpoints; the repository does not configure Django Channels, WebSockets, or a push-notification service.

### Repository map

- `backend/agrirent/` — Django settings, root URLs, ASGI and WSGI entry points.
- `backend/api/` — models, serializers, REST views, permission checks, pricing, booking workflow, migrations, and tests.
- `backend/ai/` — recommendation, matching, price-estimation, assistant, and voice-parsing logic.
- `frontend/src/` — React app, shared contexts/components, and Farmer, Owner, Operator, and Admin dashboards.
- `frontend/vite.config.js` — Vite development server and `/api` proxy configuration.
- `docker-compose.yml`, `backend/Dockerfile`, `frontend/Dockerfile` — local container scaffolding; see the deployment caveats below.
- `docs/chatbot_knowledge/` — supporting product and workflow notes.
- `DEPLOYMENT.md` — an additional setup guide; some of its version/setup statements do not match the current dependency metadata, so use the notes in this file for the audited requirements.

## Domain model

`backend/api/models.py` defines 13 primary entities:

1. `User` — Django user plus a Farmer/Owner/Operator/Admin role and application profile/verification fields.
2. `OperatorProfile` — operator skills, supported machinery, service area, availability, coordinates, and verification state.
3. `Equipment` — owner listings, category, hourly price, location, availability, images, and machine-health/sensor fields.
4. `Booking` — farmer, equipment, schedule, status, price, payment/escrow state, operator requirement, damage fields, and other workflow metadata.
5. `OperatorJobAssignment` — dispatch assignment, operator-job status, route/location values, and milestone timestamps.
6. `JobStatusHistory` — status transition and location/note history for operator jobs.
7. `Review` — equipment rating and comment.
8. `Message` — booking-linked messages.
9. `Notification` — per-user in-app notification and read state.
10. `SupportTicket` — user-submitted support issue and status.
11. `PricePrediction` — stored price-estimate records.
12. `Recommendation` — stored equipment-recommendation records.
13. `PaymentTransaction` — booking-linked payment, fee, refund, and receipt metadata.

The schema also has fields for concepts such as insurance, KYC, sensor telemetry, carbon savings, and blockchain/IPFS identifiers. A field or UI label does not itself mean that an external insurer, identity-verification provider, IoT device, carbon auditor, blockchain, or IPFS service is connected.

## Roles and access boundaries

The table below describes the **product workflows shown by the UI**. It should not be used as a guarantee that every corresponding API route enforces that role.

| Role | Dashboard/workflow presented |
| --- | --- |
| **Farmer** | Browse and filter machinery, request quotes, validate a cart, create bookings, track an assigned operator, view payment records, message booking participants, and use recommendation/advisory widgets. |
| **Owner** | Create and manage equipment listings, review incoming bookings, request an operator, view owner analytics and payment records, and message booking participants. |
| **Operator** | Maintain an operator profile, set online/available state, receive and accept/reject assigned work, update job milestones/location, and view job tracking. |
| **Admin** | View administrative analytics, verify equipment/operator records, and investigate or close support tickets. |

There are meaningful backend checks in some flows: booking transitions validate the actor and allowed next status; booking chat checks that the user is a farmer, equipment owner, assigned operator, or Admin; tracking checks the booking stakeholders; operator requests check equipment ownership/Admin; payment order/verification/refund paths check booking ownership; and operator verification/support status changes include Admin checks.

Authorization is **not uniform across all endpoints**. Many routes rely only on `IsAuthenticated`, which means “has a valid authenticated identity,” not “has the correct role and owns this object.” For example, the damage-detection route is authenticated but does not show a comparable booking-participant check. Audit every endpoint and enforce role, ownership, input, and object-level permissions before exposing sensitive or financial data to real users. The client-side role-specific screens are not a security boundary.

### Booking status rules

`backend/api/workflow_service.py` enforces the main booking status machine:

```text
Pending → Approved → Awaiting Dispatch → In Transit → Arrived
        → In Progress → Completed → Closed
```

`Pending` can also become `Rejected` or `Cancelled`; intermediate states permit cancellation, and `Approved` can move directly to `In Progress` in the service. `Rejected`, `Cancelled`, and `Closed` are terminal. The transition service applies actor checks, writes an audit note, updates equipment availability, changes local escrow state, and creates notifications. Operator job milestones are tracked separately in `OperatorJobAssignment` and `JobStatusHistory`.

The transition service currently allows these actors for the principal status updates:

| Target status | Actor allowed by the service |
| --- | --- |
| `Approved`, `Rejected` | Equipment owner or Admin |
| `Cancelled` | Farmer, equipment owner, or Admin (not after `Completed`/`Closed`) |
| `Awaiting Dispatch`, `In Transit`, `Arrived` | Equipment owner, assigned operator, or Admin |
| `In Progress`, `Completed` | Farmer, equipment owner, assigned operator, or Admin |
| `Closed` | Farmer, equipment owner, or Admin |

## API surface

All paths below are prefixed with `/api`. Protected routes generally expect an `Authorization: Bearer …` header. Consult `backend/api/urls.py`, serializers, and view implementations for request/response details and exact permissions.

| Area | Main route patterns | Purpose |
| --- | --- | --- |
| Health | `GET /health/` | Health response for basic service checks. |
| Authentication | `/auth/register/`, `/auth/login/`, `/auth/refresh/`, `/auth/logout/`, `/auth/me/`, `/auth/resend-code/`, `/auth/verify-email/`, `/auth/verify-otp/`, `/auth/forgot-password/`, `/auth/reset-password/` | Registration, JWT lifecycle, profile lookup, optional email-verification routes, and password recovery. |
| Equipment and reviews | `/equipment/`, `/equipment/<id>/`, `/equipment/<id>/verify/`, `/equipment/<id>/reviews/` | Listing discovery and management, verification action, and equipment reviews. |
| Nearby search and pricing | `/equipment/nearby/`, `/equipment/availability/`, `/pricing/quote/`, `/cart/validate/` | Nearby listings, schedule checks, quote generation, and itemized cart validation. |
| Bookings and chat | `/bookings/`, `/bookings/<id>/status/`, `/bookings/<id>/messages/`, `/bookings/<id>/damage/` | Create/list bookings, apply state transitions, booking messages, and the damage-audit endpoint. |
| Operator workflows | `/operator/profile/`, `/operator/availability/`, `/operator/nearby/`, `/operator/request/<booking_id>/`, `/operator/dashboard/`, `/operator/jobs/<id>/{accept,reject,status,location,tracking}/`, `/operator/match/<booking_id>/`, `/operator/verifications/` | Operator profiles, discovery, dispatch, assignments, milestones, tracking, and admin verification. |
| Payments | `/payments/razorpay/order/`, `/payments/razorpay/verify/`, `/payments/razorpay/webhook/`, `/payments/history/`, `/payments/refund/<booking_id>/` | Order/verification/webhook handlers, transaction history, and local refund-state handling. |
| Notifications and support | `/notifications/`, `/support/tickets/`, `/support/tickets/<id>/` | In-app notifications and support-ticket creation/administration. |
| Recommendations and assistant | `/ai/match/`, `/ai/recommend/`, `/ai/predict-price/`, `/ai/voice-booking/`, `/ai/chat/` | Matching, recommendation, price estimate, voice-text parsing, and rule-based chat. |
| Dashboards and advisories | `/dashboard/farmer/`, `/dashboard/owner/`, `/dashboard/admin/`, `/weather/`, `/govt-schemes/` | Aggregated dashboard data and weather/scheme responses. |
| Upload | `/storage/upload/` | Authenticated image upload to local media storage. The handler accepts JPEG/PNG/WebP and caps uploads at 5 MB. |

The health route and nearby equipment search are explicitly public; other endpoints' permissions are declared per view and are not uniform. Do not infer access policy from this route catalog alone.

## Feature behavior and limitations

### Listings, booking, and pricing

- Nearby search and availability/quote endpoints use equipment records, coordinates, booking schedules, and application-side rules.
- Booking creation recalculates the price on the server and checks schedule conflicts rather than trusting the displayed frontend amount. Pricing combines the listing rate with deterministic demand/season factors, distance/transport, optional operator and insurance amounts, discounts, and GST.
- **Quote token limitation:** quote responses include an ID/expiry, but booking creation does not validate or persist the submitted quote ID. In the agreed-price check, any nonempty `quote_id` skips the variance/re-consent check. Do not treat a returned quote ID as a secure price lock until this is fixed.
- Cart validation is itemized, but checkout submits one booking per cart item; the multi-item operation is not an atomic transaction.
- Booking status changes are more tightly controlled by the workflow service than many other API operations. Read that service before changing the status UI or adding transitions.

### Operator matching and tracking

- Matching and dispatch are application logic: candidate equipment is filtered by category, schedule, distance, availability, task suitability, and weighted scoring; operator candidates are selected from records marked verified/online/available and checked for assignment conflicts.
- Approval of a booking that requires an operator can trigger dispatch to matching operators. Owner-requested dispatch is also implemented in the backend.
- The operator dashboard refreshes periodically. Browser geolocation can be requested when an operator goes online, while the client also contains simulated coordinate movement toward a target. This is not a third-party dispatch network or dependable GPS/live-tracking service.
- Operator “verification” is an application status reviewed through the Admin flow; no external licensing/KYC verification provider is configured.

### Authentication and mock mode

- The backend uses SimpleJWT. Access tokens are configured for 15 minutes and refresh tokens for 7 days, with refresh rotation and blacklisting support.
- The registration view creates an active/verified account and returns tokens. Separate email-verification endpoints exist, but registration does not require email verification; the login view checks active status but does not enforce email verification, despite its docstring. Password-reset tokens are hashed, single-use, expiring, and rate-limited.
- `frontend/src/context/AuthContext.jsx` contains a separate demo user set and localStorage-backed mock database. Its auth/data behavior is **not** Django authentication and does not write to the server database. Demo passwords and verification codes are intentionally not reproduced here; do not use shared demo accounts for real users or production access.
- Mock mode is entered by the explicit `agrirent_use_mock_mode` browser flag or a mock token. Network failures on non-auth API calls can also fall back to mock data; real auth endpoints fail closed unless mock mode is explicitly selected. A page that appears populated after a network failure may therefore be showing only browser-local data.
- Browser tokens and mock data use localStorage. This is convenient for a demo but must be reviewed as part of a production browser-security design.

### AI-labelled, voice, and advisory features

- **Equipment recommendation:** a small static historical dataset is used with KNN when available, with a hand-coded similarity fallback. It is a prototype recommender, not a validated production model.
- **Price prediction:** formula/rule based. The separate booking quote engine is deterministic application code, not a continuously trained market model.
- **AI assistant:** local keyword/FAQ logic with English, Tamil, and Hindi response paths; no hosted LLM/API integration is configured.
- **Voice booking:** the browser Web Speech API is used where supported, with text entry as a fallback. The backend parser uses keyword rules (including Tamil/Tanglish terms), defaults missing fields, and is not an external speech or AI service. The current UI booking shortcut selects the first available listing for the parsed category and uses a fixed time window; do not assume it has honored the parsed location or full natural-language intent.
- **Weather:** synthetic/pseudo-deterministic advisory data; no weather-provider API is configured.
- **Government schemes:** scheme descriptions and benefit examples are hard-coded. The UI Apply action is a presentation/demo interaction, not an application to a government portal. Any eligibility result is informational only.
- **Damage audit:** the UI's before/after controls use simulated image values, and the backend audit logic checks text in the submitted image references rather than comparing image pixels. It is not computer vision and must not determine real damage claims.
- **Booking chat:** real backend messages are stored as booking-linked records, but there is no cross-client push/WebSocket transport. Mock chat uses scripted delayed replies in localStorage and browser events; this is not real-time messaging between separate users.
- **Blockchain, insurance, and machine-health UI:** booking hashes are generated in application code from UUID/SHA-256 values, not written to a chain or IPFS. Insurance/escrow states and sensor/health fields are application data; no insurer, payout/escrow, IoT telemetry, or external audit integration is established by those fields.

### Payments: test-oriented, not a live settlement system

The code contains Razorpay SDK and frontend Checkout paths, but several fallbacks make the current flow unsuitable for real transactions without changes:

- The backend generates synthetic test order IDs when the SDK/credentials are unavailable or an order request fails; the frontend also has a simulated-payment path when Razorpay Checkout is unavailable.
- Payment verification accepts a missing signature on its test-mode path. Do not expose that behavior to live payments.
- Webhook signature verification runs only when both a webhook secret and an incoming signature are present; production must reject unsigned/unverifiable webhook requests.
- Refund handling updates local booking/transaction records and generates a reference; it does **not** call Razorpay's refund API.
- “Escrow held/released” is local application state. No external escrow account, RBI-compliant holding, connected bank payout, or automatic disbursement is established by the current backend. Dashboard marketing copy overstates what the code proves.

## Local development

### Prerequisites

- Python 3.11 is the version used by the backend Dockerfile. `backend/requirements.txt` declares Django `>=4.2,<5.1` plus DRF, SimpleJWT, PostgreSQL support, scientific Python packages, Razorpay SDK, and Gunicorn.
- Node.js **20.19+ or 22.12+** for the Vite 8 dependency resolved in the lockfile (the frontend Dockerfile uses Node 24), plus npm.
- SQLite is sufficient for a local run. PostgreSQL is optional.

### 1. Start the backend

From the repository root:

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements.txt
python manage.py migrate
python manage.py check
python manage.py runserver 127.0.0.1:8000
```

The default settings use SQLite at `backend/db.sqlite3` when no database environment variables are supplied. The API health route is `http://127.0.0.1:8000/api/health/`.

### 2. Start the frontend

In another terminal, from the repository root:

```bash
cd frontend
npm ci
npm run dev -- --host 0.0.0.0
```

Vite serves the app at `http://localhost:5173` by default. The frontend uses same-origin `/api` requests unless `VITE_API_BASE_URL` is explicitly set; Vite proxies those requests to `AGRIRENT_BACKEND_ORIGIN` (default `http://127.0.0.1:8000`). This keeps localhost access inside the development server rather than in browser code, and works for local use as well as remote previews. Leave `frontend/.env.example`'s `VITE_API_BASE_URL` empty for the proxy setup. Set it only when the API is hosted at a separate origin reachable by the browser. For a remote preview, bind Vite to `0.0.0.0` and permit the preview host; configure Django host/security settings for the deployment. Same-origin proxy requests do not require browser CORS access to Django.

### Environment configuration

`backend/agrirent/settings.py` reads process environment variables. Django does **not** automatically load a `.env` file when running `manage.py` directly. Relevant variable names include:

- Core: `DJANGO_SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`.
- Database: `DATABASE_URL`, or `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_SSLMODE`, and `CONN_MAX_AGE`.
- Browser security/origins: `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`.
- Email and links: `EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USE_TLS`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`, and `FRONTEND_URL`.
- Payments: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`.
- Frontend API: `VITE_API_BASE_URL` (injected at Vite build time).

In `DEBUG`, the email backend defaults to Django's console backend; configure a real mail transport for actual delivery. Local debug defaults are intentionally permissive and include development fallback values. Before any deployment, provide private secret values, set `DEBUG=False`, restrict `ALLOWED_HOSTS`, CORS, and CSRF origins, configure email, and remove all mock/test payment paths. **A `backend/.env` file is present and tracked in this repository snapshot. Do not copy its contents into documentation, images, issue reports, or production; audit it and rotate any real credentials it may contain.** Use a proper secret manager or untracked deployment environment instead.

## Tests and build checks

From `backend/` with the virtual environment activated:

```bash
python manage.py check
python manage.py test api --noinput
```

From `frontend/`:

```bash
npm run build
npm run lint
```

**Audit snapshot:** backend `check` passed and the API test suite passed (47 tests). The frontend production build completed with a large-chunk warning (>500 kB). The frontend lint command currently exits non-zero (173 errors and 19 warnings in the audited run); lint debt was not changed as part of this documentation task. Re-run the checks after changes because these counts can change.

## Docker and helper scripts

`docker compose up --build` is available as a local stack scaffold, but it is not a production deployment configuration:

- The backend container runs `makemigrations`, `migrate`, and Django's development `runserver` at container startup.
- The Compose database uses hard-coded local development settings; replace them and use managed secret configuration outside a disposable local environment.
- The frontend image builds static assets in the Docker build stage and serves them with default Nginx. Compose supplies `VITE_API_BASE_URL` as a runtime container environment value, which does not rewrite the already-built JavaScript bundle. The Nginx image has no `/api` reverse-proxy configuration, while the production Vite client defaults to relative `/api` requests. As checked in, the containerized frontend/backend API path is therefore not wired end-to-end without additional proxy/build configuration.
- The backend Dockerfile also starts Django `runserver`; it is not a hardened production server configuration.

On Windows 10/11, open the repository root in VS Code's PowerShell terminal and run:

```powershell
.\start.ps1
```

The PowerShell setup checks Python 3.10–3.12 and Node.js 20.19+/22.12+, creates `backend/.venv`, installs `backend/requirements.txt` and the frontend's locked npm packages, configures missing local `.env` files, runs Django checks and local migrations, then launches the API, workflow worker, and Vite. If a system runtime is missing, it offers to install Python 3.11 and Node.js LTS with `winget`; use `-InstallMissingTools` to skip the prompt. Stop or restart with `.\stop.ps1` and `.\restart.ps1` (the exact commands are also documented in the root README). The scripts call `npm.cmd` directly to avoid invoking the execution-policy-controlled `npm.ps1`, quote native process arguments for paths with spaces, check ports/health, and verify PID, start time, executable, and command line before stopping a process. If a later service fails to start, startup attempts to stop only services it started during that invocation; pre-existing managed processes and unmanaged listeners are left alone. Unmanaged listeners are never killed. Runtime files use `.pids\backend.json`, `.pids\workflow-worker.json`, `.pids\frontend.json`, and logs in `.logs\`; these paths are ignored by Git. A non-local database is not migrated unless the caller explicitly uses `-AllowRemoteDatabaseMigrations` after confirming the target is safe.

The Bash lifecycle commands remain available on Linux/macOS:

```bash
./start.sh
./stop.sh
./restart.sh
```

They locate the repository relative to the script, so they can be run from any working directory. Startup launches Django, the supervised workflow worker (15-second operator-dispatch and prepaid-expiry sweeps), and Vite. The backend interpreter is selected from `AGRIRENT_PYTHON`, the repository `.venv`, `backend/.venv`, `backend/venv`, or an available `python3`/`python`; the selected interpreter must have Django installed. The frontend uses the local Vite CLI, so run `npm ci` in `frontend/` first. Optional `AGRIRENT_*` bind hosts, ports, health URLs, timeouts, Python/Node executables, and PID/log directories can be set in the shell or `backend/.env`; the defaults are Django at `127.0.0.1:8000` and Vite at `0.0.0.0:5173`. Vite uses strict-port mode, retains its Host-header protections while allowing the Arena preview suffix `.e2b.app`, and sends the backend proxy to `AGRIRENT_BACKEND_ORIGIN`, which must be an HTTP(S) origin without credentials, path, query, or fragment.

The shell scripts keep `.pids/backend.pid`, `.pids/workflow-worker.pid`, `.pids/frontend.pid`, and matching logs under `.logs/`; the PowerShell scripts use JSON process records and separate stdout/error logs. `.pids/` and `.logs/` are ignored by Git. Both lifecycles check service health and avoid duplicates; the shell scripts additionally record process start times, and the PowerShell scripts verify process start time, executable, and command line. If a port is occupied by an unrecognized process, the scripts leave it untouched. Restart stops first and aborts rather than starting a duplicate when a service cannot be stopped safely.

**Permanent maintenance rule:** whenever code, configuration, dependencies, ports, or project paths change, review `start.sh`, `stop.sh`, `restart.sh`, `setup.ps1`, `start.ps1`, `stop.ps1`, and `restart.ps1` for compatibility; update any affected behavior and run shell syntax, PowerShell parsing, and relevant lifecycle smoke tests before considering the change complete.

## Operational and security checklist

Before a public or production launch:

1. **Remove unsafe defaults.** Django settings default to debug/permissive host and CORS behavior and include development fallback values. Configure secrets and explicit trusted origins; verify TLS, secure cookies/headers, logging, and production static/media serving.
2. **Audit tracked configuration.** `backend/.env` is tracked in this snapshot. Review repository history and rotate any credentials that were ever real; keep secret configuration out of source control.
3. **Enforce identity and role policy.** Registration currently issues tokens for an active/verified user before any mandatory email verification. Login does not require email verification. Add a production identity-verification flow if needed.
4. **Add object-level API authorization.** `IsAuthenticated` is not sufficient by itself. Test every read/write route with another Farmer, Owner, Operator, and Admin; scope queries and mutation checks to the intended participant/owner. Review the damage route in particular.
5. **Do not assume PostgreSQL RLS is ready.** Migration `0007_supabase_rls_policies.py` enables RLS on four tables but defines no row-level policies. Confirm database-role behavior and add/test policies before relying on RLS.
6. **Harden payments before accepting money.** Remove synthetic orders and unsigned verification paths, require webhook validation, implement provider-backed refunds, reconcile payment events idempotently, and integrate actual settlement/escrow only with a supported provider and reviewed legal/compliance design.
7. **Protect media and personal data.** Uploads use local Django storage, not cloud object storage. Configure durable private storage, access control, retention, backup, and malware/content validation for any real user uploads. Review KYC/phone/location fields and minimize collection.
8. **Separate demo behavior from real workflows.** Disable mock fallback in production, mark synthetic weather/recommendations/damage/ledger/escrow data clearly, and ensure users cannot mistake local demo state for server-confirmed records.
9. **Treat seed scripts as destructive/demo-only.** `backend/seed.py` deletes existing user/equipment/booking-related data before creating sample records. `backend/seed_demo_accounts.py` creates accounts with shared demo authentication data. Do not run these against a shared or production database, and do not publish the credentials/codes documented in demo material.
10. **Review release and deployment wiring.** Use migrations generated/reviewed during development, a production WSGI/ASGI server, correct static/media handling, an explicit API reverse proxy or build-time API origin, backups, and monitored health checks. The checked-in Compose stack and helper scripts are for local development only.

## Source references

For implementation detail, start with `backend/api/urls.py`, `backend/api/models.py`, `backend/api/serializers.py`, `backend/api/views.py`, `backend/api/workflow_service.py`, `backend/api/pricing_engine.py`, `backend/api/payment_views.py`, `backend/api/operator_views.py`, `backend/ai/`, `frontend/src/context/AuthContext.jsx`, and the corresponding dashboard/component under `frontend/src/`.
