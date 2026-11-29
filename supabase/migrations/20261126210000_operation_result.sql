-- The operations plugin's result function and retention pass (#133, A2-10):
-- the write that completes an operation with its result, and the pass that
-- ends and deletes old operations when the next one is created
-- (docs/investigation-evidence.md O3, O4, E1, § 5, § 6, § 8; ADR-007
-- decision 3). It follows 20261126200000_operation_capture.sql.
--
--  1. What this adds: fn_operation_result, the shape check it calls
--     (fn_operation_result_shape_error) with the citation-list check that one
--     calls (fn_operation_result_cites_ok), and the pointer walk it resolves
--     citations with (fn_operation_pointer_target). It re-issues
--     fn_operation_create with the retention pass, a floor on the window's
--     date and a bound on running operations per microgrid (item 9).
--     It adds two partial indexes the retention pass reads (item 9d). No
--     table, column, type, policy or table privilege changes, and the
--     three guard triggers are not touched: they already allow exactly what
--     the new writes do (running to completed with a result, and running to
--     failed with 'expired' and no actor, both a status change out of
--     running; the deletes are not guarded). The CHECK constraints
--     operations_result_when_completed and operations_expired_has_no_actor
--     (20261126190000) keep the result and the missing actor coherent with
--     the status whichever writer sets them.
--
--  2. Who may call fn_operation_result, and in what order it checks: the
--     same as fn_operation_transition and fn_operation_capture (20261126190000
--     items 5 and 6). EXECUTE goes to authenticated alone and is revoked from
--     PUBLIC, anon and service_role; the function decides the caller only by
--     auth.uid() and user_can_access_microgrid, never by current_user.
--     Order: a signed-in caller; the two arguments; user_can_access_microgrid
--     on the operation's microgrid (the row is read FOR UPDATE, so a result
--     serializes with every capture and transition, E3); the plugin for the
--     operation's organization; the operation's state; that the operation
--     holds evidence; the argument's binary size (the gate, item 5); the
--     shape (item 4); the outcome rule (item 6); the caps on citations
--     (item 7); the size (item 7); the citations (item 8); the budget
--     (item 7). A caller without access gets operations_forbidden before the
--     plugin is asked, so it learns nothing about the organization.
--
--  3. What it stores and what it returns. On success it writes the argument
--     as the operation's result, its stored text's byte length as
--     result_size (the caller cannot supply it), status 'completed', ended_by
--     = auth.uid() and ended_at = now(), and returns the operation row, as
--     fn_operation_transition does. Every refusal raises, with DETAIL the
--     code and the message starting with it, and leaves the operation as it
--     was: unlike a capture, nothing ends the operation (investigation-
--     evidence.md O3), so there is no failure to commit. Refusal codes:
--       operations_unauthenticated   42501  no signed-in person
--       operation_request_invalid    22023  an argument is NULL
--       operations_forbidden         42501  no such operation, or no access
--       operations_disabled          55000  the plugin is off for the organization
--       operation_not_running        55000  the operation has ended (E3)
--       result_evidence_missing      55000  the operation holds no evidence
--       result_too_large             54000  over the gate, a list over 20
--                                           citations, over 120 in all, or
--                                           over 16 KiB (O3, § 5)
--       result_shape_invalid         22023  the result fails § 5; the message
--                                           names the check after the code
--       result_citation_invalid      22023  a citation names evidence that is
--                                           not this operation's
--                                           (citation_evidence), or a pointer
--                                           that does not resolve in it
--                                           (citation_pointer)
--       evidence_budget_full         53400  the result would take counted
--                                           bytes over the budget (O3)
--     result_evidence_missing is this function's own refusal: a result rests
--     on evidence (rule N), and an operation with none could only complete
--     with a result that cites nothing, an answer to a question it never
--     read. The document does not list it; if the document comes to allow a
--     result without evidence, remove it here in a new migration.
--
--  4. The shape (§ 5), fn_operation_result_shape_error: a pure function of the
--     result that returns NULL for a result of the form site-day-result/1 and
--     a short name for the first check it fails otherwise. It holds the
--     closed lists of § 5 in the database, unlike the evidence check, which
--     leaves its code lists to the capability: here the lists are the whole
--     schema, short and closed ("No free text"), and the size bound of § 5
--     rests on them (at most 9 findings, 4 hypotheses). So: the top-level keys
--     exactly; the schema name; the outcome and the escalation role from their
--     lists; each finding exactly a category (one of the nine of § 7, at most
--     one finding per category) and its citations; each hypothesis exactly a
--     code (one of the four, each at most once), the index of the finding it
--     explains, the category § 7 gives that code (gateway_or_link_down and
--     gap_from_unreadable_timestamps on no_data, meter_comms_loss on
--     meter_no_reading, meter_counter_reset_or_replaced on meter_backwards),
--     the supports, the against and a confirmation role from their lists; each
--     unavailable entry exactly its citations. A finding, a hypothesis's
--     supports and an unavailable entry each cite at least one item (rule N:
--     a claim with no citation resolves to nothing); a hypothesis's against
--     may be empty. A list may hold a citation twice: nothing in § 5 forbids
--     it and the caps count it, so the check refuses no result for it. A
--     citation is the lowercase uuid of an evidence record, '#', and an
--     RFC 6901 pointer of /items and then one to five tokens of letters,
--     digits, '_' and '-', each at most 64 characters: into the snapshot's
--     items only, which is where every citation of § 5 and
--     investigation-evidence.md's cases points (the deepest, a no-data
--     range's `ruledOut` pointer, has three tokens). A citation into another
--     part of a snapshot (its window, say) is refused until a case needs
--     one, in a new migration. No other string, key or number is allowed: the
--     only number in a result is a hypothesis's finding index, an integer of
--     0 to 8 written without a fraction (rule N). Every number is held to
--     that range and to a scale of 0 before anything prints it or reads it
--     as text, since jsonb prints a zero written with a large exponent as
--     thousands of digits (item 5). Nesting is bounded at four levels, the
--     depth of a citation in a list. What it does not hold: which
--     items a category's findings must cite and whether the right categories
--     were found, which are the investigator's (investigation-cases.md § 3's
--     rules), not a property a result can be checked for without the
--     investigator's logic. If § 5 gains a key, a code or a category, that is
--     site-day-result/2 and a new migration here, never a loosening of this
--     check.
--
--  5. Hostile JSON, as the capture function does it (20261126200000 items 6 and
--     8): a document whose pg_column_size, its binary form, is over 128 KiB
--     (eight times the 16 KiB bound) is refused as too large before anything
--     scans or prints it; the shape check then bounds the numbers (a range,
--     then a scale, the scale read as a number and never printed, zero
--     included: `0e-16383` is eight characters that print as 16,385) and the
--     nesting before anything prints the result, so the size count (item 7)
--     prints only strings the grammar bounds and the integers 0 to 8; and
--     every string is one of a closed list or a citation of at most 368
--     characters. A result within the caps is a few KiB at most (a citation
--     is about 107 bytes as stored when it resolves, § 5), so the gate
--     refuses nothing the bound would store: a result's binary form is about
--     as long as its text. If a caller other than the API roles passes a
--     stored value, pg_column_size can read smaller than its size, as for
--     capture. If § 5 comes to allow a result of a different order of size
--     (model text, A3), revisit the gate and the caps together.
--
--  6. The outcome rule (§ 5), after the shape, as result_shape_invalid with the
--     check named: outcome_escalation, an outcome of escalation exactly when
--     escalateTo names a role; and, when it names none, outcome_answered, an
--     outcome of answered while the unavailable list is not empty, a
--     hypothesis has an against citation, or the operation's window fell back
--     to UTC, and outcome_limited, an outcome of evidence_limited when none
--     of the three holds. The window's fallback is the operation's own
--     window_zone: a capture refuses any snapshot of another zone value
--     (20261126200000 item 7), so every snapshot the operation holds agrees
--     with it. Which role an escalation names (R1 to R6 of
--     investigation-cases.md § 3) is not checked, for the reason in item 4. If
--     § 5's outcome rule gains a condition, add it here in a new migration.
--
--  7. Caps, size and budget (§ 5, § 8). A citation list holds at most 20
--     citations and a result at most 120 (§ 5), counted after the shape check;
--     a result whose stored text is over 16384 bytes (16 KiB) is too large;
--     all three are result_too_large, which is MGM's defect and not the
--     site's (O3). The size is the byte length of the stored jsonb text,
--     counted after the shape check. The budget is the capture function's
--     (20261126200000 item 9): counted bytes are the sizes of every evidence
--     record plus the result sizes of every completed operation, across all
--     organizations, and a result that would take them over 40 MiB
--     (41943040 bytes; exactly 40 MiB is allowed) is refused with
--     evidence_budget_full, leaving the operation running (O3). It takes the
--     same transaction-level advisory lock (hashtextextended
--     ('mgm.operation_evidence_budget', 0)) as capture, after the operation's
--     row lock and before it counts, held to the end of the transaction, so a
--     capture and a result cannot together pass the budget. The row first and
--     the advisory lock second is the order the capture's header sets for
--     every function that takes both. Neither writer takes another lock
--     after it, and the retention pass takes neither (item 9c), so there is
--     no order in which two of them wait for each other. The function sets
--     lock_timeout to 15 seconds, as capture does, so one stalled transaction
--     holding the advisory lock refuses a waiting result with 55P03 (try
--     again) instead of holding up every organization's writers. The function
--     reads every organization's sizes and returns nothing about them beyond
--     the one code. The budget is the installation's, as § 8 sets it, and the
--     only thing that frees counted bytes is retention, which starts 90 days
--     after an operation ends: one organization's managers can therefore
--     fill it, with operations they create, read and cancel (a cancelled
--     operation keeps its evidence), and until retention frees it every
--     organization's capture fails its operation and every result is refused
--     with evidence_budget_full. This is accepted for the pilot, whose
--     managers are staff of the one operator, and the running bound of
--     item 9b limits how fast it can be filled, not how much. It is wrong
--     when an installation serves organizations whose managers are not
--     trusted with each other's capacity: then give each organization a
--     share of the budget (counted by org_id, in this function and in
--     capture, in a new migration), or free an operation's evidence when it
--     is cancelled; either is a change to § 8 and to O3's "a condition that
--     clears as retention deletes", which is why it is not made here. Open
--     for the code owners.
--
--  8. The citations (§ 5), after the caps so a request's work is bounded by
--     what the caps allow: every citation names an evidence record of this
--     operation, refused records included, else citation_evidence, the same
--     refusal whether the id belongs to another operation or to none; then
--     each pointer resolves in that record's content, else citation_pointer.
--     A pointer resolves when every token names a key of an object or an
--     index of an array at that step. Resolution is a walk, not jsonb's path
--     operator: that operator reads a token like -1 as the last element of an
--     array, which RFC 6901 does not, so an array token is accepted only as
--     0 or a number without a leading zero below the array's length. A value
--     that is JSON null resolves (a meter's missing end reading is cited as
--     the fact it is). The check is that the record has the path, not that
--     the citation fits the finding it supports: that is the investigator's
--     (item 4). It reads the content as stored; evidence written by the
--     capture function holds only keys of letters, digits, '_' and '-'
--     (20261126200000 item 6), so a pointer can name every key of it.
--
--  9. fn_operation_create is re-issued with CREATE OR REPLACE: every check of
--     20261126190000 in its order, its signature, its result and its grants
--     unchanged, and these additions, in this order after the checks:
--       a. The floor. A window_date before 2000-01-01 is refused with
--          window_too_early (22023), after window_not_closed. It is a
--          creation-only code, never stored (investigation-evidence.md § 6),
--          and stops a direct call from starting an investigation for a date
--          nobody has site data for (0001-01-01 or 1970-01-01, say), whose
--          capture would otherwise be read from the metering provider and
--          stored as refused reads. The floor is a constant and not the
--          microgrid's creation day, on purpose: microgrids.created_at is
--          when a site was entered into MGM, not when it began to produce
--          data, so a floor at that day would refuse an operator's
--          investigation of the days before they registered a site, whose
--          history the provider keeps, and every case of
--          investigation-cases.md, whose days lie before the seed script
--          creates its microgrids (the seed leaves created_at at its
--          default). The constant is chosen, not derived: far earlier than any
--          day an operator asks about and later than the dates a careless
--          caller sends. It is wrong if MGM comes to read a source that holds
--          days before 2000, or if a floor that follows the microgrid is
--          wanted after all (a registration-date column, an import date):
--          then change it here, in a new migration, with the seed script and
--          every test that creates an operation before a microgrid's creation
--          day. Reviewer's call: investigation-evidence.md says nothing about
--          a floor, and the first suggestion was the creation day.
--       b. The bound on running operations. A microgrid holds at most 10
--          running operations that were created less than 90 days ago; a
--          create for an 11th is refused with operation_running_limit
--          (55000). Create has no request key at @1 (ADR-007;
--          investigation-evidence.md E4 gives a key only to a capture), so a
--          retried create makes a second running operation, and a person who
--          retries, or a loop that does, leaves each one running until it is
--          cancelled or expires (O4). The bound stops that run: ten is room
--          for a person working through a week of days in several tabs and a
--          few orphaned retries, and well under what would matter to the
--          budget (§ 8's worst case is about 146 KiB an operation). It is
--          chosen, not derived; raise or lower it here in a new migration.
--          Only operations younger than the retention period count, the
--          complement of what the pass ends as expired (created at or before
--          now() - 90 days, both read at the transaction's now()): an
--          operation the pass would end does not hold a place, so a
--          microgrid never waits for a pass to reach its old ones, and the
--          count needs no pass before it. It is made first, after every
--          refusal that needs no count and under a transaction-level
--          advisory lock on the microgrid (hashtextextended
--          ('mgm.operation_running:' || microgrid id, 0)), held to the end of
--          the transaction, so two creates for one microgrid cannot together
--          pass it; creates for other microgrids do not wait for each other.
--          A create the bound refuses therefore does one indexed count and
--          writes nothing, not even a pass that its own raise would roll
--          back: a caller who holds ten running operations and calls create
--          in a loop costs the database what any other cheap refusal costs
--          (operation_result.test.ts pins that the refusal assigns no
--          transaction id). An operation older than the period that still
--          runs, because a pass ends at most 50 a create, is outside the
--          bound until a later create's pass ends it. The function sets
--          no lock_timeout of its own, as it did not before: only creates for
--          the same microgrid wait on this lock, so a stalled one does not
--          hold up other microgrids' creates, and a waiter is bounded by the
--          statement timeout of the API roles (revisit if that stops being
--          so). Lock order against the other writers: this lock is taken
--          before any row lock, but the pass takes its rows SKIP LOCKED and
--          so never waits for one, and no other function takes this lock, so
--          no cycle can form. The budget lock is not taken here: a deletion
--          only lowers the counted bytes.
--       c. The retention pass (investigation-evidence.md § 8, E1, O4), run
--          after the bound's count and before the insert, on every create
--          that gets so far, so a caller who is refused (no access, the
--          plugin off, a bad argument, the day, the bound) pays for no
--          pass. That order is a cost and not a property of the data: every
--          refusal raises, which rolls back whatever a pass had done, so a
--          pass placed before a check would leave the same rows, and would
--          cost a refused caller about what the pass writes (a refused
--          create changes nothing, which operation_result.test.ts pins). It
--          runs across all organizations, as the definer, and is the one write that skips the caller-access and
--          state checks: it touches operations the caller may not read,
--          records no actor (ended_by stays NULL, as 'expired' requires), and
--          returns nothing about what it changed (no count, no notice; the
--          function returns the new operation only). It does two things in
--          this order:
--            - it ends running operations created 90 days ago or more as
--              failed with 'expired', oldest creation first, at most 50, each
--              a one-row update;
--            - it deletes operations that ended 90 days ago or more
--              (completed, failed or cancelled; an operation it has just
--              expired is not among them, its ended_at being now) together
--              with all their evidence, which the foreign key's cascade
--              deletes. It takes at most 50 eligible operations, oldest end
--              time first, and deletes them while the rows they take stay at
--              or under 200 (each operation and its evidence records),
--              stopping at the first that would take it over. An operation
--              holds at most four rows (§ 8), so 50 operations are at most 200
--              rows and the row bound binds only for an operation holding more
--              than the function lets it (a writer that skips it, the table
--              owner); it deletes at least 50 operations when that many are
--              eligible, and never more than 200 rows. The operation bound
--              of 50 is the A1/A2 split's wording of § 8's "at least 50", made
--              a maximum so the pass is bounded in operations as well as
--              rows; § 8 says so. A running operation is never deleted.
--          Candidates are taken FOR UPDATE SKIP LOCKED, at most 50 of each
--          kind, so the pass never waits for a capture, result or transition
--          that holds an operation, never locks more rows than it may change,
--          and takes no lock that could be waited on in the other direction.
--          An operation another transaction holds is left for a later pass. A
--          pass runs inside the creating transaction, so it commits with the
--          creation; the only refusal after it is the insert's own, which
--          raises for no reason a caller can cause. 90 days is a minimum, not
--          a maximum (investigation-evidence.md § 8), and the document's
--          backlog reasoning (cleared over several creations) stands.
--       d. Two partial indexes serve the pass's two candidate queries, so a
--          pass costs a short index range and not a scan of every
--          organization's operations: operations_expiry_idx on (created_at,
--          id) where status = 'running', and operations_retention_idx on
--          (ended_at, id) where status <> 'running'. They are needed because
--          the budget does not bound the table: it counts evidence and result
--          sizes, so an operation holding no evidence (created and cancelled)
--          costs the budget nothing and stays 90 days, and the number of such
--          rows is bounded by nothing but how fast the API roles can create
--          them (the running bound limits running operations only). Without
--          them one organization's rows would slow every organization's
--          create, linearly, to the API roles' statement timeout. The
--          predicates are the pass's own and must stay the same text as its
--          queries or the planner cannot use them; operation_result.test.ts
--          reads the plan. A quota on ended operations per microgrid or
--          organization would bound the table itself; none is set, since § 8
--          sets none and a bound that refuses an operator's work for 90 days
--          is a product decision. Open for the code owners; revisit if an
--          organization's managers are not trusted with each other's
--          capacity (item 7).
--
-- 10. A deleted operation leaves no record, as in 20261126190000 item 13; the
--     retention pass writes no audit row and no notice. The pass skips
--     user_can_access_microgrid for the rows it touches, and returns nothing,
--     so a caller cannot read another organization's operations through it;
--     the only observable effect is the backlog's age.
--
-- 11. Realtime, restore: as 20261126190000 items 11 and 12. The replica-mode
--     load fires no trigger, so a restored database holds rows past
--     retention until the next creations' passes remove them (evidence § 9).
--
-- 12. Running release: nothing reads fn_operation_result until A2-11's
--     composer calls it. fn_operation_create keeps its signature and its
--     result; the retention pass and the two new refusals only apply to
--     calls after this migration.
--
-- 13. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_operation_result(UUID, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_operation_result_shape_error(JSONB);
--       DROP FUNCTION IF EXISTS public.fn_operation_result_cites_ok(JSONB, BOOLEAN);
--       DROP FUNCTION IF EXISTS public.fn_operation_pointer_target(JSONB, TEXT);
--       DROP INDEX IF EXISTS public.operations_expiry_idx;
--       DROP INDEX IF EXISTS public.operations_retention_idx;
--     and re-run the fn_operation_create definition of 20261126190000.
--
-- Idempotent: CREATE OR REPLACE throughout, so a re-run converges on the same
-- state.

-- ── fn_operation_pointer_target ─────────────────────────────────────────
-- The value an RFC 6901 pointer names in a document, as jsonb (a JSON null is
-- 'null'::jsonb), or SQL NULL when it names nothing. The pointer starts with
-- '/'; its tokens are plain (header item 8: no ~ escapes, since a stored
-- snapshot's keys hold none). Pure and invoker: no API role calls it.

CREATE OR REPLACE FUNCTION public.fn_operation_pointer_target(_content JSONB, _ptr TEXT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cur JSONB := _content;
  v_tok TEXT;
BEGIN
  IF _content IS NULL OR _ptr IS NULL OR left(_ptr, 1) <> '/' THEN
    RETURN NULL;
  END IF;
  FOREACH v_tok IN ARRAY string_to_array(substr(_ptr, 2), '/') LOOP
    IF jsonb_typeof(v_cur) = 'object' THEN
      IF NOT (v_cur ? v_tok) THEN
        RETURN NULL;
      END IF;
      v_cur := v_cur -> v_tok;
    ELSIF jsonb_typeof(v_cur) = 'array' THEN
      -- RFC 6901: an index is 0 or digits without a leading zero. jsonb's
      -- own path reads -1 as the last element, which this must not.
      IF v_tok !~ '^(0|[1-9][0-9]{0,5})$' OR v_tok::integer >= jsonb_array_length(v_cur) THEN
        RETURN NULL;
      END IF;
      v_cur := v_cur -> v_tok::integer;
    ELSE
      RETURN NULL;
    END IF;
  END LOOP;
  RETURN v_cur;
END;
$$;

ALTER FUNCTION public.fn_operation_pointer_target(JSONB, TEXT) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_pointer_target(JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_result_cites_ok ────────────────────────────────────────
-- A citation list (header item 4): a JSON array of citation strings, at
-- least one when _required. Pure and invoker.

CREATE OR REPLACE FUNCTION public.fn_operation_result_cites_ok(_list JSONB, _required BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- An evidence id, '#', and a pointer into the snapshot's items.
  c_cite CONSTANT TEXT :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#/items(/[A-Za-z0-9_-]{1,64}){1,5}$';
BEGIN
  IF jsonb_typeof(_list) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF _required AND jsonb_array_length(_list) = 0 THEN
    RETURN false;
  END IF;
  -- CASE, so an element that is not a string is never read as text.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(_list) e
              WHERE NOT CASE WHEN jsonb_typeof(e) = 'string' THEN (e #>> '{}') ~ c_cite ELSE false END) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

ALTER FUNCTION public.fn_operation_result_cites_ok(JSONB, BOOLEAN) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_result_cites_ok(JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_result_shape_error ─────────────────────────────────────
-- § 5 (header item 4). Pure: it reads no table. Returns the name of the first
-- failed check, NULL when the result has the form. Each name is stable:
-- operation_result.test.ts expects them in the message of
-- result_shape_invalid.

CREATE OR REPLACE FUNCTION public.fn_operation_result_shape_error(_result JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_cats CONSTANT TEXT[] := ARRAY[
    'dark_known_cut', 'dark_low_battery', 'no_data', 'meter_no_reading', 'meter_backwards',
    'unreadable_timestamps', 'source_unreadable', 'meter_unreadable', 'refusal'];
  c_codes CONSTANT TEXT[] := ARRAY[
    'gateway_or_link_down', 'meter_comms_loss', 'meter_counter_reset_or_replaced',
    'gap_from_unreadable_timestamps'];
  v_findings JSONB;
  v_hyps     JSONB;
  v_unav     JSONB;
  v_el       JSONB;
  v_text     TEXT;
  v_seen     TEXT[] := ARRAY[]::TEXT[];
  v_index    NUMERIC;
BEGIN
  IF jsonb_typeof(_result) IS DISTINCT FROM 'object' THEN
    RETURN 'result';
  END IF;

  -- Numbers and nesting first, before anything prints the result as text or
  -- reads a value as text: a zero or a one written with a large exponent
  -- prints as thousands of digits (header item 5). The only number is a
  -- hypothesis's index, 0 to 8 written without a fraction: the range, then
  -- the scale, which is read as a number cast from jsonb and never printed
  -- (as fn_operation_evidence_shape_error does), so `0e-16383`, which is
  -- within the range, is refused. The deepest a result holds is four levels:
  -- findings, an entry, its cites, a citation.
  IF jsonb_path_exists(
       _result,
       'strict $.** ? (@.type() == "number" && !(@ == 0 || @ == 1 || @ == 2 || @ == 3 || @ == 4 || @ == 5 || @ == 6 || @ == 7 || @ == 8))') THEN
    RETURN 'number_range';
  END IF;
  IF EXISTS (
       SELECT 1
         FROM jsonb_path_query(_result, 'strict $.** ? (@.type() == "number")') AS n(v)
        WHERE scale(n.v::numeric) <> 0) THEN
    RETURN 'number_range';
  END IF;
  IF jsonb_path_exists(_result, 'strict $.**{5 to last}') THEN
    RETURN 'depth';
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_object_keys(_result) k
              WHERE k <> ALL (ARRAY['schema', 'outcome', 'escalateTo', 'findings', 'hypotheses', 'unavailable']))
     OR NOT (_result ?& ARRAY['schema', 'outcome', 'escalateTo', 'findings', 'hypotheses', 'unavailable']) THEN
    RETURN 'top_keys';
  END IF;

  IF _result->'schema' IS DISTINCT FROM to_jsonb('site-day-result/1'::TEXT) THEN
    RETURN 'schema';
  END IF;
  IF _result->'outcome' NOT IN ('"answered"'::jsonb, '"evidence_limited"'::jsonb, '"escalation"'::jsonb) THEN
    RETURN 'outcome';
  END IF;
  IF _result->'escalateTo' NOT IN ('null'::jsonb, '"field_technician"'::jsonb, '"ems_vendor"'::jsonb, '"mgm_maintainer"'::jsonb) THEN
    RETURN 'escalate_to';
  END IF;

  -- Findings: one per category, each citing what it covers.
  v_findings := _result->'findings';
  IF jsonb_typeof(v_findings) IS DISTINCT FROM 'array' THEN
    RETURN 'findings';
  END IF;
  FOR v_el IN SELECT e.value FROM jsonb_array_elements(v_findings) e LOOP
    IF jsonb_typeof(v_el) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_el) k WHERE k <> ALL (ARRAY['cat', 'cites']))
       OR NOT (v_el ?& ARRAY['cat', 'cites']) THEN
      RETURN 'findings';
    END IF;
    IF jsonb_typeof(v_el->'cat') IS DISTINCT FROM 'string'
       OR NOT ((v_el->>'cat') = ANY (c_cats))
       OR (v_el->>'cat') = ANY (v_seen) THEN
      RETURN 'finding_cat';
    END IF;
    v_seen := array_append(v_seen, v_el->>'cat');
    IF NOT public.fn_operation_result_cites_ok(v_el->'cites', true) THEN
      RETURN 'finding_cites';
    END IF;
  END LOOP;

  -- Hypotheses: each code once, on the finding of the category § 7 gives it.
  v_hyps := _result->'hypotheses';
  IF jsonb_typeof(v_hyps) IS DISTINCT FROM 'array' THEN
    RETURN 'hypotheses';
  END IF;
  v_seen := ARRAY[]::TEXT[];
  FOR v_el IN SELECT e.value FROM jsonb_array_elements(v_hyps) e LOOP
    IF jsonb_typeof(v_el) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_el) k
                   WHERE k <> ALL (ARRAY['code', 'finding', 'supports', 'against', 'confirmBy']))
       OR NOT (v_el ?& ARRAY['code', 'finding', 'supports', 'against', 'confirmBy']) THEN
      RETURN 'hypotheses';
    END IF;
    IF jsonb_typeof(v_el->'code') IS DISTINCT FROM 'string'
       OR NOT ((v_el->>'code') = ANY (c_codes))
       OR (v_el->>'code') = ANY (v_seen) THEN
      RETURN 'hypothesis_code';
    END IF;
    v_seen := array_append(v_seen, v_el->>'code');
    -- The index is a whole number below the findings' count, whose finding
    -- has the code's category.
    IF jsonb_typeof(v_el->'finding') IS DISTINCT FROM 'number' THEN
      RETURN 'hypothesis_finding';
    END IF;
    v_index := (v_el->'finding')::numeric;
    IF v_index >= jsonb_array_length(v_findings) THEN
      RETURN 'hypothesis_finding';
    END IF;
    v_text := CASE v_el->>'code'
      WHEN 'gateway_or_link_down' THEN 'no_data'
      WHEN 'gap_from_unreadable_timestamps' THEN 'no_data'
      WHEN 'meter_comms_loss' THEN 'meter_no_reading'
      ELSE 'meter_backwards' END;
    IF v_findings->(v_index::integer)->>'cat' IS DISTINCT FROM v_text THEN
      RETURN 'hypothesis_finding';
    END IF;
    IF NOT public.fn_operation_result_cites_ok(v_el->'supports', true) THEN
      RETURN 'hypothesis_supports';
    END IF;
    IF NOT public.fn_operation_result_cites_ok(v_el->'against', false) THEN
      RETURN 'hypothesis_against';
    END IF;
    IF v_el->'confirmBy' NOT IN ('"field_check"'::jsonb, '"ems_vendor"'::jsonb, '"provider_history"'::jsonb) THEN
      RETURN 'hypothesis_confirm_by';
    END IF;
  END LOOP;

  -- The unavailable list: entries that each cite what limits the answer.
  v_unav := _result->'unavailable';
  IF jsonb_typeof(v_unav) IS DISTINCT FROM 'array' THEN
    RETURN 'unavailable';
  END IF;
  FOR v_el IN SELECT e.value FROM jsonb_array_elements(v_unav) e LOOP
    IF jsonb_typeof(v_el) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_el) k WHERE k <> 'cites')
       OR NOT (v_el ? 'cites') THEN
      RETURN 'unavailable';
    END IF;
    IF NOT public.fn_operation_result_cites_ok(v_el->'cites', true) THEN
      RETURN 'unavailable_cites';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.fn_operation_result_shape_error(JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_result_shape_error(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_operation_result ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_operation_result(
  _operation_id UUID,
  _result       JSONB
)
RETURNS public.operations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '15s'
AS $$
DECLARE
  -- § 5 and § 8 (header items 5 and 7): 16 KiB a result, and the gate on the
  -- argument's binary form, eight times that. 20 citations a list, 120 in all.
  c_max_size    CONSTANT INTEGER := 16384;
  c_gate        CONSTANT INTEGER := 131072;
  c_max_list    CONSTANT INTEGER := 20;
  c_max_cites   CONSTANT INTEGER := 120;
  -- The same 40 MiB as fn_operation_capture counts against.
  c_budget      CONSTANT BIGINT := 41943040;
  v_uid      UUID := auth.uid();
  v_op       public.operations%ROWTYPE;
  v_shape    TEXT;
  v_expected TEXT;
  v_longest  INTEGER;
  v_total    INTEGER;
  v_size     INTEGER;
  v_counted  BIGINT;
  v_cites    TEXT[];
  v_content  JSONB;
  v_evidence JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'operations_unauthenticated: sign in to complete an investigation'
      USING ERRCODE = '42501', DETAIL = 'operations_unauthenticated';
  END IF;

  IF _operation_id IS NULL OR _result IS NULL THEN
    RAISE EXCEPTION 'operation_request_invalid: an investigation and a result are required'
      USING ERRCODE = '22023', DETAIL = 'operation_request_invalid';
  END IF;

  -- An unknown operation and one the caller may not access get the same
  -- answer. The lock serializes this result with every capture and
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

  IF v_op.status <> 'running' THEN
    RAISE EXCEPTION 'operation_not_running: the investigation is already %', v_op.status
      USING ERRCODE = '55000', DETAIL = 'operation_not_running';
  END IF;

  -- Header item 3: a result rests on evidence.
  IF NOT EXISTS (SELECT 1 FROM operation_evidence e WHERE e.operation_id = v_op.id) THEN
    RAISE EXCEPTION 'result_evidence_missing: the investigation holds no evidence for a result to rest on'
      USING ERRCODE = '55000', DETAIL = 'result_evidence_missing';
  END IF;

  -- Header item 5: judged before the shape check scans the result and before
  -- anything prints it.
  IF pg_column_size(_result) > c_gate THEN
    RAISE EXCEPTION 'result_too_large: the result is over the bound'
      USING ERRCODE = '54000', DETAIL = 'result_too_large';
  END IF;

  v_shape := fn_operation_result_shape_error(_result);
  IF v_shape IS NOT NULL THEN
    RAISE EXCEPTION 'result_shape_invalid: %', v_shape
      USING ERRCODE = '22023', DETAIL = 'result_shape_invalid';
  END IF;

  -- Header item 6: the outcome follows from the rest of the result and the
  -- operation's window.
  IF (_result->>'outcome' = 'escalation') <> (_result->'escalateTo' <> 'null'::jsonb) THEN
    RAISE EXCEPTION 'result_shape_invalid: outcome_escalation'
      USING ERRCODE = '22023', DETAIL = 'result_shape_invalid';
  END IF;
  IF _result->>'outcome' <> 'escalation' THEN
    v_expected := CASE
      WHEN jsonb_array_length(_result->'unavailable') > 0
           OR v_op.window_zone = 'fallback'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(_result->'hypotheses') h
                       WHERE jsonb_array_length(h->'against') > 0)
        THEN 'evidence_limited'
      ELSE 'answered' END;
    IF _result->>'outcome' <> v_expected THEN
      RAISE EXCEPTION 'result_shape_invalid: %',
        CASE v_expected WHEN 'answered' THEN 'outcome_limited' ELSE 'outcome_answered' END
        USING ERRCODE = '22023', DETAIL = 'result_shape_invalid';
    END IF;
  END IF;

  -- Header item 7: the caps on citations, then the size. The result is of the
  -- form now, so these count lists that exist and print only what the shape
  -- check allows.
  SELECT coalesce(max(s.n), 0), coalesce(sum(s.n), 0) INTO v_longest, v_total
    FROM (
      SELECT jsonb_array_length(f->'cites') AS n FROM jsonb_array_elements(_result->'findings') f
      UNION ALL
      SELECT jsonb_array_length(h->'supports') FROM jsonb_array_elements(_result->'hypotheses') h
      UNION ALL
      SELECT jsonb_array_length(h->'against') FROM jsonb_array_elements(_result->'hypotheses') h
      UNION ALL
      SELECT jsonb_array_length(u->'cites') FROM jsonb_array_elements(_result->'unavailable') u
    ) s;
  IF v_longest > c_max_list OR v_total > c_max_cites THEN
    RAISE EXCEPTION 'result_too_large: too many citations'
      USING ERRCODE = '54000', DETAIL = 'result_too_large';
  END IF;

  v_size := octet_length(_result::text);
  IF v_size > c_max_size THEN
    RAISE EXCEPTION 'result_too_large: the result is over the bound'
      USING ERRCODE = '54000', DETAIL = 'result_too_large';
  END IF;

  -- Header item 8: every citation names a record of this operation, then its
  -- pointer resolves in it.
  SELECT coalesce(array_agg(DISTINCT c.cite), ARRAY[]::TEXT[]) INTO v_cites
    FROM (
      SELECT jsonb_array_elements_text(f->'cites') AS cite FROM jsonb_array_elements(_result->'findings') f
      UNION ALL
      SELECT jsonb_array_elements_text(h->'supports') FROM jsonb_array_elements(_result->'hypotheses') h
      UNION ALL
      SELECT jsonb_array_elements_text(h->'against') FROM jsonb_array_elements(_result->'hypotheses') h
      UNION ALL
      SELECT jsonb_array_elements_text(u->'cites') FROM jsonb_array_elements(_result->'unavailable') u
    ) c;

  SELECT coalesce(jsonb_object_agg(e.id::text, e.content), '{}'::jsonb) INTO v_evidence
    FROM operation_evidence e
   WHERE e.operation_id = v_op.id;

  IF EXISTS (SELECT 1 FROM unnest(v_cites) c WHERE NOT (v_evidence ? substr(c, 1, 36))) THEN
    RAISE EXCEPTION 'result_citation_invalid: citation_evidence'
      USING ERRCODE = '22023', DETAIL = 'result_citation_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_cites) c
              WHERE public.fn_operation_pointer_target(v_evidence -> substr(c, 1, 36), substr(c, 38)) IS NULL) THEN
    RAISE EXCEPTION 'result_citation_invalid: citation_pointer'
      USING ERRCODE = '22023', DETAIL = 'result_citation_invalid';
  END IF;

  -- §8: one lock for every writer that counts, held to the end of the
  -- transaction, so a result and a capture cannot together pass the budget.
  -- This operation's own result_size is NULL while it runs, so it is not
  -- counted twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('mgm.operation_evidence_budget', 0));
  SELECT (SELECT coalesce(sum(e.size), 0) FROM operation_evidence e)
       + (SELECT coalesce(sum(o.result_size), 0) FROM operations o)
    INTO v_counted;
  IF v_counted + v_size > c_budget THEN
    RAISE EXCEPTION 'evidence_budget_full: the evidence budget has no room for this result'
      USING ERRCODE = '53400', DETAIL = 'evidence_budget_full';
  END IF;

  UPDATE operations
     SET status = 'completed',
         result = _result,
         result_size = v_size,
         ended_by = v_uid,
         ended_at = now()
   WHERE id = v_op.id
  RETURNING * INTO v_op;

  RETURN v_op;
END;
$$;

ALTER FUNCTION public.fn_operation_result(UUID, JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_result(UUID, JSONB) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_operation_result(UUID, JSONB) TO authenticated;

-- ── The retention pass's indexes ────────────────────────────────────────
-- Header item 9d. Plain CREATE INDEX: the table is small at this release and a
-- migration runs in a transaction.

CREATE INDEX IF NOT EXISTS operations_expiry_idx
  ON public.operations (created_at, id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS operations_retention_idx
  ON public.operations (ended_at, id) WHERE status <> 'running';

-- ── fn_operation_create ─────────────────────────────────────────────────
-- 20261126190000's function with its checks and their order, plus, in this
-- order after them: the floor on the date, the per-microgrid lock, the bound
-- on running operations, then the retention pass (header item 9).

CREATE OR REPLACE FUNCTION public.fn_operation_create(
  _microgrid_id UUID,
  _window_date  DATE,
  _window_tz    TEXT,
  _window_zone  public.operation_window_zone
)
RETURNS public.operations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Header item 9a: the earliest date an investigation may name.
  c_floor        CONSTANT DATE := DATE '2000-01-01';
  -- Header item 9b: running operations a microgrid may hold.
  c_max_running  CONSTANT INTEGER := 10;
  -- Header item 9c and § 8: the retention pass's period and bounds.
  c_keep         CONSTANT INTERVAL := INTERVAL '90 days';
  c_max_rows     CONSTANT INTEGER := 200;
  c_max_ended    CONSTANT INTEGER := 50;
  c_max_expired  CONSTANT INTEGER := 50;
  v_uid     UUID := auth.uid();
  v_org     UUID;
  v_stored  TEXT;
  v_today   DATE;
  v_running INTEGER;
  v_row     public.operations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'operations_unauthenticated: sign in to start an investigation'
      USING ERRCODE = '42501', DETAIL = 'operations_unauthenticated';
  END IF;

  IF _microgrid_id IS NULL OR _window_date IS NULL OR _window_tz IS NULL OR _window_zone IS NULL THEN
    RAISE EXCEPTION 'operation_request_invalid: a microgrid, a date and a zone are required'
      USING ERRCODE = '22023', DETAIL = 'operation_request_invalid';
  END IF;

  -- An unknown microgrid and one the caller may not access get the same
  -- answer.
  SELECT c.org_id, m.timezone
    INTO v_org, v_stored
    FROM microgrids m
    JOIN communities c ON c.id = m.community_id
   WHERE m.id = _microgrid_id
     AND user_can_access_microgrid(m.id);

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'operations_forbidden: no such microgrid, or no access to it'
      USING ERRCODE = '42501', DETAIL = 'operations_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(v_org, 'operations') THEN
    RAISE EXCEPTION 'operations_disabled: investigations are turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'operations_disabled';
  END IF;

  -- O2: the pair the caller resolved names the stored zone, or UTC as a
  -- fallback. A stored zone of the wrong shape (not the literal UTC and no
  -- '/', canonicalTimezone's first two rules in
  -- src/lib/validation/timezone.ts; if they change, revisit) is always a
  -- fallback. A fallback claimed for a stored zone of the right shape is not
  -- refused: the database does not judge whether Intl knows it
  -- (20261126190000 item 8). window_zone_stale is a creation-only code
  -- (investigation-evidence.md § 6); it is never stored.
  IF (_window_zone = 'microgrid'
      AND (_window_tz IS DISTINCT FROM v_stored
           OR (v_stored <> 'UTC' AND strpos(v_stored, '/') = 0)))
     OR (_window_zone = 'fallback' AND (_window_tz <> 'UTC' OR v_stored IS NOT DISTINCT FROM 'UTC')) THEN
    RAISE EXCEPTION 'window_zone_stale: the microgrid''s time zone changed; resolve it again'
      USING ERRCODE = '22023', DETAIL = 'window_zone_stale';
  END IF;

  BEGIN
    v_today := (now() AT TIME ZONE _window_tz)::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    -- A zone Intl accepts and this database's tzdata does not: MGM's
    -- defect, which the capability reports as internal_error.
    RAISE EXCEPTION 'window_zone_unrecognised: the database does not know the time zone %', _window_tz
      USING ERRCODE = '22023', DETAIL = 'window_zone_unrecognised';
  END;

  IF _window_date >= v_today THEN
    RAISE EXCEPTION 'window_not_closed: the day has not ended in the microgrid''s time zone'
      USING ERRCODE = '22023', DETAIL = 'window_not_closed';
  END IF;

  -- Header item 9a. A creation-only code, never stored.
  IF _window_date < c_floor THEN
    RAISE EXCEPTION 'window_too_early: no investigation is made of a day before %', c_floor
      USING ERRCODE = '22023', DETAIL = 'window_too_early';
  END IF;

  -- Header item 9b: one lock per microgrid, to the end of the transaction,
  -- before anything that reads or changes how many it holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('mgm.operation_running:' || _microgrid_id::text, 0));

  -- Header item 9b: the bound, counted before the pass so that a create it
  -- refuses writes nothing. An operation the pass would end as expired
  -- (created at or before now() - c_keep) holds no place.
  SELECT count(*)::integer INTO v_running
    FROM operations o
   WHERE o.microgrid_id = _microgrid_id
     AND o.status = 'running'
     AND o.created_at > now() - c_keep;

  IF v_running >= c_max_running THEN
    RAISE EXCEPTION 'operation_running_limit: the microgrid already has % running investigations', c_max_running
      USING ERRCODE = '55000', DETAIL = 'operation_running_limit';
  END IF;

  -- Header item 9c: the retention pass. No access or state check, no actor,
  -- no answer: it touches operations the caller may not read and the
  -- function returns the new operation alone. SKIP LOCKED, so it never waits
  -- for a capture, result or transition that holds an operation.
  WITH expiring AS (
    SELECT o.id
      FROM operations o
     WHERE o.status = 'running'
       AND o.created_at <= now() - c_keep
     ORDER BY o.created_at, o.id
     LIMIT c_max_expired
       FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE operations o
     SET status = 'failed',
         failure_code = 'expired',
         ended_by = NULL,
         ended_at = now()
    FROM expiring e
   WHERE o.id = e.id;

  -- Deleting the operation deletes its evidence (ON DELETE CASCADE, run as
  -- the table owner). The rows an operation takes are itself and its
  -- records; the pass stops at the first operation that would take it over
  -- the row bound.
  WITH candidates AS (
    SELECT o.id, o.ended_at
      FROM operations o
     WHERE o.status <> 'running'
       AND o.ended_at <= now() - c_keep
     ORDER BY o.ended_at, o.id
     LIMIT c_max_ended
       FOR UPDATE OF o SKIP LOCKED
  ),
  sized AS (
    SELECT c.id,
           sum(1 + (SELECT count(*) FROM operation_evidence e WHERE e.operation_id = c.id))
             OVER (ORDER BY c.ended_at, c.id) AS rows_so_far
      FROM candidates c
  )
  DELETE FROM operations o
   USING sized s
   WHERE o.id = s.id
     AND s.rows_so_far <= c_max_rows;

  INSERT INTO operations (microgrid_id, org_id, window_date, window_tz, window_zone, created_by)
  VALUES (_microgrid_id, v_org, _window_date, _window_tz, _window_zone, v_uid)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

ALTER FUNCTION public.fn_operation_create(UUID, DATE, TEXT, public.operation_window_zone) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_create(UUID, DATE, TEXT, public.operation_window_zone) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_operation_create(UUID, DATE, TEXT, public.operation_window_zone) TO authenticated;
