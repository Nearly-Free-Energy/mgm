-- The operations plugin's capture function (#133, A2-9): the one write that
-- stores an evidence record (docs/investigation-evidence.md E1-E4, E7, §6,
-- §8; ADR-007 decision 3). It follows 20261126190000_operation_records.sql,
-- which made the tables read-only to the API roles and added create and
-- transition.
--
--  1. What this adds: fn_operation_capture, the shape check it calls
--     (fn_operation_evidence_shape_error) with the value check that one calls
--     (fn_operation_evidence_value_ok), and two types for its answer
--     (operation_capture_disposition, operation_capture_result). No table,
--     policy or privilege on a table changes: the policy shape, the grants
--     and the guard triggers stay as 20261126190000 left them, so until A2-10
--     adds the result function and retention, capture, create and transition
--     are the only writes. Create is not touched here.
--
--  2. Who may call it, and in what order it checks: the same as
--     fn_operation_transition (that migration's header, items 5 and 6).
--     EXECUTE goes to authenticated alone and is revoked from PUBLIC, anon
--     and service_role; the function decides the caller only by auth.uid()
--     and user_can_access_microgrid, never by current_user, which inside it
--     is postgres. Order: a signed-in caller; the four arguments;
--     user_can_access_microgrid on the operation's microgrid (the row is
--     read FOR UPDATE, so a capture serializes with every other capture and
--     with a transition, E3); the plugin for the operation's organization;
--     the attempt key (a repeat); the operation's state; the records the
--     operation already holds; the document's binary size (the gate, item 8);
--     the content's shape; the window; the size; the budget. A caller without
--     access gets operations_forbidden before the plugin is asked, so it
--     learns nothing about the organization. After the access and plugin
--     checks the order is the evidence document's: the attempt-key lookup,
--     then the state check and the rest of E4, then the gate, then the shape
--     check and the date, then the zone comparison (O2), then the size bound
--     and budget (§8). The shape check and the date come before the zone
--     comparison because the comparison reads the window; a snapshot that is
--     malformed, or dated another day, is refused as evidence_shape_invalid
--     whatever zone it was read in, and leaves the operation running. A
--     document over the gate is judged too large without being read, so it
--     ends the operation whatever zone it carries.
--
--  3. What it returns. A refusal raises, as create and transition do, with
--     DETAIL the code (the codes below). The three ways an operation ends on
--     a capture do not raise, because a raise would roll the status change
--     back (investigation-evidence.md O4, §8): they commit it and return
--     disposition 'operation_failed' with the operation's status and failure
--     code and no record. A capture that stores a record returns disposition
--     'stored' with the record's id, outcome and size and the operation's
--     status after it, which is 'failed' with no_successful_read when the
--     record was the third without a successful read (E4), else 'running'. A
--     repeat of an attempt key returns disposition 'repeated' with the
--     stored record's id, outcome and size and the operation's current
--     status and failure code, whatever the state and whatever content the
--     repeat carries: the stored record is the answer, and a repeat with
--     other content is not compared, since E4 makes the key the identity of
--     the attempt. A repeat is still refused for a caller without access and
--     while the plugin is off (E1). The record's content is read back through
--     the evidence table's own SELECT policy.
--
--  4. Refusal codes (SQLSTATE; DETAIL the code, the message starting with it):
--       operations_unauthenticated   42501  no signed-in person
--       operation_request_invalid    22023  an argument is NULL
--       operations_forbidden         42501  no such operation, or no access
--       operations_disabled          55000  the plugin is off for the organization
--       operation_not_running        55000  the operation has ended (E3)
--       operation_read_captured      55000  a successful read is already stored (E4)
--       operation_capture_limit      55000  three records are already stored (E4)
--       evidence_shape_invalid       22023  the content fails E7; the message
--                                           names the check after the code
--     operation_capture_limit is a backstop: a third record without a read
--     ends the operation in the same call that stores it, so a running
--     operation does not hold three; only a writer that skips this function
--     (the table owner) can make one. The three failures that end the
--     operation, stored as its failure code and returned, not raised, are
--     window_changed, evidence_too_large and evidence_budget_full, and the
--     one the record itself ends it with is no_successful_read.
--
--  5. The attempt key (E4). A key repeats within one operation, the table's
--     UNIQUE (operation_id, attempt_key) being the structural backstop; a
--     different key is a new attempt and a new record, at most three, at
--     most one of them a read (the partial unique index, the other
--     backstop). A read that ends before the day did (window_not_closed)
--     is never sent: the step stores nothing for it, so the function has no
--     case for it. The database does refuse a read holding fewer bins than
--     a day of 23 to 25 hours has (item 7), which a direct caller could
--     otherwise store as the operation's one read.
--
--  6. The shape check (E7), fn_operation_evidence_shape_error: a pure
--     function of the content and the outcome that returns NULL for content
--     of the form site-day-evidence/1 (src/lib/metering/site-day-evidence.ts,
--     evidence §4) and a short name for the first check it fails otherwise.
--     It checks structure and the kind of every value, not the values: the
--     numbers' range first (below); the schema name; the snapshot's top-level
--     keys, exactly SITE_DAY_TOP_KEYS; the closed units map, exactly; the
--     params and by objects' keys and their number kinds; the window's
--     keys, date shape, zone value, resolution and caveat (present exactly
--     when zone is fallback); the item keys, each from evidence §4's key
--     table, with every item's c one of the kinds its key may hold and its k
--     the one its key has; the keys of every item's body, exactly the ones
--     the closed schema gives it; the kind of each value in it (a count, a
--     pair of bins, a reading, a range list, a pointer, a number or null, a
--     device id, a closed word); the outcome agreeing with the content (a
--     read holds the keys every successful read holds, no `read` item, and a
--     window with t0 and bins; a refused read holds only source items and
--     `read`, and a window with neither); each series null or as long as the
--     bins read; the edge, component and device ids a snapshot copies
--     matching the stored-id pattern (OPENEMS_ID_PATTERN, the one 20261124160100
--     checks on new rows) or the uuid shape, so that an id is never stored
--     unchecked (§4 "Closed schema"); the pointers, each of the pointer
--     grammar and resolving to the value it repeats, or to a range; and
--     last, that every string in the snapshot is one word of 1 to 64 letters,
--     digits and `_ . : / % -`, so that it holds no message text. Beyond the
--     evidence document's list it bounds nesting and key length: no value
--     deeper than six levels below the snapshot (the deepest @1 holds is a
--     no-data range's pointer, at six), and every key of 1 to 64 characters
--     from letters, digits, `_` and `-`.
--     The numbers' range and scale: every number lies within 1e30 of zero
--     and, if it is not zero, at least 1e-30 from it, and none has a scale
--     (digits after the point) over 48. jsonb keeps a number as a numeric and
--     prints it in full, so a request of a few kilobytes of numbers written
--     with large exponents would otherwise come out as gigabytes of text
--     wherever the content is printed (the size count, item 8). The range
--     alone is not enough: a numeric keeps the display scale of its input,
--     zero included, so `0e-16383` (8 characters) prints as 16,385 and is
--     within every magnitude bound. The scale bound is read without printing
--     (a number cast from jsonb to numeric, then scale()), and 48 is 1e-30
--     written with 17 significant digits (46) plus margin, so every number
--     a provider's double prints as is under it. With both, a number prints
--     in about eighty characters at most. A provider's reading is nowhere
--     near either end; if @1 comes to hold a value that is, revisit the
--     range, the scale and the gate together.
--     What it does not hold: the closed code lists (the `read` item's reason
--     and `from.code`) and the arithmetic of a snapshot's ranges (`min`
--     against the ranges, the number of deciding readings against them) are
--     the capability's schema, not repeated here, and a caller that skips the
--     capability can store content of the right form with other values,
--     which evidence §2 "Who attests a fact" accepts for a caller with access
--     to the microgrid. So a stored snapshot is the capability's
--     siteDayEvidenceSchema only after it has been parsed through that: a
--     reader that trusts a stored snapshot as site-day-evidence/1 (A3's
--     view, a model under ADR-007 decision 6) parses it on read and refuses
--     one that fails, and A3 decides then whether the closed lists belong in
--     this check as well. A new key, k or cause is site-day-evidence/2, a new
--     schema name and a new migration here, never a loosening of this
--     function.

