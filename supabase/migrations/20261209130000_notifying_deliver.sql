-- Notifying's delivery job, notifying-deliver (#469, NTF 2; RFC #454 § 4.5,
-- § 4.7, § 4.9, § 5.2, § 5.4, § 6, decisions 3, 4, 5 and 11; ADR-011
-- decisions 3 and 5; RFC #398 § 4.1 and § 5, ADR-010 decision 7).
--
--  1. What this adds:
--       - the job: fn_worker_job_spec re-issued whole with a WHEN for
--         'notifying-deliver' (an installation application job of the
--         notifying plugin, a duty), in the shape 20261208120000 gives, in
--         the same commit as its WORKER_JOBS entry
--         (src/lib/runtime/worker-jobs.ts; worker-jobs.test.ts compares the
--         two);
--       - its worker: the one installation row of mgm_workers for the job,
--         with its 'created' event and no actor (a duty is created by its
--         migration, RFC #398 § 4.1; code-owner review of this file is the
--         approval);
--       - its cron entry, mgm-notifying-deliver, every minute, which calls
--         fn_notifying_deliver_post(): net.http_post to the route's URL with
--         the scheduler's header secret, both read from Vault (item 9);
--       - four worker functions the route calls, each SECURITY DEFINER and
--         granted to service_role alone (item 2):
--           fn_notifying_due(_worker, _run)          the organizations with
--                                                    deliveries due or failing,
--                                                    and whether any is
--                                                    overdue or failing;
--           fn_notifying_claim(_worker, _run, _org, _limit)
--                                                    claims due deliveries of
--                                                    one organization;
--           fn_notifying_settle(_worker, _run, _delivery, _outcome, _error_code)
--                                                    ends or retries one;
--           fn_notifying_prune(_worker, _run)        the retention pass;
--       - two helpers those functions and fn_notifying_health share, so that
--         what is claimable and what is overdue are written once (item 12):
--         fn_notifying_delivery_claimable(_d, _n) and
--         fn_notifying_overdue(_due_at);
--       - fn_notifying_health (20261208150000) re-issued with the same
--         signature, so the notifying.delivery watcher judges a pending
--         delivery by when it is due, as the heartbeat does (item 12).
--     No table, column, policy or table grant changes.
--
--  2. Grants (RFC #454 § 5.4, decision 5; RFC #398 open question 1, option
--     (a), for this job only). The four worker functions REVOKE EXECUTE FROM
--     PUBLIC, anon, authenticated and GRANT service_role alone: their only
--     caller is POST /api/workers/notifying-deliver, which holds the service
--     role anyway (sending decrypts the organization's mail password inside
--     sendNotice), and no person or client token may claim or settle a
--     delivery. That is the worker functions' exception to CLAUDE.md's
--     SECURITY DEFINER grant convention, which CLAUDE.md lists. Each calls
--     fn_worker_lease_live(_worker, 'notifying-deliver', _run) first
--     (20261208170000), so it refuses a call that does not name this job's
--     worker and that worker's live lease's own run: every delivery it claims
--     or settles, and every row the pass removes, belongs to a recorded run.
--     That records, it does not narrow: anyone holding the service-role key
--     can open a lease and then call them, so the key stays the boundary, as
--     for the payments worker. fn_notifying_deliver_post is executable by no
--     role: pg_cron runs it as the owner who scheduled it, and the two
--     helpers of item 12 by no API role: they are SECURITY INVOKER, and
--     their callers are definer functions, which run them as the owner. No
--     grant to mgm_agent (ADR-008 decision 7), and no table joins
--     supabase_realtime.
--
--  3. fn_notifying_due(_worker, _run): one row per organization where
--     Notifying is on (mgm_plugin_enabled_for_org) that has a claimable
--     delivery (item 4d's predicate, fn_notifying_delivery_claimable) or a
--     failing one, oldest first by the earliest time a claimable one became
--     due (next_retry_at; an organization with none last), with the count of
--     claimable ones (0 for an organization with only failing ones), that
--     time (NULL then), `overdue`, true when it is more than ten minutes
--     before now() (fn_notifying_overdue, item 12), and `failing`, true when
--     the organization has a delivery still pending whose last attempt failed (last_error_code is set, which a settle as
--     sent clears and a retry sets), that was created more than ten
--     minutes ago, while no delivery of the organization was sent in the
--     last ten minutes. A delivery in its backoff is neither claimable nor
--     overdue, so `failing` is what keeps a low-volume organization whose
--     every send fails (the mail provider down, the channel unregistered)
--     from reading as healthy in the minutes between retries. The route
--     takes organizations in this order, skips one with nothing claimable,
--     and asks again after its last one: an overdue or failing delivery
--     means the job has stopped, fallen behind or cannot send, and the
--     route then requests no heartbeat (RFC § 5.2, § 6). An organization
--     with Notifying off is left out, so its waiting deliveries hold back
--     no heartbeat: they wait for the plugin, and the pass drops them after
--     7 days (item 7). It reads; it writes nothing.
--
--  4. fn_notifying_claim(_worker, _run, _org, _limit) claims at most _limit
--     (1 to 50) deliveries of one organization (RFC § 4.7, § 5.2):
--       a. the arguments (22023, DETAIL notifying_claim_arguments), then the
--          lease (fn_worker_lease_live, 55000 worker_lease_not_live);
--       b. Notifying off for the organization: answers nothing and writes
--          nothing (the job's `skip`, asked again here, § 4.9);
--       c. deliveries still pending that were created before Notifying was
--          last turned on are settled 'dropped' with
--          'notifying_turned_on_since', at most 500 a call: the created_at of
--          the newest mgm_plugin_audit_log row for the organization and
--          'notifying' with new_enabled true and previous_enabled not true
--          (§ 4.9; mgm_plugins.updated_at moves on every re-save and is not
--          used). Nothing queued is carried across an off period, and nothing
--          is sent late: step d never claims a delivery created before that
--          time either, so one left over past the 500 waits, unsent, for a
--          later call to drop it;
--       d. the claimable deliveries: pending, due (next_retry_at <= now()),
--          not held by a live delivery lease, and with no earlier pending
--          delivery of the same subscription about a notice of the same
--          topic and source_id (earlier by the notice's created_at, then its
--          id). So one person's notices about one source arrive in the order
--          they happened; a delivery settled sent, failed or dropped releases
--          the next. They are taken in the notice's created_at order, FOR
--          UPDATE SKIP LOCKED. fn_notifying_delivery_claimable writes this
--          predicate once, for the claim, fn_notifying_due and
--          fn_notifying_health (item 12);
--       e. for each: no subscription any more (ON DELETE SET NULL) is
--          settled 'dropped' with 'subscription_gone'; a recipient who fails
--          the staff re-check (fn_notifying_recipient_is_staff, 20261208150000
--          item 8: every topic is a staff topic, since only that audience is
--          built, RFC § 4.5) is settled 'dropped' with 'recipient_not_staff',
--          so a removed manager stops receiving at once; a recipient with no
--          address on the channel is settled 'dropped' with
--          'recipient_no_address'; a delivery whose 8 attempts are used up
--          (its last claim's lease ran out unsettled) is settled 'failed' with
--          'attempts_exhausted'; any other is claimed: its attempt counted
--          and a delivery lease set to the run's own lease end, so a run that
--          stops without settling it leaves it claimable once that lease has
--          run out.
--     It answers one row per delivery it settled or claimed, with its
--     disposition ('claimed', 'dropped' or 'failed'), and, for a claimed one
--     only, the notice the route renders (topic, event, severity, facts,
--     labels) and the recipient's address, so an address leaves the database
--     only for a delivery about to be sent (§ 5.2), and the organization's
--     name for the footer.
--
--  5. fn_notifying_settle(_worker, _run, _delivery, _outcome, _error_code)
--     ends a claimed delivery (§ 4.7):
--       'sent'     settled sent;
--       'retry'    left pending with its error code and next due after a
--                  backoff of 2^attempts minutes, at most 60 (2, 4, 8, 16,
--                  32, 60, 60); once its 8th attempt has failed, settled
--                  'failed' for good instead;
--       'failed'   settled failed for good now (a notice that does not parse
--                  against its topic, notice_invalid);
--       'dropped'  settled dropped.
--     A code is required for every outcome but 'sent', which takes none, in
--     the delivery row's shape (^[a-z0-9_]{1,64}$). Refusals, in order:
--     notifying_settle_arguments (22023); worker_lease_not_live (55000);
--     notifying_delivery_not_found (P0002) for another organization's
--     delivery too, since the delivery is named alone; notifying_delivery_
--     settled (55000) for one no longer pending; notifying_delivery_not_
--     claimed (55000) for one no claim leased. It answers the delivery's
--     status afterwards ('sent', 'pending', 'failed' or 'dropped'). It asks no
--     plugin: a delivery sent before Notifying was turned off is recorded as
--     sent.
--
--  6. The attempt count: the claim counts an attempt before the send and the
--     settle never does, so a run stopped mid-send still uses one of the 8,
--     and a delivery that keeps stopping its run ends 'failed'
--     (attempts_exhausted) instead of being sent for ever.
--
--  7. fn_notifying_prune(_worker, _run), the retention pass, run once per run
--     before the organizations, across all organizations whatever their
--     Notifying state: it only removes or ends, so the job's `skip` does not
--     apply to it (WORKER_JOBS' entry says so; answered on #454). It
--       a. deletes at most 200 notices created more than 400 days ago that
--          have no pending delivery, with their deliveries (ON DELETE
--          CASCADE), oldest first (RFC § 4.7, decision 11), so an incident's
--          notice counts stay readable as long as the incident;
--       b. settles 'dropped', with 'notifying_off', at most 500 pending
--          deliveries, not under a live delivery lease, of organizations
--          where Notifying is off and has been off for 7 days: since the
--          created_at of the newest mgm_plugin_audit_log row for it with
--          new_enabled false, or for ever when there is none (§ 4.7).
--     Each FOR UPDATE SKIP LOCKED. It answers the two counts.
--
--  8. Lock order. Each worker function calls fn_worker_lease_live first,
--     which takes the worker row FOR SHARE, before it locks a delivery or a
--     notice, so a lease's settle (worker row FOR UPDATE, then the run)
--     waits for it and never deadlocks with it (20261208170000 item 5). The
--     claim locks the deliveries it takes and settles; fn_notifying_enqueue
--     inserts new ones and locks none, so the two do not wait on each other.
--
--  9. The cron entry. fn_notifying_deliver_post() reads the route's URL from
--     the Vault secret mgm_notifying_deliver_url (the deployment's
--     https://…/api/workers/notifying-deliver) and the scheduler's secret
--     from mgm_scheduler_secret (the application's MGM_SCHEDULER_SECRET,
--     src/lib/runtime/scheduler.ts), and posts '{}' with the secret in
--     x-mgm-scheduler-secret, never in Authorization (middleware reads every
--     bearer header as a client token), as mgm-payments-reconcile's
--     fn_payment_run_worker does with its own (20261010202643). It raises
--     notifying_deliver_not_configured while either is missing or blank, so
--     the run fails in cron.job_run_details and no request goes out; the
--     workers view then flags the worker with no recorded run. The request is
--     queued by pg_net; its timeout, 55 seconds, is longer than the job's
--     time bound (45 s, WORKER_JOBS), so the response normally arrives. The
--     schedule, '* * * * *', is WORKER_JOBS' too; the workers view reads it
--     from there. The export leaves pg_cron's jobs out, so the cutover in
--     docs/runbooks/backup-and-restore.md schedules this one again, with the
--     statement below (scripts/tests/test_restore_managed_schema_objects.py
--     compares them).
--
-- 10. A pause (RFC #398 § 4.1, ADR-010 decision 5): a super admin pauses the
--     worker for at most 24 hours on the workers page; the next lease then
--     records a skipped run and the route sends nothing. The cron entry keeps
--     running, so the workers view keeps seeing runs. docs/releasing.md
--     pauses and resumes it around a cutover.
--
-- 11. Running release: the release before this one has no route at
--     /api/workers/notifying-deliver, so until the release that has it is
--     promoted, each minute's request gets that release's answer (no route)
--     and nothing is claimed; the run is recorded only once the route leases
--     one. Deliveries wait, pending, and are sent once it is promoted. No
--     cutover.
--
-- 12. Stuck is defined once (RFC § 5.2, § 6; the review of #483).
--     fn_notifying_delivery_claimable(_d, _n) is item 4d's predicate for one
--     delivery and its own notice (the caller joins them). fn_notifying_overdue
--     (_due_at) is the ten-minute line: true when _due_at is more than ten
--     minutes before now(), so a delivery due exactly ten minutes ago is not
--     overdue yet. The claim takes what the first allows; fn_notifying_due's
--     `overdue` is the second applied to the earliest claimable delivery's
--     next_retry_at; and fn_notifying_health answers oldest_pending_at as the
--     created_at of the oldest pending delivery that is claimable and
--     overdue, and NULL when there is none. So a delivery waiting out its
--     retry backoff, held back behind an earlier one, or under a live
--     delivery lease is pending but not stuck, for the heartbeat and the
--     watcher alike; health's `pending` still counts every pending delivery.
--     The notifying.delivery watcher's `behind` signal
--     (src/lib/notifying/surface/delivery-signals-model.ts) is raised exactly
--     when a row has an oldest_pending_at and reads no clock of its own, so
--     the signal and the route's stuck rule cannot disagree about which
--     delivery is overdue. Two differences stay, on purpose: the heartbeat
--     is also withheld while an organization is `failing` (item 3), which
--     the signal does not show until a delivery fails for good; and
--     fn_notifying_due leaves out an organization with Notifying off, while
--     health does not, which shows nobody anything only because the host
--     runs the watcher only while Notifying is on (src/lib/notifying/
--     surface.ts); if it ever runs it while Notifying is off, revisit. fn_notifying_health keeps
--     20261208150000's signature, checks, grant (authenticated alone, item 5
--     there) and every other column.
--
-- 13. Rollback:
--       SELECT cron.unschedule('mgm-notifying-deliver');
--       DROP FUNCTION IF EXISTS public.fn_notifying_deliver_post();
--       DROP FUNCTION IF EXISTS public.fn_notifying_prune(UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_notifying_settle(UUID, UUID, UUID, TEXT, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_notifying_claim(UUID, UUID, UUID, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_notifying_due(UUID, UUID);
--       DELETE FROM public.mgm_workers WHERE job = 'notifying-deliver';
--     then re-issue fn_notifying_health as 20261208150000 has it, and only
--     then
--       DROP FUNCTION IF EXISTS public.fn_notifying_overdue(TIMESTAMPTZ);
--       DROP FUNCTION IF EXISTS public.fn_notifying_delivery_claimable(public.notifying_deliveries, public.notifying_notices);
--     then re-issue fn_worker_job_spec without the job (its rows go first,
--     20261208120000 item 3), and remove the WORKER_JOBS and WORKER_ROUTES
--     entries and the route.
--
-- Idempotent: CREATE OR REPLACE, an insert that skips an existing worker,
-- and cron.schedule, which replaces a job of the same name, so a re-run
-- converges on the same state.

-- ── fn_worker_job_spec ──────────────────────────────────────────────────
-- 20261208120000's function, re-issued whole with the first job. MON 5
-- (#472) re-issues it again with monitoring-evaluate added.
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT,
  OUT plugin TEXT,
  OUT scope TEXT,
  OUT kind TEXT,
  OUT failure_limit INTEGER,
  OUT while_off TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  CASE _job
    WHEN 'notifying-deliver' THEN
      plugin := 'notifying'; scope := 'installation'; kind := 'application';
      failure_limit := 5; while_off := 'skip';
    ELSE NULL;
  END CASE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_worker_job_spec(TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- ── The worker and its created event ────────────────────────────────────
-- Header item 1. A duty: one installation row, never ended (the CHECK
-- mgm_workers_duty_never_ends). The event is written only with the row, so
-- a re-run records nothing twice.
WITH created AS (
  INSERT INTO public.mgm_workers (job, scope_type, org_id, label)
  VALUES ('notifying-deliver', 'installation', NULL, 'Notifying: send notices')
  ON CONFLICT ON CONSTRAINT mgm_workers_job_org_key DO NOTHING
  RETURNING id
)
INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id)
SELECT id, 'created', NULL FROM created;

-- ── fn_notifying_delivery_claimable, fn_notifying_overdue ───────────────
-- Header items 4d and 12. SECURITY INVOKER and executable by no API role:
-- their callers are the definer functions below and fn_notifying_health,
-- which run them as the owner.

-- Header item 4d: whether one pending delivery may be claimed now. _n must be
-- _d's own notice. The status is repeated by the callers only so that the
-- partial index notifying_deliveries_due_idx serves them; this decides.
CREATE OR REPLACE FUNCTION public.fn_notifying_delivery_claimable(
  _d public.notifying_deliveries,
  _n public.notifying_notices
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT _d.status = 'pending'
     AND _d.next_retry_at <= now()
     AND (_d.lease_expires_at IS NULL OR _d.lease_expires_at <= now())
     AND NOT EXISTS (
       SELECT 1
         FROM public.notifying_deliveries e
         JOIN public.notifying_notices m ON m.id = e.notice_id AND m.org_id = e.org_id
        WHERE e.subscription_id = _d.subscription_id
          AND e.status = 'pending'
          AND m.topic = _n.topic
          AND m.source_id = _n.source_id
          AND (m.created_at, m.id) < (_n.created_at, _n.id));
$$;

-- No GRANT, on purpose (header item 2).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_delivery_claimable(public.notifying_deliveries, public.notifying_notices)
  FROM PUBLIC, anon, authenticated, service_role;

-- Header item 12: a claimable delivery due since _due_at is overdue, the job
-- stopped or behind, once that is more than ten minutes ago (RFC § 5.2, § 6).
-- NULL for a NULL time.
CREATE OR REPLACE FUNCTION public.fn_notifying_overdue(_due_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT _due_at < now() - interval '10 minutes';
$$;

-- No GRANT, on purpose (header item 2).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_overdue(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_notifying_due ────────────────────────────────────────────────────
-- Header item 3. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_notifying_due(_worker UUID, _run UUID)
RETURNS TABLE (org_id UUID, due INTEGER, oldest_due_at TIMESTAMPTZ, overdue BOOLEAN, failing BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF _worker IS NULL OR _run IS NULL THEN
    RAISE EXCEPTION 'notifying_due_arguments: a worker and a run'
      USING ERRCODE = '22023', DETAIL = 'notifying_due_arguments';
  END IF;
  PERFORM public.fn_worker_lease_live(_worker, 'notifying-deliver', _run);

  -- The claimable predicate and the ten-minute line are header item 12's
  -- functions, which fn_notifying_claim and fn_notifying_health call too.
  -- The failing one is item 3's: a
  -- retry is settled with its error code and a sent clears it
  -- (fn_notifying_settle), so a pending delivery with one has failed its
  -- last attempt; if settle stops setting last_error_code on a retry,
  -- revisit this.
  RETURN QUERY
  SELECT COALESCE(g.org_id, f.org_id),
         COALESCE(g.due, 0),
         g.oldest_due_at,
         COALESCE(public.fn_notifying_overdue(g.oldest_due_at), false),
         f.org_id IS NOT NULL
    FROM (
      SELECT d.org_id, count(*)::INTEGER AS due, min(d.next_retry_at) AS oldest_due_at
        FROM public.notifying_deliveries d
        JOIN public.notifying_notices n ON n.id = d.notice_id AND n.org_id = d.org_id
       WHERE d.status = 'pending'
         AND public.fn_notifying_delivery_claimable(d, n)
       GROUP BY d.org_id
    ) g
    FULL JOIN (
      SELECT DISTINCT x.org_id
        FROM public.notifying_deliveries x
       WHERE x.status = 'pending'
         AND x.last_error_code IS NOT NULL
         AND x.created_at <= now() - interval '10 minutes'
         AND NOT EXISTS (
           SELECT 1
             FROM public.notifying_deliveries s
            WHERE s.org_id = x.org_id
              AND s.status = 'sent'
              AND s.settled_at > now() - interval '10 minutes')
    ) f ON f.org_id = g.org_id
   WHERE public.mgm_plugin_enabled_for_org(COALESCE(g.org_id, f.org_id), 'notifying')
   ORDER BY g.oldest_due_at NULLS LAST, COALESCE(g.org_id, f.org_id);
END;
$$;

-- Header item 2: the worker route's own call, with the service role; no
-- person or client reads which organizations have deliveries due.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_due(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_due(UUID, UUID) TO service_role;

-- ── fn_notifying_claim ──────────────────────────────────────────────────
-- Header items 4 and 6. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_notifying_claim(
  _worker UUID,
  _run UUID,
  _org UUID,
  _limit INTEGER
)
RETURNS TABLE (
  disposition TEXT,
  delivery_id UUID,
  channel TEXT,
  error_code TEXT,
  attempt_count INTEGER,
  notice_id UUID,
  topic TEXT,
  event TEXT,
  severity TEXT,
  source_id UUID,
  facts JSONB,
  labels JSONB,
  notice_created_at TIMESTAMPTZ,
  address TEXT,
  organization_name TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_lease_end TIMESTAMPTZ;
  v_on_since  TIMESTAMPTZ;
  v_org_name  TEXT;
  v_row       RECORD;
  v_user      UUID;
  v_address   TEXT;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _org IS NULL OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'notifying_claim_arguments: a worker, a run, an organization and a limit of 1 to 50'
      USING ERRCODE = '22023', DETAIL = 'notifying_claim_arguments';
  END IF;
  PERFORM public.fn_worker_lease_live(_worker, 'notifying-deliver', _run);

  -- Header item 4b.
  IF NOT public.mgm_plugin_enabled_for_org(_org, 'notifying') THEN
    RETURN;
  END IF;

  SELECT r.lease_expires_at INTO v_lease_end FROM public.mgm_worker_runs r WHERE r.id = _run;
  SELECT o.name INTO v_org_name FROM public.organizations o WHERE o.id = _org;

  -- Header item 4c.
  SELECT max(a.created_at) INTO v_on_since
    FROM public.mgm_plugin_audit_log a
   WHERE a.org_id = _org
     AND a.plugin_name = 'notifying'
     AND a.new_enabled
     AND a.previous_enabled IS NOT TRUE;
  IF v_on_since IS NOT NULL THEN
    RETURN QUERY
    WITH dropped AS (
      UPDATE public.notifying_deliveries d
         SET status = 'dropped', settled_at = now(), lease_expires_at = NULL,
             last_error_code = 'notifying_turned_on_since'
       WHERE d.id IN (
         SELECT x.id FROM public.notifying_deliveries x
          WHERE x.org_id = _org AND x.status = 'pending' AND x.created_at < v_on_since
          ORDER BY x.created_at, x.id
          LIMIT 500
            FOR UPDATE SKIP LOCKED)
      RETURNING d.id, d.channel, d.attempt_count
    )
    SELECT 'dropped'::TEXT, dr.id, dr.channel, 'notifying_turned_on_since'::TEXT, dr.attempt_count,
           NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::JSONB, NULL::JSONB,
           NULL::TIMESTAMPTZ, NULL::TEXT, NULL::TEXT
      FROM dropped dr;
  END IF;

  -- Header item 4d. The claimable predicate (header item 12's function,
  -- which fn_notifying_due and fn_notifying_health call too).
  FOR v_row IN
    SELECT d.id AS delivery_id, d.subscription_id, d.channel, d.attempt_count,
           n.id AS notice_id, n.topic, n.event, n.severity, n.source_id, n.facts, n.labels,
           n.created_at AS notice_created_at
      FROM public.notifying_deliveries d
      JOIN public.notifying_notices n ON n.id = d.notice_id AND n.org_id = d.org_id
     WHERE d.org_id = _org
       AND d.status = 'pending'
       AND (v_on_since IS NULL OR d.created_at >= v_on_since)
       AND public.fn_notifying_delivery_claimable(d, n)
     ORDER BY n.created_at, n.id, d.id
     LIMIT _limit
       FOR UPDATE OF d SKIP LOCKED
  LOOP
    disposition := NULL; error_code := NULL; v_user := NULL; v_address := NULL;

    -- Header item 4e.
    IF v_row.subscription_id IS NULL THEN
      disposition := 'dropped'; error_code := 'subscription_gone';
    ELSE
      SELECT s.user_id INTO v_user FROM public.notifying_subscriptions s WHERE s.id = v_row.subscription_id;
      IF v_user IS NULL THEN
        disposition := 'dropped'; error_code := 'subscription_gone';
      ELSIF NOT public.fn_notifying_recipient_is_staff(v_user, _org) THEN
        disposition := 'dropped'; error_code := 'recipient_not_staff';
      ELSE
        -- The channels the deliveries' channel CHECK lists; a channel added
        -- there names its address here in the same migration.
        v_address := CASE v_row.channel
                       WHEN 'email' THEN (SELECT nullif(btrim(u.email), '') FROM auth.users u WHERE u.id = v_user)
                     END;
        IF v_address IS NULL THEN
          disposition := 'dropped'; error_code := 'recipient_no_address';
        ELSIF v_row.attempt_count >= 8 THEN
          disposition := 'failed'; error_code := 'attempts_exhausted';
        END IF;
      END IF;
    END IF;

    IF disposition IS NOT NULL THEN
      UPDATE public.notifying_deliveries d
         SET status = disposition, settled_at = now(), lease_expires_at = NULL, last_error_code = error_code
       WHERE d.id = v_row.delivery_id;
      delivery_id := v_row.delivery_id; channel := v_row.channel; attempt_count := v_row.attempt_count;
      notice_id := NULL; topic := NULL; event := NULL; severity := NULL; source_id := NULL;
      facts := NULL; labels := NULL; notice_created_at := NULL; address := NULL; organization_name := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    UPDATE public.notifying_deliveries d
       SET attempt_count = d.attempt_count + 1, lease_expires_at = v_lease_end
     WHERE d.id = v_row.delivery_id;

    disposition := 'claimed'; error_code := NULL;
    delivery_id := v_row.delivery_id; channel := v_row.channel; attempt_count := v_row.attempt_count + 1;
    notice_id := v_row.notice_id; topic := v_row.topic; event := v_row.event; severity := v_row.severity;
    source_id := v_row.source_id; facts := v_row.facts; labels := v_row.labels;
    notice_created_at := v_row.notice_created_at; address := v_address; organization_name := v_org_name;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Header item 2: the worker route's own call, with the service role; no
-- person or client claims a delivery or reads an address through it.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_claim(UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_claim(UUID, UUID, UUID, INTEGER) TO service_role;

-- ── fn_notifying_settle ─────────────────────────────────────────────────
-- Header items 5 and 6. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_notifying_settle(
  _worker UUID,
  _run UUID,
  _delivery UUID,
  _outcome TEXT,
  _error_code TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_delivery public.notifying_deliveries%ROWTYPE;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _delivery IS NULL OR _outcome IS NULL
     OR _outcome NOT IN ('sent', 'retry', 'failed', 'dropped')
     OR (_outcome = 'sent' AND _error_code IS NOT NULL)
     OR (_outcome <> 'sent' AND (_error_code IS NULL OR _error_code !~ '^[a-z0-9_]{1,64}$')) THEN
    RAISE EXCEPTION 'notifying_settle_arguments: a worker, a run, a delivery, an outcome of sent, retry, failed or dropped, and an error code for every outcome but sent'
      USING ERRCODE = '22023', DETAIL = 'notifying_settle_arguments';
  END IF;
  PERFORM public.fn_worker_lease_live(_worker, 'notifying-deliver', _run);

  SELECT * INTO v_delivery FROM public.notifying_deliveries d WHERE d.id = _delivery FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'notifying_delivery_not_found: no delivery %', _delivery
      USING ERRCODE = 'P0002', DETAIL = 'notifying_delivery_not_found';
  END IF;
  IF v_delivery.status <> 'pending' THEN
    RAISE EXCEPTION 'notifying_delivery_settled: delivery % is already %', _delivery, v_delivery.status
      USING ERRCODE = '55000', DETAIL = 'notifying_delivery_settled';
  END IF;
  IF v_delivery.lease_expires_at IS NULL THEN
    RAISE EXCEPTION 'notifying_delivery_not_claimed: delivery % is not claimed', _delivery
      USING ERRCODE = '55000', DETAIL = 'notifying_delivery_not_claimed';
  END IF;

  IF _outcome = 'sent' THEN
    UPDATE public.notifying_deliveries
       SET status = 'sent', settled_at = now(), lease_expires_at = NULL, last_error_code = NULL
     WHERE id = _delivery;
    RETURN 'sent';
  ELSIF _outcome = 'retry' AND v_delivery.attempt_count < 8 THEN
    UPDATE public.notifying_deliveries
       SET lease_expires_at = NULL, last_error_code = _error_code,
           next_retry_at = now() + make_interval(mins => LEAST(power(2, v_delivery.attempt_count)::INTEGER, 60))
     WHERE id = _delivery;
    RETURN 'pending';
  ELSIF _outcome IN ('retry', 'failed') THEN
    UPDATE public.notifying_deliveries
       SET status = 'failed', settled_at = now(), lease_expires_at = NULL, last_error_code = _error_code
     WHERE id = _delivery;
    RETURN 'failed';
  END IF;

  UPDATE public.notifying_deliveries
     SET status = 'dropped', settled_at = now(), lease_expires_at = NULL, last_error_code = _error_code
   WHERE id = _delivery;
  RETURN 'dropped';
END;
$$;

-- Header item 2: the worker route's own call, with the service role; no
-- person or client settles a delivery.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_settle(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_settle(UUID, UUID, UUID, TEXT, TEXT) TO service_role;

-- ── fn_notifying_prune ──────────────────────────────────────────────────
-- Header item 7. Granted to service_role alone (header item 2).
CREATE OR REPLACE FUNCTION public.fn_notifying_prune(
  _worker UUID,
  _run UUID,
  OUT notices_deleted INTEGER,
  OUT deliveries_dropped INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF _worker IS NULL OR _run IS NULL THEN
    RAISE EXCEPTION 'notifying_prune_arguments: a worker and a run'
      USING ERRCODE = '22023', DETAIL = 'notifying_prune_arguments';
  END IF;
  PERFORM public.fn_worker_lease_live(_worker, 'notifying-deliver', _run);

  -- Header item 7a: every organization, whatever its Notifying state.
  WITH gone AS (
    DELETE FROM public.notifying_notices n
     WHERE n.id IN (
       SELECT x.id FROM public.notifying_notices x
        WHERE x.created_at < now() - interval '400 days'
          AND NOT EXISTS (SELECT 1 FROM public.notifying_deliveries d
                           WHERE d.notice_id = x.id AND d.status = 'pending')
        ORDER BY x.created_at, x.id
        LIMIT 200
          FOR UPDATE SKIP LOCKED)
    RETURNING 1
  )
  SELECT count(*)::INTEGER INTO notices_deleted FROM gone;

  -- Header item 7b: every organization where Notifying has been off 7 days.
  WITH ended AS (
    UPDATE public.notifying_deliveries d
       SET status = 'dropped', settled_at = now(), lease_expires_at = NULL, last_error_code = 'notifying_off'
     WHERE d.id IN (
       SELECT x.id FROM public.notifying_deliveries x
        WHERE x.status = 'pending'
          AND (x.lease_expires_at IS NULL OR x.lease_expires_at <= now())
          AND NOT public.mgm_plugin_enabled_for_org(x.org_id, 'notifying')
          AND COALESCE((SELECT max(a.created_at) FROM public.mgm_plugin_audit_log a
                         WHERE a.org_id = x.org_id AND a.plugin_name = 'notifying' AND NOT a.new_enabled),
                       '-infinity'::TIMESTAMPTZ) < now() - interval '7 days'
        ORDER BY x.created_at, x.id
        LIMIT 500
          FOR UPDATE SKIP LOCKED)
    RETURNING 1
  )
  SELECT count(*)::INTEGER INTO deliveries_dropped FROM ended;
END;
$$;

-- Header item 2: the worker route's own call, with the service role; no
-- person or client runs the retention pass.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_prune(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_prune(UUID, UUID) TO service_role;

-- ── fn_notifying_health ─────────────────────────────────────────────────
-- 20261208150000's function, re-issued with the same signature, checks and
-- grant (header item 12): oldest_pending_at is now the created_at of the
-- oldest pending delivery that is claimable and overdue, NULL when none is,
-- so the watcher's `behind` signal agrees with the heartbeat. Every other
-- column is as it was.
CREATE OR REPLACE FUNCTION public.fn_notifying_health(_org_id UUID)
RETURNS TABLE (
  topic TEXT,
  subscribers INTEGER,
  pending INTEGER,
  oldest_pending_at TIMESTAMPTZ,
  failed_last_7_days INTEGER,
  last_sent_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to read notice health'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL THEN
    RAISE EXCEPTION 'notifying_arguments: an organization'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  RETURN QUERY
  WITH subs AS (
    SELECT s.topic, count(DISTINCT s.user_id)::INTEGER AS n
      FROM public.notifying_subscriptions s
     WHERE s.org_id = _org_id
       AND public.fn_notifying_recipient_is_staff(s.user_id, _org_id)
     GROUP BY s.topic
  ),
  dels AS (
    SELECT n.topic,
           count(*) FILTER (WHERE d.status = 'pending')::INTEGER AS pending,
           min(d.created_at) FILTER (
             WHERE d.status = 'pending'
               AND public.fn_notifying_delivery_claimable(d, n)
               AND public.fn_notifying_overdue(d.next_retry_at)
           ) AS oldest_pending_at,
           count(*) FILTER (WHERE d.status = 'failed' AND d.settled_at > now() - interval '7 days')::INTEGER AS failed_7d,
           max(d.settled_at) FILTER (WHERE d.status = 'sent') AS last_sent_at
      FROM public.notifying_deliveries d
      JOIN public.notifying_notices n ON n.id = d.notice_id AND n.org_id = d.org_id
     WHERE d.org_id = _org_id
     GROUP BY n.topic
  ),
  topics AS (
    SELECT s2.topic FROM public.notifying_subscriptions s2 WHERE s2.org_id = _org_id
    UNION
    SELECT d2.topic FROM dels d2
  )
  SELECT t.topic,
         COALESCE(subs.n, 0),
         COALESCE(dels.pending, 0),
         dels.oldest_pending_at,
         COALESCE(dels.failed_7d, 0),
         dels.last_sent_at
    FROM topics t
    LEFT JOIN subs ON subs.topic = t.topic
    LEFT JOIN dels ON dels.topic = t.topic
   ORDER BY t.topic;
END;
$$;

-- 20261208150000 header item 5: decided by auth.uid(), which the service role
-- does not carry, so authenticated alone (the operations functions' exception
-- to the definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_health(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_health(UUID) TO authenticated;

-- ── The cron entry ──────────────────────────────────────────────────────
-- Header item 9. Executable by no role: pg_cron runs it as its owner.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.fn_notifying_deliver_post()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_url    TEXT;
  v_secret TEXT;
BEGIN
  SELECT s.decrypted_secret INTO v_url FROM vault.decrypted_secrets s WHERE s.name = 'mgm_notifying_deliver_url' LIMIT 1;
  SELECT s.decrypted_secret INTO v_secret FROM vault.decrypted_secrets s WHERE s.name = 'mgm_scheduler_secret' LIMIT 1;
  IF v_url IS NULL OR btrim(v_url) = '' OR v_secret IS NULL OR btrim(v_secret) = '' THEN
    RAISE EXCEPTION 'notifying_deliver_not_configured: set mgm_notifying_deliver_url and mgm_scheduler_secret in Vault'
      USING ERRCODE = '55000', DETAIL = 'notifying_deliver_not_configured';
  END IF;
  RETURN net.http_post(
    url := btrim(v_url),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-mgm-scheduler-secret', btrim(v_secret)),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
END;
$$;

-- No GRANT, on purpose (header item 2): pg_cron runs it as its owner.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_deliver_post() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('mgm-notifying-deliver', '* * * * *', 'SELECT public.fn_notifying_deliver_post()');
