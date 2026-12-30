# Hardening plan (issues #13–#44, started 2026-12-29)

Release policy for this work: push to `main`, then release a new version (images and `.deb`). No live deploy without a separate request.

## Backend (done, tested with `TEST_DATABASE_URL`)
- #13 #28 #39 #40 `POST /api/checkout`: atomic, server-priced, idempotent; integer stock units; returns against invoice lines
- #23 collections and payment ledger; #38 #41 per-date versioned register; #18 recall and dispensed-from
- #31 row errors; #35 purchase-order numbers; #42 restore drill; safe restore of older backups; #14 #15 store settings

## Status 2026-12-30: wired and merged; see the open issues for what remains

## Frontend
POS, due collection, register, sync states (#19 #36), exports (#32 #34), purchase orders (#30 #33 #35),
import/OCR (#24 #25), passwords (#29), snapshots (#26), change (#27), expiry (#37), cash (#43), reorder (#44),
phones (#16), locale/tax (#14 #15), loading (#20), docs/fit (#21)

## Later on 2026-12-30

Fixed with tests: #30 #33 #34 #36 #37 #43 #45–#55. Browser tests live in `e2e/` and run in CI.

Still open: #14 tax profiles (needs target countries), #15 translations and right-to-left, #16 country picker and
legacy numbers, #19 retry state on other screens, #20 server pagination and dashboard summary (first sign-in still
loads all sales), #21 website, #56 online OCR default (owner decision).

Measured with 10,000 medicines and 100,000 sales: checkout API median 1 ms; search 317 ms; save to receipt 127 ms;
first sign-in 4.2 s (44 MB of sales, 1.7 MB gzipped).

## Upgrade notes
Migrations 0012–0018 run at start-up. Back up first. Old columns and `daily_register` are kept.
Rolling back 0016 needs duplicate batch barcodes cleared first (see its down file).

## Releasing 1.7.0

Not released yet. `Container images` failed with `permission_denied: write_package` on 2026-12-30. In GitHub, open each
package (`kinetirx-backend`, `kinetirx-frontend`) > Package settings > Manage Actions access > add this repository
with the **Write** role. Then:

1. `gh workflow run images.yml -f version=1.7.0`
2. Bump `casaos/docker-compose.yml` (both image tags, `version`, description) and the default in `deb.yml`.
3. `gh workflow run deb.yml -f version=1.7.0`
