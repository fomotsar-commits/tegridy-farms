-- ============================================================
-- 037_audit_open_writes.sql: one read-only question the robots can ask the database,
-- "can anybody write a table without being the wallet the row belongs to?"
--
-- WHY
--   The chat hole closed by 036 sat in production unseen for months: a legacy PERMISSIVE
--   policy OR-ed with the real one, so the real one did nothing. 015 found the same class
--   on four other tables on 2026-08-12 by reading pg_policies by hand, and missed this one.
--   The repo cannot see this drift (the hole was never in a migration), so the check has
--   to read the live catalogue. This function is that read; the "Open writes watch"
--   workflow calls it every hour with the service key and raises an alarm on any row.
--
-- WHAT IT REPORTS (one row per problem; no rows = nothing open)
--   1. A public table with row-level security OFF on which anon or authenticated holds
--      INSERT, UPDATE or DELETE: the grant alone is then the whole rule.
--   2. A PERMISSIVE INSERT/UPDATE/DELETE/ALL policy for public, anon or authenticated,
--      on a table where such a role holds that verb, whose expressions never read the
--      caller's WALLET claim (request.jwt.claims / auth.jwt() ->> 'wallet'), nor auth.uid().
--      `authenticated` counts as anybody, and a rule that reads only the token's role
--      counts as open: Supabase email sign-up (on as of 2026-12-16) mints an
--      `authenticated` token with no wallet in it. A policy whose every expression is
--      `false` (e.g. messages' "No direct updates") is a refusal and is not reported.
--   It reports, it changes nothing. SECURITY INVOKER: it reads only the catalogue,
--   which every role may read, so it needs no elevated rights.
--
-- WHO MAY CALL IT: service_role only (the watch). anon and authenticated are revoked,
-- so a stranger cannot use it as a map.
--
-- Apply by hand in the Supabase SQL editor. Needs the ledger, public.schema_migrations
-- (000_base_schema.sql section 0). Creates one function, touches no table.
-- Idempotent: re-running it is safe.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.audit_open_writes()
RETURNS TABLE (table_name text, problem text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
  WITH t AS (
    SELECT c.oid, c.relname, c.relrowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  ),
  writes AS (
    SELECT t.relname, r.role, v.verb
      FROM t
     CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
     CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) AS v(verb)
     WHERE has_table_privilege(r.role, t.oid, v.verb)
  )
  SELECT w.relname::text,
         'row-level security is OFF and ' || string_agg(DISTINCT w.role || ' can ' || w.verb, ', ')
    FROM writes w
    JOIN t ON t.relname = w.relname
   WHERE NOT t.relrowsecurity
   GROUP BY w.relname
  UNION ALL
  SELECT p.tablename::text,
         format('policy %L (%s, roles %s) is not tied to the signed-in wallet', p.policyname, p.cmd, p.roles::text)
    FROM pg_policies p
    JOIN t ON t.relname = p.tablename AND t.relrowsecurity
   WHERE p.schemaname = 'public'
     AND p.permissive = 'PERMISSIVE'
     AND p.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     AND p.roles && ARRAY['public', 'anon', 'authenticated']::name[]
     AND EXISTS (
       SELECT 1 FROM writes w
        WHERE w.relname = p.tablename
          AND (p.cmd = 'ALL' OR w.verb = p.cmd)
          AND (p.roles && ARRAY['public']::name[] OR w.role = ANY (p.roles::text[]))
     )
     AND NOT ((coalesce(p.with_check, '') || ' ' || coalesce(p.qual, '')) ~* '((request\.jwt\.claims|auth\.jwt\(\)).*''wallet''|auth\.uid\(\))')
     AND NOT (coalesce(btrim(p.qual), 'false') = 'false' AND coalesce(btrim(p.with_check), 'false') = 'false'
              AND (p.qual IS NOT NULL OR p.with_check IS NOT NULL))
   ORDER BY 1, 2;
$$;

REVOKE ALL ON FUNCTION public.audit_open_writes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.audit_open_writes() TO service_role;

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '037_audit_open_writes.sql',
  'audit_open_writes(): read-only list of public tables anybody can write (RLS off with a client write grant, or a permissive write policy not tied to the JWT wallet). service_role EXECUTE only; called hourly by the Open writes watch.'
)
ON CONFLICT (filename) DO NOTHING;

COMMIT;

-- Without this PostgREST answers PGRST202 for /rpc/audit_open_writes until its next reload.
NOTIFY pgrst, 'reload schema';

-- VERIFICATION, read-only:
--
-- select * from public.audit_open_writes();                      -- no rows
-- select has_function_privilege('anon', 'public.audit_open_writes()', 'EXECUTE');           -- false
-- select has_function_privilege('service_role', 'public.audit_open_writes()', 'EXECUTE');   -- true
