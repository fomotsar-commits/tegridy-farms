-- ============================================================
-- 036_messages_close_open_insert.sql: nobody posts in the chat as somebody else
--
-- ALREADY APPLIED in production on 2026-12-16 (by hand, SQL editor, as written below;
-- the ledger row at the bottom went in the same transaction). This file is the record,
-- and it is idempotent, so a restore or a re-run converges on the same state.
--
-- WHAT WAS WRONG
--   The live `messages` table still carried the original raw-SQL policy
--
--     "Anyone can insert"  PERMISSIVE  TO public
--     WITH CHECK (char_length(text) <= 280 AND char_length(author) <= 42)
--
--   beside "Verified can insert" (author = the SIWE JWT's wallet). PostgreSQL ORs
--   permissive policies for the same command, so the effective rule was the length check
--   alone: anyone holding the publishable key from the site's bundle could post with ANY
--   `author`, skipping SIWE and the holder gate in api/supabase-proxy.js. 001 drops this
--   policy, but 001 aborts partway when re-run (RESTORE.md), and 015 swept the same class
--   on four other tables and not this one. Nothing in this repo ever re-created it.
--
--   It was used: from 2026-12-11 17:45Z to 2026-12-12 19:25Z one post every 30 s in the
--   Jungle Bay chat, 315 in all under 264 made-up authors, each linking a look-alike
--   "claim" site and asking for "one free signature" (a wallet-drain lure). Probe posts
--   ("rls-check", "canary", "operator spoof" under the deployer's address, back-dated
--   rows) ran from 2026-12-11 to 2026-12-16 15:29Z.
--
-- WHAT THIS DOES
--   1. Drops the open policy. "Verified can insert" is then the only INSERT policy.
--   2. Revokes INSERT on messages from anon. A real post is made by the proxy with the
--      SIWE JWT, whose role is `authenticated` (api/auth/siwe.js), so anon never needs it.
--
--   Checked on production right after, inside a block that raised and rolled back:
--     a signed-in wallet posting as itself ........... allowed
--     a signed-in wallet posting as another author .... refused (row-level security)
--     the publishable key ............................. refused (permission denied)
--   and from outside, POST /rest/v1/messages with the publishable key answers
--   401 42501 "permission denied for table messages". Reads stay public, as designed.
--
-- NOT IN THIS FILE: the 331 rows that were in the table on 2026-12-16 (every one an
-- attack post or a probe) were moved to slug `quarantine-2026-12-16`, so no chat shows
-- them. That is a one-off data step, not schema, and it is not repeated on a restore.
-- A full copy of the rows as they were was kept outside the repo before the move.
--
-- Apply by hand in the Supabase SQL editor. Needs the ledger, public.schema_migrations
-- (000_base_schema.sql section 0). Touches only `messages`.
-- ============================================================

BEGIN;

DROP POLICY IF EXISTS "Anyone can insert" ON public.messages;
REVOKE INSERT ON public.messages FROM anon;

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '036_messages_close_open_insert.sql',
  'Closed the chat write hole found 2026-12-16: dropped the legacy PERMISSIVE "Anyone can insert" policy on messages (OR-ed with "Verified can insert", it let the public key post as any author) and revoked INSERT from anon. Posts now need the SIWE JWT (role authenticated) whose wallet equals the author.'
)
ON CONFLICT (filename) DO NOTHING;

COMMIT;

-- VERIFICATION, read-only:
--
-- select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'messages';
--   -- "Anyone can read", "Anyone can read messages", "No direct updates", "Verified can insert"
--
-- select has_table_privilege('anon', 'public.messages', 'INSERT');   -- false
--
-- select * from public.audit_open_writes();   -- 037: no row names messages
