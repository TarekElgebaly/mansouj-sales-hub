# Phase 02A migration tests

Run the Phase 02A migration against an in-memory Postgres 17 (PGlite) built with
the live table shapes, twice, and check constraints, idempotency, RLS and the
guarded cron job. Nothing here touches the live database.

    mkdir -p /tmp/pg && cd /tmp/pg && npm i @electric-sql/pglite@0.3
    NODE_PATH=/tmp/pg/node_modules node supabase/tests/phase02a/migration.check.mjs supabase/migrations/20261205090000_phase02a_data_integrity.sql
    NODE_PATH=/tmp/pg/node_modules node supabase/tests/phase02a/cron.check.mjs supabase/migrations/20261205090000_phase02a_data_integrity.sql
