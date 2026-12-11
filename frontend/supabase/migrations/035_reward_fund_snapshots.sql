-- ============================================================
-- 035_reward_fund_snapshots.sql: the public reward funds' hourly record
--
-- .github/workflows/reward-funds-record.yml (frontend/scripts/reward-funds-record.mjs)
-- writes one row per pool per hour: who holds what in each staking pool (boosted weight),
-- standard pool (LP tokens) and range pool (in-range liquidity), plus each pool's
-- protocol-fee counters. Each month frontend/scripts/reward-funds-build.mjs sums the
-- staking rows into share x hours and turns the staker fund's coins into claim lists; the
-- standard and range rows tell it which coins our pools trade. (The LP fund has no lists
-- since 2026-12-10: range-pool reward rounds pay it, frontend/scripts/lp-reward-round.mjs.)
--
--   hour      the hour recorded, on the hour (UTC)
--   pool      the pool's address
--   kind      ladder (staking), cpswap (standard) or range
--   mints     the coin a staking pool stakes, or a pool's two coins
--   holders   { wallet: amount } as decimal strings, every holder that hour
--   fees      a pool's protocol-fee counters (token 0, token 1), raw; null for staking
--   rates     a pool's protocol and fund rates (millionths of its trade fee)
--   decimals  each coin's decimals
--
-- Public on purpose: everything here is read from the chain, and anyone may read the
-- rows back to recheck a month's list. Only the service role writes.
--
-- Apply by hand in the Supabase SQL editor (docs/TODO_OPERATOR.md). Needs the ledger,
-- public.schema_migrations (000_base_schema.sql section 0). Touches no other table.
-- Idempotent: re-running it is safe. Until it runs, the workflow's write is refused and
-- the run goes red; nothing else changes.
-- ============================================================

CREATE TABLE IF NOT EXISTS reward_fund_snapshots (
  hour        timestamptz NOT NULL,
  pool        text        NOT NULL,
  kind        text        NOT NULL,
  mints       text[]      NOT NULL,
  holders     jsonb       NOT NULL,
  fees        text[],
  rates       jsonb,
  decimals    int[],
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hour, pool)
);

ALTER TABLE reward_fund_snapshots DROP CONSTRAINT IF EXISTS reward_fund_snapshots_shape;
ALTER TABLE reward_fund_snapshots
  ADD CONSTRAINT reward_fund_snapshots_shape
  CHECK (
    kind IN ('ladder', 'cpswap', 'range')
    AND date_trunc('hour', hour) = hour
    AND length(pool) BETWEEN 32 AND 44
    AND jsonb_typeof(holders) = 'object'
    AND cardinality(mints) BETWEEN 1 AND 2
    AND (kind = 'ladder' OR (cardinality(fees) = 2 AND rates IS NOT NULL))
  );

CREATE INDEX IF NOT EXISTS reward_fund_snapshots_pool_hour ON reward_fund_snapshots (pool, hour);

-- RLS on: anyone may read, only the service role (which bypasses RLS) writes.
ALTER TABLE reward_fund_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON reward_fund_snapshots FROM anon, authenticated;
GRANT SELECT ON reward_fund_snapshots TO anon, authenticated;
GRANT SELECT, INSERT ON reward_fund_snapshots TO service_role;
DROP POLICY IF EXISTS reward_fund_snapshots_read ON reward_fund_snapshots;
CREATE POLICY reward_fund_snapshots_read ON reward_fund_snapshots FOR SELECT TO anon, authenticated USING (true);

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '035_reward_fund_snapshots.sql',
  'reward_fund_snapshots created for the reward funds hourly record (reward-funds-record.yml): RLS on, anon/authenticated SELECT only, service_role SELECT/INSERT only.'
)
ON CONFLICT (filename) DO NOTHING;

-- Without this the REST API keeps answering "no such table" (PGRST205) and the monthly builder reads nothing.
NOTIFY pgrst, 'reload schema';