--  7. The window (O2). The shape check holds the window's date to the form
--     YYYY-MM-DD; the function then requires it to be the operation's date
--     (a refused read's date is always the operation's, evidence §4). The
--     zone comparison (O2) reads window.tz and window.zone, which a read
--     carries as the zone it used and a refusal carries as the zone it used
--     or the operation's when it stopped before the zone read: another zone,
--     or the same with the other zone value, ends the operation with
--     window_changed and stores nothing. A read's t0 and bins are held only
--     to bounds that need no time-zone arithmetic: t0 within the 26 hours
--     that local midnight can lie from the date's UTC midnight (UTC-12 to
--     UTC+14), bins from 276 to 300 (a day of 23 to 25 hours in 5-minute
--     bins). They are not compared with the day's exact start and length: the
--     capability computes those with the runtime's time-zone data, and an
--     exact comparison would refuse a good read whenever that data and this
--     database's tzdata disagree about a day's start. They do today: a
--     comparison of Intl's and Postgres's day starts and lengths for 15
--     zones over 2019 to 2026 differed on days whose local midnight is
--     repeated by a clock change (Havana, the Azores, Scoresbysund; Postgres
--     takes the later midnight, the capability the first) and wherever the
--     two data sets hold a zone's rules differently (Casablanca). If a
--     supported zone comes to have
--     a day outside 23 to 25 hours, or evidence stores a resolution other
--     than 5 minutes, revisit the bounds and fn_operation_evidence_shape_error's
--     resolution check together, in a new migration.
--
--  8. The size (§8). Two bounds. The count is the byte length of the
--     content's stored jsonb text, computed here from the argument, which the
--     caller cannot override: the size column is this count. Postgres prints
--     numbers differently from JSON.stringify (an exponent form is expanded),
--     so the count can exceed an estimate made in TypeScript; this one
--     decides. Content of 131072 bytes (128 KiB) is stored; one byte more
--     ends the operation with evidence_too_large. The count prints the
--     content, so it is made only after the shape check, whose number range
--     bounds what a number prints as (item 6), and after the gate: a
--     document whose pg_column_size, its binary form, is over 1 MiB (eight
--     times the bound) ends the operation with evidence_too_large before the
--     shape check scans it or anything prints it, so the work and the memory
--     a request costs are bounded by that size, not by what it claims. The
--     binary form of jsonb is at most about four times the text it prints
--     for any content the closed schema allows (measured on arrays of zeros
--     and of pairs, the densest: 4.0), so the gate refuses nothing the bound
--     would store. pg_column_size reads an argument as it arrives, which is
--     not compressed; if a caller other than the API roles passes a stored
--     value, it can read smaller than its size. If the bound changes, change
--     it here, in evidence §8 and in operation_capture.test.ts together, and
--     the gate with it.

