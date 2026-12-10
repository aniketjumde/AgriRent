# Local Pune demo dataset

## Safety and scope

The checked-in `backend/db.sqlite3` contains historical users, bookings and payment records with no reliable demo marker. It was **not reset or migrated** because permission to remove unclassified records was not given. No production database was accessed. A separate, gitignored `backend/demo.sqlite3` was migrated and seeded instead. Resetting that file was tested twice; its consistent SQLite backups are in gitignored `.demo_backups/` with restricted permissions. These files may contain private data and must not be committed or uploaded.

For local development only, with no production/remote database environment variables set:

```sh
cd backend
export AGRIRENT_USE_DEMO_DB=1 DEBUG=True
python manage.py migrate
python manage.py reset_seed_pune_demo --confirm-reset-demo
python manage.py runserver 0.0.0.0:8000
```

The command refuses all database targets except the explicitly selected local `backend/demo.sqlite3`, requires DEBUG and the confirmation flag, and creates and validates a SQLite backup before making changes. It preserves active superuser/admin accounts while removing demo application data; if no active superuser exists it creates `demo_admin`. Existing admin accounts keep their passwords. The command is destructive within the dedicated demo database: do not put real data there. Backend and frontend must be running together; the static image paths are served by the frontend.

## Credentials and contents

- Password for all **newly seeded fictional accounts**: `PuneDemo!2026` (local demo only).
- Farmers `demo_farmer_01`–`demo_farmer_20`; owners `demo_owner_01`–`demo_owner_15`; operators `demo_operator_01`–`demo_operator_30`; local superuser `demo_admin` if created by the seed. Emails are the same usernames at `example.test`.
- 60 fictional listings, 30 fictional verified profiles, no bookings, assignments, payments or notifications. Each owner has four listings. Location coordinates refer to town centres, not real properties. Names, credentials, ratings, rates and verification are demonstration data, not real people or credentials.
- Operators start **offline, unavailable and without coordinates**. A demo operator must explicitly go online and submit a fresh location through the normal API/UI before matching; no live location is fabricated by the seed. Working-hours text is descriptive, not an enforced scheduling calendar.

## Images and limitations

Seven appropriately typed Creative Commons/public-domain illustrative photos are shared across listings; they are not photographs of the fictional assets or claims about real makes/models. Six are local; the cultivator uses a Commons-hosted URL because a full-resolution local copy was not available through the permitted tools. The 60 listings therefore do **not** have 60 unique model-specific photos. Credits, source URLs and license links are in `/images/demo/CREDITS.txt` and in listing descriptions. Other pre-existing fallback images were not removed because their ownership/use by the rest of the app was not established. Review the licensing and obtain accurate model-specific photographs before a real deployment.

## Actual verification

The dedicated DB was migrated, backed up and seeded twice; inspection found 20 farmers, 15 owners, 30 operators, 60 available listings, one demo admin, and zero bookings/payments/notifications. Six local JPEGs returned HTTP 200 as `image/jpeg` from the frontend dev server. The remote cultivator URL and image rendering across dashboards were **not verified** in a browser; Wikimedia outbound access is unavailable from the runtime. Chromium is not installed with its required NSS libraries. Three isolated Django tests validate counts, credentials, relationships, local image signatures, nearby search, quote and the full booking/operator workflow with mocked Razorpay responses and locally generated signatures. No real payment was made. Full SQLite suite: 134 passed, one PostgreSQL concurrency test skipped. Frontend build and Django checks passed; existing datetime and bundle-size warnings remain.

## Current update

Quick Access now requires `VITE_ENABLE_PUNE_DEMO=true` and targets the four accounts in `DEMO_ACCOUNTS_GUIDE.md`; admin creation remains conditional. The obsolete client mock engine and guest catalog have been retired; backend outages do not silently fabricate browse or payment data. Existing browser storage and unclassified database records are not deleted. The original local SQLite database was backed up separately before creating the isolated demo database. Migration 0029 adds a separate server-received GPS timestamp: matching and nearby operator discovery reject location reports older than 15 minutes, including legacy rows with no timestamp. This does not authenticate the device or prove the GPS fix itself is fresh. The old verification paragraph above describes the earlier run; current run: 137 API tests, 136 passed and one PostgreSQL-only skipped, including all four Quick Access logins, GPS expiry, discovery and a mocked prepaid booking/operator journey. Frontend production build passed. No browser, live provider or PostgreSQL verification was performed in this update.

Known remaining issue: the pre-existing `Equipment` model still defaults missing listing coordinates and address to Coimbatore, and the existing owner add-listing form does not collect coordinates. Do not use that form to create real listings until explicit coordinate collection and validation replace those defaults. The original historical database and old migrations still contain Tamil Nadu data, intentionally preserved; multi-region place recognition and regional informational content also remain. The Pune seed itself supplies explicit coordinates and does not use those model defaults.
