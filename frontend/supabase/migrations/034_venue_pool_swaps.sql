-- ============================================================
-- 034_venue_pool_swaps.sql: a row for each swap in our Solana pools, for the brick's count
--
-- The brick's read (frontend/api/_lib/brick.js, GET /brick/<pool>-<wallet>.json) answers
-- `trades`: the swaps through one pool since a wallet's shares went in. The volume counter
-- (frontend/scripts/venue-volume.mjs, every five minutes and hourly) already reads each of
-- our pools' swaps; it now keeps one row for each here, before its cursor moves past it.
--
--   pool        the pool's address
--   signature   the swap's transaction (one row per pool and transaction, as the volume
--               counts it)
--   block_time  the chain's time of the swap, unix seconds
--
-- Which pools are kept since when is in the counter's own row (venue_volume, source
-- solana-pools, cursor.kept), written with its cursor in one request. A row is a fact read
-- from the chain, so writing one twice changes nothing (the key refuses the second).
--
-- Apply this first, then merge the code that keeps the rows. Merged before it, every count
-- reads old transactions it cannot use until this is in. Until both are in, nothing breaks:
-- the volume counts as always and the brick answers trades null. The counter marks every pool
-- within three five-minute runs of both being in (12 a run). Then Actions > "Venue pool swaps
-- backfill" > Run workflow: it keeps every swap from before the counter began, so a brick lit
-- before then gets its count too.
--
-- Not in the weekly backup: a lost table is rebuilt by that backfill.
--
-- Apply by hand in the Supabase SQL editor (docs/TODO_OPERATOR.md). Needs the ledger,
-- public.schema_migrations (000_base_schema.sql section 0). Touches no other table.
-- Idempotent: re-running it is safe.
-- ============================================================

CREATE TABLE IF NOT EXISTS venue_pool_swaps (
  pool        text   NOT NULL,
  signature   text   NOT NULL,
  block_time  bigint NOT NULL CHECK (block_time > 0),
  PRIMARY KEY (pool, signature)
);

-- The brick asks one pool's swaps after one time.
CREATE INDEX IF NOT EXISTS venue_pool_swaps_pool_time ON venue_pool_swaps (pool, block_time);

-- RLS on with no policy: no browser reads or writes this table. The counter writes and the
-- brick's read counts, both as service_role, which bypasses RLS.
ALTER TABLE venue_pool_swaps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON venue_pool_swaps FROM anon, authenticated;
GRANT SELECT, INSERT ON venue_pool_swaps TO service_role;

-- Without this the table exists and PostgREST answers PGRST205 (014's header).
NOTIFY pgrst, 'reload schema';

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '034_venue_pool_swaps.sql',
  'venue_pool_swaps created for the brick''s count of trades (one row per swap in our Solana pools, kept by the volume counter): RLS on, no policies, anon/authenticated revoked, service_role SELECT/INSERT only.'
)
ON CONFLICT (filename) DO NOTHING;

-- VERIFICATION, read-only:
--
-- select filename, applied_at from public.schema_migrations
--  where filename = '034_venue_pool_swaps.sql';                  -- one row
--
-- select relrowsecurity from pg_class where relname = 'venue_pool_swaps';  -- true
--
-- After the next five-minute count:
-- select pool, count(*), min(block_time), max(block_time) from venue_pool_swaps group by pool;
-- select cursor->'kept' from venue_volume where source = 'solana-pools';   -- a mark per pool