--  9. The budget (§8). Counted bytes are the sizes of every evidence record
--     plus the result sizes of every completed operation (A2-10 writes
--     those), across all organizations. A capture that would take them over
--     40 MiB (41943040 bytes; the table's evidence is 50 MB in all, §8) ends
--     the operation with evidence_budget_full and stores nothing; a total of
--     exactly 40 MiB is allowed. The function reads every organization's
--     sizes and returns nothing about them beyond the one code. Writers are
--     serialized by a transaction-level advisory lock on a fixed key, held to
--     the end of the transaction, so concurrent captures cannot together
--     pass the budget; A2-10's result function takes the same lock before
--     it counts, or it and a capture could. LOCK ORDER, for every function
--     that takes both: the operation's row (FOR UPDATE) first, the advisory
--     lock second. A function that takes them the other way round deadlocks
--     with a capture. The function sets lock_timeout to 15 seconds, so one
--     stalled transaction holding the advisory lock refuses a waiting
--     capture with 55P03 (lock_not_available, which a caller reads as
--     try again) instead of holding up every organization's captures; the
--     scan under the lock is short, so 15 seconds is far above what an
--     healthy wait takes. If a capture's scan under the lock comes to take
--     seconds, revisit the budget count and this timeout. If a per-organization share
--     replaces the one budget (evidence Q5), this check and that lock change
--     with it. The count is a scan of both tables: at the budget's scale (a
--     few thousand rows) that is cheap; revisit if the bound is raised by
--     orders of magnitude.
--
-- 10. Who is recorded: captured_by is auth.uid() and cannot be supplied
--     (E2), and so are the operation's microgrid and organization, which
--     come from the operation row. The status changes the function makes
--     record the same person as ended_by (O3).
--
-- 11. Realtime, audit, restore: as 20261126190000 items 11 to 13; this adds
--     no table.
--
-- 12. Running release: nothing reads the function until A2-11's composer
--     calls it, so no cutover is needed.
--
-- 13. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_operation_capture(UUID, UUID, public.operation_evidence_outcome, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_operation_evidence_shape_error(JSONB, public.operation_evidence_outcome);
--       DROP FUNCTION IF EXISTS public.fn_operation_evidence_value_ok(JSONB, TEXT);
--       DROP TYPE IF EXISTS public.operation_capture_result, public.operation_capture_disposition;
--
-- Idempotent: CREATE ... IF NOT EXISTS (as a guarded DO block for types) and
-- CREATE OR REPLACE throughout, so a re-run converges on the same state.

-- ── Types ───────────────────────────────────────────────────────────────

DO $$ BEGIN
  CREATE TYPE public.operation_capture_disposition AS ENUM ('stored', 'repeated', 'operation_failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The answer of fn_operation_capture (header item 3). The record's id,
-- outcome and size are NULL when the operation failed with no record.
DO $$ BEGIN
  CREATE TYPE public.operation_capture_result AS (
    disposition      public.operation_capture_disposition,
    evidence_id      UUID,
    evidence_outcome public.operation_evidence_outcome,
    evidence_size    INTEGER,
    operation_status public.operation_status,
    failure_code     public.operation_failure_code
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── fn_operation_evidence_value_ok ──────────────────────────────────────
-- The value kinds the shape check holds an item body's leaves to (header
-- item 6). Pure and invoker, like the shape check: no API role calls it.
-- `count` a non-negative integer; `bins_pair` two of them; `carry_pair` a
-- negative integer and a number; `reading_pair` an integer and a number;
-- `ranges` a non-empty array of bins pairs; `pointer` an object holding
-- `ptr` alone and `pointer_v` one holding `ptr` and a number `v` (the
-- pointer's own string is the shape check's grammar, not judged here).

CREATE OR REPLACE FUNCTION public.fn_operation_evidence_value_ok(_v JSONB, _kind TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_a NUMERIC;
  v_b NUMERIC;
  v_e JSONB;
BEGIN
  IF _v IS NULL OR _kind IS NULL THEN
    RETURN false;
  END IF;

  IF _kind = 'count' THEN
    RETURN jsonb_typeof(_v) = 'number' AND (_v)::numeric >= 0 AND (_v)::numeric = trunc((_v)::numeric);
  ELSIF _kind IN ('bins_pair', 'carry_pair', 'reading_pair') THEN
    IF jsonb_typeof(_v) IS DISTINCT FROM 'array' OR jsonb_array_length(_v) <> 2
       OR jsonb_typeof(_v->0) IS DISTINCT FROM 'number' OR jsonb_typeof(_v->1) IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    v_a := (_v->0)::numeric;
    v_b := (_v->1)::numeric;
    IF _kind = 'bins_pair' THEN
      RETURN v_a >= 0 AND v_b >= 0 AND v_a = trunc(v_a) AND v_b = trunc(v_b);
    ELSIF _kind = 'carry_pair' THEN
      RETURN v_a < 0 AND v_a = trunc(v_a);
    END IF;
    RETURN v_a = trunc(v_a);
  ELSIF _kind = 'ranges' THEN
    IF jsonb_typeof(_v) IS DISTINCT FROM 'array' OR jsonb_array_length(_v) < 1 THEN
      RETURN false;
    END IF;
    FOR v_e IN SELECT e.value FROM jsonb_array_elements(_v) e LOOP
      IF NOT public.fn_operation_evidence_value_ok(v_e, 'bins_pair') THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  ELSIF _kind = 'pointer' THEN
    RETURN jsonb_typeof(_v) = 'object' AND _v ? 'ptr'
       AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(_v) k WHERE k <> 'ptr');
  ELSIF _kind = 'pointer_v' THEN
    RETURN jsonb_typeof(_v) = 'object' AND _v ?& ARRAY['ptr', 'v']
       AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(_v) k WHERE k <> ALL (ARRAY['ptr', 'v']))
       AND jsonb_typeof(_v->'v') = 'number';
  END IF;
  RETURN false;
END;
$$;

ALTER FUNCTION public.fn_operation_evidence_value_ok(JSONB, TEXT) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_evidence_value_ok(JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_evidence_shape_error ───────────────────────────────────
-- E7 (header item 6). Pure: it reads no table, so it needs no privilege and
-- no API role may call it; the definer function calls it as postgres.
-- Returns the name of the first failed check, NULL when the content has the
-- form. Each name is stable: operation_capture.test.ts expects them in the
-- message of evidence_shape_invalid.

CREATE OR REPLACE FUNCTION public.fn_operation_evidence_shape_error(
  _content JSONB,
  _outcome public.operation_evidence_outcome
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- evidence §4's item keys, and the keys a successful read always holds.
  c_item_keys CONSTANT TEXT[] := ARRAY[
    'src_battery', 'src_grid', 'src_load', 'src_pv', 'carry_in', 'series', 'timestamps',
    'dark_cut', 'dark_lowbat', 'dark_after_lowbat', 'no_data', 'meter_window',
    'meter_readings', 'meter_outcomes', 'm_unreadable', 'm_id_not_storable', 'summary', 'read'];
  c_read_keys CONSTANT TEXT[] := ARRAY[
    'src_battery', 'src_grid', 'src_load', 'src_pv', 'carry_in', 'series', 'timestamps',
    'meter_window', 'meter_readings', 'meter_outcomes', 'summary'];
  c_refused_keys CONSTANT TEXT[] := ARRAY['src_battery', 'src_grid', 'src_load', 'src_pv', 'read'];
  c_series_keys CONSTANT TEXT[] := ARRAY['soc', 'batW', 'gridW', 'gridV', 'loadW', 'pvW'];
  c_providers CONSTANT JSONB[] := ARRAY['"openems"'::jsonb, '"synthetic"'::jsonb];
  c_openems_id CONSTANT TEXT := '^[A-Za-z0-9_.:-]{1,64}$';
  c_uuid CONSTANT TEXT := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  c_pointer CONSTANT TEXT :=
    '^/items/(series/(soc|gridV)/(0|[1-9][0-9]{0,4})|carry_in/(soc|gridV)/1|dark_lowbat/ranges/(0|[1-9][0-9]{0,4}))$';
  v_window   JSONB;
  v_by       JSONB;
  v_params   JSONB;
  v_items    JSONB;
  v_key      TEXT;
  v_val      JSONB;
  v_sub      JSONB;
  v_text     TEXT;
  v_bins     NUMERIC;
  v_expected TEXT;
  v_obj      JSONB;
  v_target   JSONB;
  v_pair     JSONB;
  v_allowed  TEXT[];
  v_list     JSONB;
  v_elem     JSONB;
BEGIN
  IF jsonb_typeof(_content) IS DISTINCT FROM 'object' OR _outcome IS NULL THEN
    RETURN 'content';
  END IF;

  -- Numbers first, before anything prints the content as text: jsonb keeps a
  -- number as a numeric and prints it in full, so a few bytes of `1e131000`
  -- come out as 131 KB (header item 6). A number is within 1e30 of zero and,
  -- when not zero, at least 1e-30 from it, which leaves no value a provider
  -- reads out and bounds the text of every number to about eighty
  -- characters, together with the scale below.
  IF jsonb_path_exists(
       _content,
       'strict $.** ? (@.type() == "number" && (@ > 1e30 || @ < -1e30 || (@ != 0 && @ > -1e-30 && @ < 1e-30)))') THEN
    RETURN 'number_range';
  END IF;
  -- And the scale, zero included: a numeric prints every digit of the scale
  -- it was written with, so `0e-16383` prints as 16,385 characters whatever
  -- its magnitude. Cast to numeric, never to text, so the check prints
  -- nothing (header item 6).
  IF EXISTS (
       SELECT 1
         FROM jsonb_path_query(_content, 'strict $.** ? (@.type() == "number")') AS n(v)
        WHERE scale(n.v::numeric) > 48) THEN
    RETURN 'number_range';
  END IF;

  -- Nesting and keys. Level 0 is the content; a scalar inside items/series/soc
  -- is at level 4, the deepest @1 holds at level 6.
  IF jsonb_path_exists(_content, 'strict $.**{7 to last}') THEN
    RETURN 'depth';
  END IF;
  IF jsonb_path_exists(
       _content,
       'strict $.** ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[A-Za-z0-9_-]{1,64}$"))') THEN
    RETURN 'key';
  END IF;

  -- The snapshot's top-level keys: exactly evidence §4's, none missing.
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(_content) k
              WHERE k <> ALL (ARRAY['schema', 'window', 'units', 'by', 'params', 'items']))
     OR NOT (_content ?& ARRAY['schema', 'window', 'units', 'by', 'params', 'items']) THEN
    RETURN 'top_keys';
  END IF;

  IF _content->'schema' IS DISTINCT FROM to_jsonb('site-day-evidence/1'::TEXT) THEN
    RETURN 'schema';
  END IF;

  IF _content->'units' IS DISTINCT FROM
     '{"soc": "%", "w": "W", "v": "V", "meter": "Wh", "energy": "kWh", "pct": "%", "pos": "bin", "range": "min"}'::jsonb THEN
    RETURN 'units';
  END IF;

  -- params: the thresholds, five numbers; their values belong to the calc
  -- version, so only the keys and kinds are held.
  v_params := _content->'params';
  IF jsonb_typeof(v_params) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_params) k
                 WHERE k <> ALL (ARRAY['gridMinV', 'lowBatPct', 'meterTolMin', 'eveningStartH', 'lagMin']))
     OR NOT (v_params ?& ARRAY['gridMinV', 'lowBatPct', 'meterTolMin', 'eveningStartH', 'lagMin'])
     OR EXISTS (SELECT 1 FROM jsonb_each(v_params) e WHERE jsonb_typeof(e.value) <> 'number') THEN
    RETURN 'params';
  END IF;

  -- by: the calc version, a positive integer, and the provider's name, null
  -- only on a refused read (evidence §4 "A refused read").
  v_by := _content->'by';
  IF jsonb_typeof(v_by) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_by) k WHERE k <> ALL (ARRAY['calc', 'provider']))
     OR NOT (v_by ?& ARRAY['calc', 'provider'])
     OR jsonb_typeof(v_by->'calc') IS DISTINCT FROM 'number'
     OR (v_by->>'calc')::numeric <> trunc((v_by->>'calc')::numeric)
     OR (v_by->>'calc')::numeric < 1
     OR NOT (v_by->'provider' = ANY (c_providers)
             OR (_outcome = 'refused' AND v_by->'provider' = 'null'::jsonb)) THEN
    RETURN 'by';
  END IF;

  -- window.
  v_window := _content->'window';
  IF jsonb_typeof(v_window) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_window) k
                 WHERE k <> ALL (ARRAY['date', 'tz', 'zone', 'res', 't0', 'bins', 'caveat']))
     OR NOT (v_window ?& ARRAY['date', 'tz', 'zone', 'res']) THEN
    RETURN 'window';
  END IF;
  IF jsonb_typeof(v_window->'date') IS DISTINCT FROM 'string'
     OR (v_window->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN 'window_date';
  END IF;
  IF jsonb_typeof(v_window->'tz') IS DISTINCT FROM 'string'
     OR char_length(v_window->>'tz') NOT BETWEEN 1 AND 64 THEN
    RETURN 'window_tz';
  END IF;
  IF v_window->'zone' NOT IN ('"microgrid"'::jsonb, '"fallback"'::jsonb) THEN
    RETURN 'window_zone';
  END IF;
  -- The only bin length @1 defines (evidence §4 "Times").
  IF v_window->'res' IS DISTINCT FROM '5'::jsonb THEN
    RETURN 'window_res';
  END IF;
  -- The caveat is present exactly on a fallback, and is the one value @1 defines.
  IF (v_window->>'zone' = 'fallback') <> (v_window ? 'caveat')
     OR (v_window ? 'caveat' AND v_window->'caveat' IS DISTINCT FROM '["zone_fallback"]'::jsonb) THEN
    RETURN 'window_caveat';
  END IF;
  IF _outcome = 'read' THEN
    IF NOT (v_window ?& ARRAY['t0', 'bins'])
       OR jsonb_typeof(v_window->'t0') IS DISTINCT FROM 'number'
       OR (v_window->>'t0')::numeric <> trunc((v_window->>'t0')::numeric)
       OR jsonb_typeof(v_window->'bins') IS DISTINCT FROM 'number'
       OR (v_window->>'bins')::numeric <> trunc((v_window->>'bins')::numeric) THEN
      RETURN 'window_read';
    END IF;
    -- A day of 23 to 25 hours in 5-minute bins (header item 7).
    v_bins := (v_window->>'bins')::numeric;
    IF v_bins NOT BETWEEN 276 AND 300 THEN
      RETURN 'window_bins';
    END IF;
  ELSIF v_window ? 't0' OR v_window ? 'bins' THEN
    RETURN 'window_refused';
  END IF;

  -- items.
  v_items := _content->'items';
  IF jsonb_typeof(v_items) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_items) k WHERE k <> ALL (c_item_keys)) THEN
    RETURN 'items_keys';
  END IF;
  -- The outcome agrees with the content (E7).
  IF _outcome = 'read' THEN
    IF NOT (v_items ?& c_read_keys) OR v_items ? 'read' THEN
      RETURN 'items_outcome';
    END IF;
  ELSE
    IF NOT (v_items ? 'read')
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_items) k WHERE k <> ALL (c_refused_keys)) THEN
      RETURN 'items_outcome';
    END IF;
  END IF;

  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_items) e LOOP
    IF jsonb_typeof(v_val) IS DISTINCT FROM 'object'
       OR NOT coalesce(v_val->'c' IN ('"fact"'::jsonb, '"calculated"'::jsonb, '"unavailable"'::jsonb), false) THEN
      RETURN 'item_c';
    END IF;
    v_expected := CASE
      WHEN v_key IN ('src_battery', 'src_grid', 'src_load', 'src_pv') THEN 'source'
      WHEN v_key IN ('dark_cut', 'dark_lowbat', 'dark_after_lowbat') THEN 'dark'
      WHEN v_key IN ('m_unreadable', 'm_id_not_storable') THEN 'meters'
      ELSE v_key
    END;
    IF v_val->'k' IS DISTINCT FROM to_jsonb(v_expected) THEN
      RETURN 'item_k';
    END IF;

    -- The kinds a key may hold (evidence §4's key table), for the keys whose
    -- own branch below does not judge them.
    IF v_expected NOT IN ('source', 'series')
       AND NOT (v_val->>'c' = ANY (CASE v_expected
              WHEN 'carry_in' THEN ARRAY['fact']
              WHEN 'timestamps' THEN ARRAY['fact', 'unavailable']
              WHEN 'dark' THEN ARRAY['calculated', 'unavailable']
              WHEN 'no_data' THEN ARRAY['calculated', 'unavailable']
              WHEN 'meter_window' THEN ARRAY['calculated']
              WHEN 'meter_readings' THEN ARRAY['fact']
              WHEN 'meter_outcomes' THEN ARRAY['calculated']
              WHEN 'meters' THEN ARRAY['unavailable']
              WHEN 'summary' THEN ARRAY['calculated']
              ELSE ARRAY['unavailable'] END)) THEN
      RETURN 'item_c';
    END IF;

    -- The keys of an item's body, exactly: every key the closed schema gives
    -- the item and no other. `series`, `meter_readings` and `meter_outcomes`
    -- are judged by their own branches, a source of any other kind by its.
    v_allowed := CASE v_expected
      WHEN 'source' THEN CASE v_val->>'c'
        WHEN 'fact' THEN ARRAY['c', 'k', 'type', 'device', 'edge', 'component']
        WHEN 'unavailable' THEN ARRAY['c', 'k', 'type', 'reason'] END
      WHEN 'carry_in' THEN ARRAY['c', 'k', 'gridV', 'soc']
      WHEN 'timestamps' THEN CASE v_val->>'c'
        WHEN 'fact' THEN ARRAY['c', 'k', 'dropped'] ELSE ARRAY['c', 'k', 'reason'] END
      WHEN 'dark' THEN CASE v_val->>'c'
        WHEN 'calculated' THEN ARRAY['c', 'k', 'cause', 'ranges', 'min', 'decidedBy']
        ELSE ARRAY['c', 'k', 'cause', 'reason', 'in'] END
      WHEN 'no_data' THEN CASE v_val->>'c'
        WHEN 'calculated' THEN ARRAY['c', 'k', 'ranges', 'min', 'ruledOut']
        ELSE ARRAY['c', 'k', 'reason', 'in'] END
      WHEN 'meter_window' THEN ARRAY['c', 'k', 'start', 'end']
      WHEN 'meters' THEN ARRAY['c', 'k', 'reason', 'devices']
      WHEN 'summary' THEN ARRAY['c', 'k', 'darkMin', 'darkInferredMin', 'noDataMin', 'knownMin',
                                'lightsOnPct', 'cutMin', 'tenantMetersEveningKwh', 'metersLeftOut']
      WHEN 'read' THEN ARRAY['c', 'k', 'reason', 'from']
      ELSE NULL END;
    IF v_allowed IS NOT NULL
       AND (NOT (v_val ?& v_allowed)
            OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) kk WHERE kk <> ALL (v_allowed))) THEN
      RETURN 'item_keys';
    END IF;

    IF v_expected = 'source' THEN
      -- The device type is the key's; a fact names a device, edge and
      -- component, each of the stored shape (evidence §4 "Closed schema").
      IF v_val->'type' IS DISTINCT FROM to_jsonb(CASE v_key
           WHEN 'src_battery' THEN 'battery' WHEN 'src_grid' THEN 'grid_meter'
           WHEN 'src_load' THEN 'inverter' ELSE 'pv_meter' END) THEN
        RETURN 'source_type';
      END IF;
      IF v_val->>'c' = 'fact' THEN
        IF jsonb_typeof(v_val->'device') IS DISTINCT FROM 'string' OR (v_val->>'device') !~ c_uuid
           OR jsonb_typeof(v_val->'edge') IS DISTINCT FROM 'string' OR (v_val->>'edge') !~ c_openems_id
           OR jsonb_typeof(v_val->'component') IS DISTINCT FROM 'string' OR (v_val->>'component') !~ c_openems_id THEN
          RETURN 'source_ids';
        END IF;
      ELSIF v_val->>'c' = 'unavailable' THEN
        IF NOT coalesce(v_val->'reason' IN ('"source_not_readable"'::jsonb, '"id_not_storable"'::jsonb), false) THEN
          RETURN 'source_reason';
        END IF;
      ELSE
        RETURN 'source_c';
      END IF;

    ELSIF v_key = 'series' THEN
      -- One value per bin read, or null whole (evidence §4 "Facts").
      IF NOT (v_val ?& c_series_keys) OR v_val->>'c' <> 'fact'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k <> ALL (c_series_keys || ARRAY['c', 'k'])) THEN
        RETURN 'series_keys';
      END IF;
      FOREACH v_text IN ARRAY c_series_keys LOOP
        v_sub := v_val->v_text;
        IF jsonb_typeof(v_sub) = 'null' THEN
          CONTINUE;
        END IF;
        IF jsonb_typeof(v_sub) IS DISTINCT FROM 'array'
           OR (_outcome = 'read' AND jsonb_array_length(v_sub) <> v_bins)
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_sub) e WHERE jsonb_typeof(e) NOT IN ('number', 'null')) THEN
          RETURN 'series_values';
        END IF;
      END LOOP;

    ELSIF v_key = 'meter_readings' THEN
      -- Every key beside c and k is a device id, holding the meter's
      -- component id and its start and end readings, each a pair or null.
      FOR v_text, v_sub IN SELECT e.key, e.value FROM jsonb_each(v_val) e WHERE e.key NOT IN ('c', 'k') LOOP
        IF v_text !~ c_uuid
           OR jsonb_typeof(v_sub) IS DISTINCT FROM 'object'
           OR NOT (v_sub ?& ARRAY['component', 'start', 'end'])
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_sub) k WHERE k <> ALL (ARRAY['component', 'start', 'end']))
           OR jsonb_typeof(v_sub->'component') IS DISTINCT FROM 'string'
           OR (v_sub->>'component') !~ c_openems_id THEN
          RETURN 'meter_readings';
        END IF;
        FOREACH v_pair IN ARRAY ARRAY[v_sub->'start', v_sub->'end'] LOOP
          IF jsonb_typeof(v_pair) <> 'null' AND NOT fn_operation_evidence_value_ok(v_pair, 'reading_pair') THEN
            RETURN 'meter_readings';
          END IF;
        END LOOP;
      END LOOP;

    ELSIF v_key = 'meter_outcomes' THEN
      IF EXISTS (SELECT 1 FROM jsonb_each(v_val) e
                  WHERE e.key NOT IN ('c', 'k')
                    AND (e.key !~ c_uuid
                         OR e.value NOT IN ('"no_start"'::jsonb, '"no_end"'::jsonb, '"backwards"'::jsonb))) THEN
        RETURN 'meter_outcomes';
      END IF;

    ELSIF v_key = 'carry_in' THEN
      FOREACH v_text IN ARRAY ARRAY['gridV', 'soc'] LOOP
        v_sub := v_val->v_text;
        IF jsonb_typeof(v_sub) <> 'null' AND NOT fn_operation_evidence_value_ok(v_sub, 'carry_pair') THEN
          RETURN 'carry_in';
        END IF;
      END LOOP;

    ELSIF v_key = 'timestamps' THEN
      IF v_val->>'c' = 'fact' THEN
        IF NOT fn_operation_evidence_value_ok(v_val->'dropped', 'count') THEN
          RETURN 'timestamps';
        END IF;
      ELSIF v_val->'reason' IS DISTINCT FROM '"not_reported"'::jsonb THEN
        RETURN 'timestamps';
      END IF;

    ELSIF v_expected IN ('dark', 'no_data') THEN
      -- A dark item's cause is its key's.
      IF v_expected = 'dark'
         AND v_val->'cause' IS DISTINCT FROM to_jsonb(CASE v_key
               WHEN 'dark_cut' THEN 'known_cut' WHEN 'dark_lowbat' THEN 'low_battery'
               ELSE 'after_low_battery' END) THEN
        RETURN 'dark_cause';
      END IF;
      IF v_val->>'c' = 'unavailable' THEN
        -- Rule Z: the items it rests on, by their keys.
        IF v_val->'reason' IS DISTINCT FROM '"input_unavailable"'::jsonb
           OR jsonb_typeof(v_val->'in') IS DISTINCT FROM 'array' OR jsonb_array_length(v_val->'in') < 1
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_val->'in') e
                       WHERE e NOT IN ('"src_battery"'::jsonb, '"src_grid"'::jsonb, '"src_load"'::jsonb, '"src_pv"'::jsonb)) THEN
          RETURN 'range_input';
        END IF;
      ELSE
        -- The ranges' arithmetic (min, one deciding reading each) is the
        -- capability's schema; the kinds are held here.
        IF NOT fn_operation_evidence_value_ok(v_val->'ranges', 'ranges')
           OR NOT fn_operation_evidence_value_ok(v_val->'min', 'count') THEN
          RETURN 'range_ranges';
        END IF;
        v_list := v_val->CASE v_key WHEN 'no_data' THEN 'ruledOut' ELSE 'decidedBy' END;
        IF jsonb_typeof(v_list) IS DISTINCT FROM 'array' THEN
          RETURN 'range_basis';
        END IF;
        FOR v_elem IN SELECT e.value FROM jsonb_array_elements(v_list) e LOOP
          IF v_key = 'no_data' THEN
            IF jsonb_typeof(v_elem) IS DISTINCT FROM 'object' OR NOT (v_elem ?& ARRAY['grid', 'soc'])
               OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_elem) kk WHERE kk <> ALL (ARRAY['grid', 'soc'])) THEN
              RETURN 'range_basis';
            END IF;
            FOREACH v_text IN ARRAY ARRAY['grid', 'soc'] LOOP
              IF jsonb_typeof(v_elem->v_text) <> 'null' AND NOT fn_operation_evidence_value_ok(v_elem->v_text, 'pointer_v') THEN
                RETURN 'range_basis';
              END IF;
            END LOOP;
          ELSIF NOT fn_operation_evidence_value_ok(v_elem,
                      CASE v_key WHEN 'dark_after_lowbat' THEN 'pointer' ELSE 'pointer_v' END) THEN
            RETURN 'range_basis';
          END IF;
        END LOOP;
      END IF;

    ELSIF v_key = 'meter_window' THEN
      FOREACH v_pair IN ARRAY ARRAY[v_val->'start', v_val->'end'] LOOP
        IF jsonb_typeof(v_pair) <> 'null' AND NOT fn_operation_evidence_value_ok(v_pair, 'bins_pair') THEN
          RETURN 'meter_window';
        END IF;
      END LOOP;

    ELSIF v_key = 'summary' THEN
      IF EXISTS (SELECT 1 FROM jsonb_each(v_val) e
                  WHERE e.key NOT IN ('c', 'k', 'metersLeftOut') AND jsonb_typeof(e.value) NOT IN ('number', 'null'))
         OR NOT fn_operation_evidence_value_ok(v_val->'metersLeftOut', 'count') THEN
        RETURN 'summary';
      END IF;

    ELSIF v_key = 'read' THEN
      -- The reason is a closed list the capability owns, only ever added to
      -- (evidence §6); the database holds its kind, and the characters of
      -- every string below.
      v_sub := v_val->'from';
      IF jsonb_typeof(v_val->'reason') IS DISTINCT FROM 'string'
         OR jsonb_typeof(v_sub) IS DISTINCT FROM 'object'
         OR NOT (v_sub ? 'status')
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_sub) kk WHERE kk <> ALL (ARRAY['status', 'code']))
         OR NOT fn_operation_evidence_value_ok(v_sub->'status', 'count')
         OR (v_sub ? 'code' AND jsonb_typeof(v_sub->'code') IS DISTINCT FROM 'string') THEN
        RETURN 'read_item';
      END IF;

    ELSIF v_expected = 'meters' THEN
      IF v_val->'reason' IS DISTINCT FROM to_jsonb(CASE v_key
           WHEN 'm_unreadable' THEN 'tenant_meter_unreadable' ELSE 'id_not_storable' END) THEN
        RETURN 'meters_reason';
      END IF;
      IF jsonb_typeof(v_val->'devices') IS DISTINCT FROM 'array' OR jsonb_array_length(v_val->'devices') < 1
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_val->'devices') e
                     WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ c_uuid) THEN
        RETURN 'meters_devices';
      END IF;
    END IF;
  END LOOP;

  -- Pointers: each of the grammar, and resolving to the value it repeats
  -- (`v`), or to a range when it repeats none. The grammar bounds the
  -- pointer's length (header item 6).
  FOR v_obj IN SELECT jsonb_path_query(_content, 'strict $.** ? (exists(@.ptr))') LOOP
    IF jsonb_typeof(v_obj->'ptr') IS DISTINCT FROM 'string' OR (v_obj->>'ptr') !~ c_pointer THEN
      RETURN 'pointer';
    END IF;
    v_target := _content #> string_to_array(substr(v_obj->>'ptr', 2), '/');
    IF v_target IS NULL
       OR (v_obj ? 'v' AND v_target IS DISTINCT FROM v_obj->'v')
       OR (NOT (v_obj ? 'v') AND jsonb_typeof(v_target) IS DISTINCT FROM 'array') THEN
      RETURN 'pointer_target';
    END IF;
  END LOOP;

  -- Every string in the snapshot is one word: letters, digits and `_ . : / % -`,
  -- 1 to 64 of them, which is every id, date, zone name, pointer, unit and
  -- closed code the schema has, and no sentence (header item 6).
  IF jsonb_path_exists(
       _content,
       'strict $.** ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9_.:/%-]{1,64}$"))') THEN
    RETURN 'string_chars';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.fn_operation_evidence_shape_error(JSONB, public.operation_evidence_outcome) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_evidence_shape_error(JSONB, public.operation_evidence_outcome)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_capture ────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_operation_capture(
  _operation_id UUID,
  _attempt_key  UUID,
  _outcome      public.operation_evidence_outcome,
  _content      JSONB
)
RETURNS public.operation_capture_result
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '15s'
AS $$
DECLARE
  -- Evidence §8 (header items 8 and 9). 128 KiB per record, 40 MiB counted.
  c_max_size    CONSTANT INTEGER := 131072;
  -- Header item 8: the argument's binary size above which nothing else is
  -- read. Eight times the bound on the text.
  c_gate        CONSTANT INTEGER := 1048576;
  c_budget      CONSTANT BIGINT := 41943040;
  -- Evidence E4: three records an operation may hold.
  c_max_records CONSTANT INTEGER := 3;
  v_uid      UUID := auth.uid();
  v_op       public.operations%ROWTYPE;
  v_prior_id      UUID;
  v_prior_outcome public.operation_evidence_outcome;
  v_prior_size    INTEGER;
  v_count    INTEGER;
  v_has_read BOOLEAN;
  v_shape    TEXT;
  v_window   JSONB;
  v_size     INTEGER;
  v_counted  BIGINT;
  v_utc_ms   NUMERIC;
  v_failure  public.operation_failure_code;
  v_id       UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'operations_unauthenticated: sign in to capture evidence'
      USING ERRCODE = '42501', DETAIL = 'operations_unauthenticated';
  END IF;

  IF _operation_id IS NULL OR _attempt_key IS NULL OR _outcome IS NULL OR _content IS NULL THEN
    RAISE EXCEPTION 'operation_request_invalid: an investigation, an attempt key, an outcome and content are required'
      USING ERRCODE = '22023', DETAIL = 'operation_request_invalid';
  END IF;

  -- An unknown operation and one the caller may not access get the same
  -- answer. The lock serializes this capture with every other capture and
  -- transition of the operation; after waiting, the row is read as it then
  -- is (E3).
  SELECT o.* INTO v_op
    FROM operations o
   WHERE o.id = _operation_id
     AND user_can_access_microgrid(o.microgrid_id)
     FOR UPDATE OF o;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'operations_forbidden: no such investigation, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_op.org_id, 'operations') THEN
    RAISE EXCEPTION 'operations_disabled: investigations are turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'operations_disabled';
  END IF;

  -- E4: a repeat of an attempt key returns the stored record, whatever the
  -- operation's state and whatever the repeat carries (header item 3).
  SELECT e.id, e.outcome, e.size INTO v_prior_id, v_prior_outcome, v_prior_size
    FROM operation_evidence e
   WHERE e.operation_id = v_op.id
     AND e.attempt_key = _attempt_key;

  IF FOUND THEN
    RETURN ROW('repeated', v_prior_id, v_prior_outcome, v_prior_size, v_op.status, v_op.failure_code)::public.operation_capture_result;
  END IF;

  IF v_op.status <> 'running' THEN
    RAISE EXCEPTION 'operation_not_running: the investigation is already %', v_op.status
      USING ERRCODE = '55000', DETAIL = 'operation_not_running';
  END IF;

  -- E4: nothing is captured after a successful read, and an operation holds
  -- three records at most.
  SELECT count(*)::integer, coalesce(bool_or(e.outcome = 'read'), false)
    INTO v_count, v_has_read
    FROM operation_evidence e
   WHERE e.operation_id = v_op.id;

  IF v_has_read THEN
    RAISE EXCEPTION 'operation_read_captured: the investigation already holds its successful read'
      USING ERRCODE = '55000', DETAIL = 'operation_read_captured';
  END IF;

  IF v_count >= c_max_records THEN
    RAISE EXCEPTION 'operation_capture_limit: the investigation already holds % records', c_max_records
      USING ERRCODE = '55000', DETAIL = 'operation_capture_limit';
  END IF;

  -- §8: a document whose binary form is over the gate is too large whatever
  -- it holds, judged before the shape check scans it and before anything
  -- prints it as text (header item 8). It ends the operation like a record
  -- over the bound, and is judged before the zone, which it does not read.
  IF pg_column_size(_content) > c_gate THEN
    v_failure := 'evidence_too_large';
  END IF;

  IF v_failure IS NULL THEN
    -- E7.
    v_shape := fn_operation_evidence_shape_error(_content, _outcome);
    IF v_shape IS NOT NULL THEN
      RAISE EXCEPTION 'evidence_shape_invalid: %', v_shape
        USING ERRCODE = '22023', DETAIL = 'evidence_shape_invalid';
    END IF;

    v_window := _content->'window';

    -- The date is the operation's, a refused read's included (evidence §4).
    IF v_window->>'date' IS DISTINCT FROM to_char(v_op.window_date, 'YYYY-MM-DD') THEN
      RAISE EXCEPTION 'evidence_shape_invalid: window_date_mismatch'
        USING ERRCODE = '22023', DETAIL = 'evidence_shape_invalid';
    END IF;

    -- O2: another zone, or the same with the other zone value, ends the
    -- operation and stores nothing.
    IF v_window->>'tz' IS DISTINCT FROM v_op.window_tz
       OR (v_window->>'zone')::public.operation_window_zone IS DISTINCT FROM v_op.window_zone THEN
      v_failure := 'window_changed';
    END IF;

    -- A read's start within the 26 hours local midnight can lie from the
    -- date's UTC midnight (header item 7). Checked after the zone, so a zone
    -- change is window_changed, not a shape error.
    IF v_failure IS NULL AND _outcome = 'read' THEN
      v_utc_ms := extract(epoch FROM (v_op.window_date::timestamp AT TIME ZONE 'UTC')) * 1000;
      IF (v_window->>'t0')::numeric NOT BETWEEN v_utc_ms - 14 * 3600000 AND v_utc_ms + 12 * 3600000 THEN
        RAISE EXCEPTION 'evidence_shape_invalid: window_t0'
          USING ERRCODE = '22023', DETAIL = 'evidence_shape_invalid';
      END IF;
    END IF;
  END IF;

  -- §8: the size is the count of the stored jsonb text, the caller's
  -- estimate never. Only content that passed the shape check is printed, so
  -- no number in it prints longer than the shape check allows.
  IF v_failure IS NULL THEN
    v_size := octet_length(_content::text);
    IF v_size > c_max_size THEN
      v_failure := 'evidence_too_large';
    END IF;
  END IF;

  -- §8: one lock for every writer that counts, held to the end of the
  -- transaction, so two captures cannot together pass the budget.
  IF v_failure IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('mgm.operation_evidence_budget', 0));
    SELECT (SELECT coalesce(sum(e.size), 0) FROM operation_evidence e)
         + (SELECT coalesce(sum(o.result_size), 0) FROM operations o)
      INTO v_counted;
    IF v_counted + v_size > c_budget THEN
      v_failure := 'evidence_budget_full';
    END IF;
  END IF;

  IF v_failure IS NOT NULL THEN
    -- Stores nothing, commits the status change, returns the code (O4).
    UPDATE operations
       SET status = 'failed',
           failure_code = v_failure,
           ended_by = v_uid,
           ended_at = now()
     WHERE id = v_op.id
    RETURNING * INTO v_op;
    RETURN ROW('operation_failed', NULL, NULL, NULL, v_op.status, v_op.failure_code)::public.operation_capture_result;
  END IF;

  INSERT INTO operation_evidence
    (operation_id, microgrid_id, org_id, attempt_key, schema_name, outcome, content, size, captured_by)
  VALUES
    (v_op.id, v_op.microgrid_id, v_op.org_id, _attempt_key, _content->>'schema', _outcome, _content, v_size, v_uid)
  RETURNING id INTO v_id;

  -- E4: the third record without a successful read ends the operation. A
  -- read is never refused by that count, and one never fails the operation
  -- here.
  IF _outcome = 'refused' AND v_count + 1 >= c_max_records THEN
    UPDATE operations
       SET status = 'failed',
           failure_code = 'no_successful_read',
           ended_by = v_uid,
           ended_at = now()
     WHERE id = v_op.id
    RETURNING * INTO v_op;
  END IF;

  RETURN ROW('stored', v_id, _outcome, v_size, v_op.status, v_op.failure_code)::public.operation_capture_result;
END;
$$;

ALTER FUNCTION public.fn_operation_capture(UUID, UUID, public.operation_evidence_outcome, JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_capture(UUID, UUID, public.operation_evidence_outcome, JSONB)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_operation_capture(UUID, UUID, public.operation_evidence_outcome, JSONB)
  TO authenticated;
