-- ============================================================
-- 038_analytics_events_event_id.sql: one row per event, and the server's time
--
-- WHY
-- ---
-- The 2026-12-16 look at analytics_events found two faults in what it stores:
--
--   * 21 rows were the same event stored twice: a batch the browser sent again (a
--     beacon on leaving the page, a retry after a lost answer) after the first had landed.
--   * 37 rows said the event happened after we received it: occurred_at was the
--     browser's clock, and a browser's clock can be ahead of ours.
--
-- So, from api/analytics.js's change of the same pull request on:
--
--   * every event carries client_event_id, a random UUID the browser makes for it
--     (src/lib/analytics.ts). It is random per event, never per visitor, and joins
--     nothing. The unique index below makes a second copy a no-op: the endpoint
--     inserts with ON CONFLICT (client_event_id) DO NOTHING.
--   * occurred_at is the server's time, stamped on receipt. The browser's clock is
--     kept beside it in client_occurred_at and decides nothing.
--
-- The rows already stored are moved to the same shape: the browser's time goes to
-- client_occurred_at and occurred_at takes received_at, the database's own time of
-- receipt. Nothing is deleted: the 21 older repeats have no event id and stay.
--
-- BEFORE THIS RUNS the endpoint stores the old shape (the browser's time in occurred_at,
-- no event id, repeats kept) and logs once that 038 is missing. Nothing is lost either way.
--
-- PRIVACY: no new kind of data. A random id per event is not a person, a wallet or a
-- session; PrivacyPage section 5 names it. anon and authenticated stay at nothing.
--
-- PREREQUISITES: 013_analytics_events.sql (stops with a plain message without it) and
-- public.schema_migrations (000 section 0). Run in the Supabase SQL editor, never
-- `supabase db push`. Idempotent: re-running it is safe.
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.analytics_events') IS NULL THEN
    RAISE EXCEPTION 'analytics_events does not exist. Apply 013_analytics_events.sql first, then this file. Nothing was changed.';
  END IF;
END
$$;

ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS client_event_id uuid;
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS client_occurred_at timestamptz;

-- One row per event id. NULLs (the rows from before) never collide. A plain unique index,
-- not a partial one, so PostgREST's on_conflict=client_event_id can name it.
CREATE UNIQUE INDEX IF NOT EXISTS analytics_events_client_event_id_key
  ON analytics_events(client_event_id);

-- The rows from before: the browser's time moves beside the server's. Only rows not yet
-- moved (client_occurred_at is null), so a second run changes nothing: the endpoint
-- always sends client_occurred_at once this has run.
UPDATE analytics_events
   SET client_occurred_at = occurred_at,
       occurred_at = received_at
 WHERE client_occurred_at IS NULL;

-- A row that arrives without its own stamp still gets the server's time.
ALTER TABLE analytics_events ALTER COLUMN occurred_at SET DEFAULT now();

COMMENT ON COLUMN analytics_events.occurred_at IS 'When our server received the event (from 038 on; rows before were moved to this shape).';
COMMENT ON COLUMN analytics_events.client_occurred_at IS 'The browser''s clock when it made the event. Kept for reading only: it can be wrong.';
COMMENT ON COLUMN analytics_events.client_event_id IS 'Random per event, made by the browser, so a batch sent twice is stored once. Not a person or a session.';

-- The endpoint's ON CONFLICT ... DO NOTHING needs nothing beyond 013's INSERT; the
-- one-time UPDATE above runs as the editor's role. anon/authenticated: nothing, as before.
NOTIFY pgrst, 'reload schema';

INSERT INTO public.schema_migrations (filename, note)
VALUES (
  '038_analytics_events_event_id.sql',
  'analytics_events: client_event_id (unique) and client_occurred_at; occurred_at is the server''s time, earlier rows moved to that shape. anon/authenticated unchanged (nothing).'
)
ON CONFLICT (filename) DO NOTHING;

-- VERIFICATION, read-only:
--
-- select filename, applied_at from public.schema_migrations
--  where filename = '038_analytics_events_event_id.sql';          -- one row
--
-- select count(*) from analytics_events where occurred_at > received_at + interval '1 second';
--                                                                 -- 0
--
-- select count(*) from analytics_events where client_occurred_at is null;
--                                                                 -- 0
--
-- select indexname from pg_indexes
--  where tablename = 'analytics_events' and indexname = 'analytics_events_client_event_id_key';
--                                                                 -- one row
--
-- select grantee, privilege_type from information_schema.role_table_grants
--  where table_name = 'analytics_events' and grantee in ('anon','authenticated');
--                                                                 -- zero rows
