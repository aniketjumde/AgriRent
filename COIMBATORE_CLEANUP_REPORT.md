# Local Coimbatore machinery cleanup

## Scope

After confirmation, 14 equipment listings whose saved addresses explicitly contained Coimbatore (including the checked alternate spellings) were removed from the checked-in local `backend/db.sqlite3`. Matching was based on stored address text, not a geographic guess. No owner accounts were deleted; all three owners associated with the matched listings and their four other listings were retained. Other Tamil Nadu listings, historical migrations, Pune seed data and any deployed database were not changed.

## Dependent records and backup

Deleting the selected equipment required removing three associated bookings (one Pending and two Completed), one operator assignment and two equipment reviews. No related payment transactions, messages, booking quotes or assignment-history rows existed. This removal does not cancel any real-world booking or payment with an external provider; no external service was contacted.

Before deletion, a consistent SQLite backup was created and integrity-checked under the ignored, access-restricted `.demo_backups/before-coimbatore-cleanup-*.sqlite3`. It contains historical data and must be kept private. Existing backups were not deleted. Restore only after stopping applications that use the database and reviewing the consequences; restoring replaces subsequent local changes. This backup is not committed to Git.

## Verification and limitations

SQLite `quick_check` and `foreign_key_check` passed after cleanup. The 14 address matches fell to zero; retained user, equipment, booking, assignment, payment and review rows were checked against the backup and remained unchanged. There are 38 equipment listings left, including 26 with Tamil Nadu addresses that did not match the selected Coimbatore text. The original database is at an older migration level; it was not migrated as part of this cleanup. This operation affected only the checked-in local SQLite file, not any independently deployed database.
