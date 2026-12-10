# Local Pune dataset

See `DEMO_ACCOUNTS_GUIDE.md` for safe setup, reset, credentials, location selection and verified limitations. The dedicated `backend/demo.sqlite3` was newly migrated and seeded; its SQLite backup is in `.demo_backups/`. The tracked historical `backend/db.sqlite3` was not reset or migrated. Never use the guarded demo reset against real data.

The fictional dataset has 20 farmers, 15 owners, 30 operators, 60 approved listings and no seeded bookings, assignments or payments. Equipment coordinates are illustrative town centres; operators start offline without GPS. Six locally served machinery-type images are reused across listings and are illustrative rather than model-specific; see `frontend/public/images/demo/CREDITS.txt` for source and license information. No external cultivator image is used.

Migration 0030 removes the old model defaults and requires a supplied machinery position for new API listings. It does not rewrite existing records or historical migrations. Existing accounts and listings in unclassified databases still require a separate, non-destructive audit. Recognizing place names in other parts of India remains a supported feature, not seeded demo data.

Verification: the SQLite API suite ran 141 tests with one PostgreSQL-only test skipped. The Chromium browser logged in through all four Quick Access buttons and decoded images for all 60 listings. The Owner add/edit flow exercised simulated browser GPS, map selection, search and reverse geocoding using mocked provider responses; the temporary listing was removed. Neither a real geocoder nor production GPS, tiles, payments or PostgreSQL concurrency were tested. The frontend build passed; no production database was accessed.
