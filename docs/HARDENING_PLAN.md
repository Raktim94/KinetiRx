# Hardening plan (issues #13–#44, started 2026-12-29)

Release policy for this work: push to `main`, then release a new version (images and `.deb`). No live deploy without a separate request.

## Backend (done, tested with `TEST_DATABASE_URL`)
- #13 #28 #39 #40 `POST /api/checkout`: atomic, server-priced, idempotent; integer stock units; returns against invoice lines
- #23 collections and payment ledger; #38 #41 per-date versioned register; #18 recall and dispensed-from
- #31 row errors; #35 purchase-order numbers; #42 restore drill; safe restore of older backups; #14 #15 store settings

## Status 2026-12-29: paused on branch `hardening-wip`, not merged
Do not merge or release yet: Due-Khata collection and the Daily Sales register still use the old
client-side writes, which the new server refuses or ignores. Next: wire both to `dueApi.collect` and
the versioned register API, load `setRegion()` from settings, then browser-test POS.

## Frontend (in progress)
POS, due collection, register, sync states (#19 #36), exports (#32 #34), purchase orders (#30 #33 #35),
import/OCR (#24 #25), passwords (#29), snapshots (#26), change (#27), expiry (#37), cash (#43), reorder (#44),
phones (#16), locale/tax (#14 #15), loading (#20), docs/fit (#21)

## Upgrade notes
Migrations 0012–0015 run at start-up. Back up first. Old columns and `daily_register` are kept.
