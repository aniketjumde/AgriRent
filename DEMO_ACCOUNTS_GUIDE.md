# Pune local demo accounts

These credentials are fictional and for an isolated local demo only. Never use them on a public or production deployment. The Quick Access buttons are hidden unless the frontend is started with `VITE_ENABLE_PUNE_DEMO=true`; they fill the sign-in form, they do not authenticate automatically. Point this frontend only at the dedicated demo server.

| Quick Access | Username | Password |
| --- | --- | --- |
| Farmer | `demo_farmer_01` | `PuneDemo!2026` |
| Owner | `demo_owner_01` | `PuneDemo!2026` |
| Operator | `demo_operator_01` | `PuneDemo!2026` |
| Admin | `demo_admin` | `PuneDemo!2026` |

Admin is created only when the isolated database has no active superuser. Existing administrators and their passwords are preserved; if a superuser already exists, `demo_admin` may not exist. Use the preserved administrator instead. All other seeded users have the same password: farmers `demo_farmer_01`–`20`, owners `demo_owner_01`–`15`, operators `demo_operator_01`–`30`.

## Start and reset

With Python dependencies installed and no remote database settings, from the repository root:

```sh
cd backend
export AGRIRENT_USE_DEMO_DB=1 DEBUG=True
python manage.py migrate
python manage.py reset_seed_pune_demo --confirm-reset-demo
python manage.py runserver 0.0.0.0:8000
```

In another terminal:

```sh
cd frontend
npm ci
VITE_ENABLE_PUNE_DEMO=true npm run dev
```

The reset is **destructive to all app data in `backend/demo.sqlite3`**, not merely records created by the seed. It checks its target, backs it up in `.demo_backups/`, preserves admin users and leaves the schema intact. Never put real data in the demo database. The unclassified tracked `backend/db.sqlite3` has not been reset; a local backup was made separately. Neither backup nor demo DB should be committed. The retired `seed.py` and `seed_demo_accounts.py` refuse to run. Browser-local mock mode has been retired rather than silently using obsolete records or simulated payment success. Sign out of any old mock session to use the real API; browser storage is not deleted.

The seed starts with 20 farmers, 15 owners, 30 operators, 60 listings, and no bookings, assignments or payment records. Operators start offline with no GPS. They must go online with location permission; a location report expires for matching after 15 minutes, so updates are needed. This measures server receipt time, not proof that the device position is genuine. Listings use illustrative type-level images and fictional town-centre coordinates, not verified asset locations. See `DEMO_PUNE_DATA.md` and image credits for details.

Bookings require full upfront verified payment before owner approval. No live payment has been made; automated end-to-end API coverage uses a mocked gateway. Live gateway, actual browser flows, real GPS and production data are not verified by the demo seed.

Known limitation: the existing owner add-listing form does not collect coordinates and the backend model still has legacy Coimbatore defaults. Seeded Pune listings explicitly provide their own coordinates, but do not use the add-listing form for real locations until this is fixed. Historical migrations, unclassified records, and legitimate multi-region content have not been erased.
