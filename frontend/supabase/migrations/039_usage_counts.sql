-- ============================================================
-- 039_usage_counts.sql: totals per day, nothing about anyone
--
-- WHY
-- ---
-- Three numbers the venue could not see (2026-12-16):
--
--   * how often the site is opened, by everyone, consent or not. analytics_events only
--     holds visitors who said yes, so it has no denominator. The browser sends one bare
--     request per page load (src/lib/visitCount.ts) and api/analytics.js adds one to the
--     day's "visit" total. From the date the Privacy page's notice names (2027-01-04).
--   * which quotes and swap builds fail in the /api proxies, and why: "proxy-fail", keyed
--     provider:call:reason (jupiter:build:http-5xx). The proxy answers every refusal as a
--     502, so nothing else can tell a rate limit from an outage.
--   * how many swaps are built without the venue's fee: "proxy-build", keyed
--     provider:call:fee|no-fee (jupiter:build:no-fee), with the ones that carry it beside.
--
-- SHAPE: a day, a name, a key, a number. No IP, no user agent, no cookie, no id, no
-- wallet: there is no column that could hold one, and the CHECK keeps a name and a key
-- lowercase and at most 31 characters, shorter than any wallet address (32 and up).
--
-- Writes come only from the server, as service_role, through bump_usage_count (one
-- statement: insert the day's row or add one to it). RLS is on with no policies, and
-- anon and authenticated get nothing, on the table or the function.
--
-- BEFORE THIS RUNS the calls are refused (PGRST202), logged once per instance, and the
-- answers they ride on are unchanged (api/_lib/usageCount.js never throws).
--
-- PREREQUISITES: public.schema_migrations (000 section 0). Independent of 038. Run in the
-- Supabase SQL editor, never `supabase db push`. Idempotent: re-running it is safe.
-- ============================================================

CREATE TABLE IF NOT EXISTS usage_counts (
  day   date   NOT NULL,
  name  text   NOT NULL,
  key   text   NOT NULL DEFAULT '',
  n     bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name, key)
);

ALTER TABLE usage_counts DROP CONSTRAINT IF EXISTS usage_counts_shape;
ALTER TABLE usage_counts
  ADD CONSTRAINT usage_counts_shape
  CHECK (
    name ~ '^[a-z0-9][a-z0-9:_-]{0,30}$'
    AND key ~ '^[a-z0-9:_.-]{0,31}$'
    AND n >= 0
  );

-- One call per count: today's (UTC) row for this name and key, plus one.
CREATE OR REPLACE FUNCTION public.bump_usage_count(p_name text, p_key text DEFAULT '')
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  INSERT INTO public.usage_counts (day, name, key, n)
  VALUES ((now() AT TIME ZONE 'utc')::date, p_name, coalesce(p_key, ''), 1)
  ON CONFLICT (day, name, key) DO UPDATE SET n = public.usage_counts.n + 1;
$$;

ALTER TABLE usage_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON usage_counts FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.bump_usage_count(text, text) FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON usage_counts TO service_role;
GRANT EXECUTE ON FUNCTION public.bump_usage_count(text, text) TO service_role;

NOTIFY pgrst, 'reload schema';

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '039_usage_counts.sql',
  'usage_counts (day, name, key, n) and bump_usage_count(): visit totals and /api proxy failure and fee totals. service_role only; anon/authenticated nothing.'
)
ON CONFLICT (filename) DO NOTHING;

-- VERIFICATION, read-only:
--
-- select filename, applied_at from public.schema_migrations
--  where filename = '039_usage_counts.sql';                        -- one row
--
-- select grantee, privilege_type from information_schema.role_table_grants
--  where table_name = 'usage_counts' and grantee in ('anon','authenticated');
--                                                                  -- zero rows
--
-- select grantee from information_schema.routine_privileges
--  where routine_name = 'bump_usage_count' and grantee in ('anon','authenticated','PUBLIC');
--                                                                  -- zero rows
--
-- READING IT:
--   select day, n from usage_counts where name = 'visit' order by day desc;
--   select day, key, n from usage_counts where name = 'proxy-fail' order by day desc, n desc;
--   select day, key, n from usage_counts where name = 'proxy-build' order by day desc;
