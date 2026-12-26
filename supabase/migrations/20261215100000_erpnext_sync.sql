-- The ERPNext plugin's job, erpnext-sync (RFC #494 § 4.4, § 5.3, § 6, § 14
-- amendments 1, 6, 7 and 8; the decisions of 14 December 2026 on #494, item
-- 4; RFC #398 § 5; ADR-010 decisions 2, 3, 5 and 7; ADR-012).
--
--  1. What this adds:
--       - the job: fn_worker_job_spec re-issued with 'erpnext-sync' (an
--         installation application job, a duty, of the erpnext plugin)
--         beside 'notifying-deliver' and 'monitoring-evaluate', its worker
--         row and that worker's 'created' event, and its pg_cron entry,
--         mgm-erpnext-sync, every 15 minutes, which calls
--         fn_erpnext_sync_tick (item 9);
--       - five columns on erpnext_postings (mapping_version, run_id,
--         customer_posting_id, create_base_url, create_company), two
--         statuses (held, skipped), a closed list for last_error_code and
--         an index for held postings (item 2);
--       - one table, erpnext_sync_state: how each organization's last run
--         went and where its scan of bills stopped (item 3);
--       - ten worker functions, each checking a live lease of the job's
--         worker first (item 4), and one predicate they share (item 4j).
--     Nothing else: no other table, column, policy or grant changes, and the
--     person-facing functions of 20261214100000 to 20261214120000 are not
--     re-issued.
--
--  2. erpnext_postings, as the job uses it.
--       - status: pending (due now or after next_retry_at), held (waiting
--         for the mapping to change, the bill to be numbered, or the
--         invoice's customer to be posted again: 'customer_blocked'),
--         drafted (an invoice recorded as a draft, which in 'draft' mode is
--         the end), posted (a customer recorded, or an invoice someone
--         submitted in the books), blocked (needs a person), failed (eight
--         attempts used), skipped (a bill with nothing to charge,
--         'invoice_empty', or issued before the cut-over as it stands now,
--         'before_cutover', which is taken again if the cut-over moves back
--         to or before the bill's issue date).
--       - run_id: the worker run that holds the posting's claim, with
--         lease_expires_at that run's lease. Set by fn_erpnext_claim,
--         cleared by every settle and release. Not a foreign key: a run row
--         is history, and a claim whose run ended is simply a lease that
--         has expired. Every function that writes a claimed posting
--         requires its own run here, so one run cannot settle another's.
--       - connection_version, create_base_url and create_company: the
--         connection version through which the last create of unknown
--         result was sent, and the address and company it was sent to (the
--         books the document may be in). fn_erpnext_begin_create writes all
--         three, just before each insert in the books; nothing here clears
--         them, and once remote_name is recorded they no longer matter. A
--         later migration that clears connection_version clears the other
--         two with it. A retry, a hold or a release leaves them alone, so a
--         posting that only failed to reach the books is never blocked. The
--         repair guard (item 4d) blocks a create of unknown result only
--         when the address or the company has changed since, not when only
--         the version has: fn_erpnext_save_connection adds 1 to the version
--         for any save that passes a secret, the same one included, which
--         is what a person does after an outage, and a document sent to the
--         same books is still found there by its unique mgm_source_id.
--       - mapping_version: the mapping version of the posting's last claim.
--         A held posting is taken again once the mapping's version is
--         higher.
--       - customer_posting_id: an invoice's customer posting. NO ACTION, not
--         CASCADE, so an invoice's record never goes with its customer's;
--         NO ACTION is checked at the end of the statement, so deleting an
--         organization still cascades both. Nullable, for rows written
--         before this migration (none in production; test fixtures), and
--         the claim never takes an invoice without one.
--       - last_error_code: one of a closed list (erpnext_postings_last_error_code_known):
--         the 11 codes of src/lib/erpnext/errors.ts, the job's own twelve and
--         the seven refusals of salesInvoiceFields (src/lib/erpnext/mapping.ts).
--         src/lib/erpnext/__tests__/sync-codes.test.ts reads this list and
--         fails while it and POSTING_CODES differ.
--
--  3. erpnext_sync_state: one row per organization the job has taken, with
--     when its part last began (last_attempt_at, which orders the next
--     run), when it last ran to the end (last_ok_at), the code it last
--     stopped with (last_code, a closed list the TypeScript SYNC_STATE_CODES
--     mirrors) and the bill its scan stopped after (scan_after_id). Staff of
--     the organization read it through one FOR SELECT policy; no API role
--     writes it; mgm_agent holds nothing and tenants have no policy. It goes
--     with the connection by cascade.
--
--  4. The worker functions. Each takes the worker and the run the route
--     leased, refuses malformed arguments (22023, DETAIL
--     erpnext_<function>_arguments) and then calls
--     fn_worker_lease_live(_worker, 'erpnext-sync', _run) before it reads or
--     locks anything of its own (20261208170000 header item 5).
--     record_remote, settle, release_unstarted, customer_missing and
--     sync_mark do not refuse while the plugin is off or the connection is
--     unverified: a document already created in the books must always get
--     its name recorded, or the in-use check of fn_erpnext_save_connection
--     misses it.
--     a. fn_erpnext_sync_due(_worker, _run, _limit 1..100): the
--        organizations a run takes, those attempted longest ago first: a
--        connection whose verified_version is its version (an unverified
--        connection is skipped, whatever its selection), at least one mode
--        on, a cut-over date (which fn_erpnext_save_selection requires
--        whenever a mode is on, D2), and erpnext, billing and community-management all on
--        (mgm_plugin_enabled_for_org; the job reads both other plugins'
--        records, as fn_monitoring_due requires Metering). Each row carries
--        the connection the run sends to (never the secret), the
--        selection, the scan's cursor and how many postings a claim would
--        take now (item 4j). It writes nothing.
--     b. fn_erpnext_sync_begin(_worker, _run, _org): stamps the
--        organization's last_attempt_at before any other work for it, so
--        an organization whose part fails or is cut off goes to the back
--        of the order, as fn_monitoring_mark_attempt does for a microgrid.
--     c. fn_erpnext_enqueue(_worker, _run, _org, _bills, at most 500): the
--        postings a page of bills owes, ON CONFLICT DO NOTHING: a customer
--        posting for the bill's tenant while customers are on, and an
--        invoice posting linked to it while invoices are. A bill that is
--        not the organization's (its period's microgrid's community) or
--        whose period is not closed raises 22023
--        erpnext_enqueue_foreign: billing's reader already filters both, so
--        that is a bug. A bill with no issue date, or issued before the
--        cut-over as it stands now, is skipped and counted, not raised: the
--        cut-over may have moved since the route read the bills. Answers
--        what it added and skipped, and how many postings a claim would
--        take now. Writes nothing while the plugin is off.
--     d. fn_erpnext_claim(_worker, _run, _org, _kind, _connection_version,
--        _mapping_version, _limit 1..10): returns nothing while the plugin
--        or the kind's mode is off; one 'stale' row, claiming nothing, when
--        the connection is unverified or not the version the run read, or
--        the mapping is missing or not the version the run checked; else up
--        to _limit postings due (item 4j), oldest first, FOR NO KEY UPDATE
--        SKIP LOCKED; nothing without a cut-over date. For each invoice
--        first: nothing ever sent (no name, no connection_version) and its
--        bill now before the cut-over: settled skipped 'before_cutover';
--        its customer posting blocked or failed: settled held
--        'customer_blocked' (taken again once the customer is posted, by a
--        person's retry and the run after it), so neither waits unseen as
--        a pending posting. Then, for each: the repair guard (no name recorded, and a
--        create of unknown result sent through another connection version:
--        settled blocked 'connection_changed' when it was sent to another
--        address or company than the connection's now; when it was sent to
--        the same books, its connection_version moves to the connection's
--        version and it is claimed, so the job's lookup by mgm_source_id
--        adopts the document if it is there, the rule CLAUDE.md's ERPNext
--        paragraph states and ADR-012 D4 records); eight attempts already
--        used (by leases that expired): settled failed 'attempts_exhausted';
--        otherwise claimed: pending, its attempt counted, this run's id and
--        lease, and the mapping version. An invoice is answered with its
--        customer's name in the books.
--     e. fn_erpnext_begin_create(_worker, _run, _posting,
--        _connection_version): called just before each insert in the
--        books. Refuses (55000 erpnext_posting_not_claimed) a posting that
--        is not pending, not this run's, or already named. Answers 'stale',
--        writing nothing, when the plugin, billing or community management
--        (whose records the document is made from, item 4a) is off for the
--        organization, the kind's mode is off, or the connection is
--        unverified or not the version the run read; 'blocked' (settled
--        'connection_changed') when an earlier create of unknown result
--        went through another version to another address or company;
--        'skipped' (settled skipped 'before_cutover') when the invoice's
--        bill is now before the cut-over, since the job has just looked for
--        the document by its source id and not found it; else
--        records the version, the address and the company in
--        connection_version, create_base_url and create_company and answers
--        'ok'.
--     f. fn_erpnext_record_remote(_worker, _run, _posting, _remote_name,
--        _base_url, _company): records the document's name in the books.
--        It locks the connection row FOR SHARE first, which is what makes
--        fn_erpnext_save_connection's in-use check sound (amendment 6): a
--        save that would change the address or company waits for this
--        transaction and then sees the name. When the connection's address
--        or company is no longer the one the run sent the document to, the
--        posting is settled blocked 'connection_changed' and no name is
--        recorded: the document is in other books. A key or secret change
--        alone does not block. The same name again is a no-op; another
--        name raises 55000 erpnext_remote_conflict (the job never creates
--        a posting that has a name, so this is a bug guard).
--     g. fn_erpnext_settle(_worker, _run, _posting, _outcome, _code,
--        _posted_total): a claimed posting's outcome. Refuses, in order,
--        its arguments (22023; each outcome takes its own codes), a lease
--        that is not live, an unknown posting (P0002
--        erpnext_posting_not_found), one not pending (55000
--        erpnext_posting_settled), one another run holds (55000
--        erpnext_posting_not_claimed), and posted or drafted with no name
--        recorded (55000 erpnext_posting_unrecorded). Outcomes:
--          posted    no code; posted_at = now()
--          drafted   no code; sales invoices only
--          retry     a transient code, or mgm_error (MGM's own step failed
--                    for this one posting: a reader's or a database
--                    function's refusal, so the posting waits and the run
--                    goes on with the others): pending again, due at the first
--                    run at least LEAST(15 minutes x 2^(attempt - 1),
--                    12 hours) after the run that tried it began, so 15,
--                    30, 60, 120, 240, 480 and 720 minutes on the job's
--                    15-minute schedule, and failed with the code after the
--                    8th attempt. The wait is counted from the run's
--                    started_at less one minute, not from the settle: a
--                    posting settled late in its run would otherwise miss
--                    the run 15 minutes after it and wait a whole extra
--                    tick. A run ends within its lease (the time bound plus
--                    60 seconds), so it never sees its own retry.
--          blocked   a posting-level code: waits for a person
--          held      a held code: waits, attempt refunded
--          skipped   invoice_empty or before_cutover: nothing to record
--          release   no code (something changed since the claim): pending
--                    and due now, attempt refunded. An organization-level
--                    code: the organization stops for this run, and the
--                    posting keeps its attempt and waits as a retry does,
--                    failed with the code after the 8th attempt, so a code
--                    that comes from one document (a 403 on one record
--                    under a user permission, a source id two documents
--                    carry) is not the first claimed by every run forever.
--        Every outcome clears run_id and lease_expires_at and leaves
--        connection_version, create_base_url and create_company alone.
--        Returns the status afterwards.
--     h. fn_erpnext_release_unstarted(_worker, _run, _postings, at most
--        100): claimed postings of this run the job did not start before
--        its deadline or a stop: attempt refunded, claim cleared.
--     i. fn_erpnext_sync_mark(_worker, _run, _org, _code, _scan_after_id):
--        how the organization's part ended (NULL, which also sets
--        last_ok_at, or a code of the closed list), and the scan's cursor.
--     j. fn_erpnext_posting_due(_p, _mapping_version, _cutover), SECURITY
--        INVOKER and executable by no API role, the rule fn_erpnext_claim
--        claims by and fn_erpnext_sync_due and fn_erpnext_enqueue count by,
--        written once: no live claim, and for a customer, pending past its
--        next retry. For an invoice (one with no customer posting is never
--        due): pending or held, nothing ever sent and its bill not issued
--        on or after the cut-over (due to be skipped); otherwise pending
--        past its next retry, or held with an older mapping version, or
--        held 'invoice_not_issued' whose bill is now numbered and dated, or
--        held 'customer_blocked', or skipped 'before_cutover' whose bill is
--        now on or after the cut-over, and its customer posted, or its
--        customer blocked or failed and the invoice not already held
--        'customer_blocked' (due to be held).
--     k. fn_erpnext_customer_missing(_worker, _run, _posting,
--        _remote_name): an invoice this run holds whose customer the books
--        no longer hold by the name the claim answered. The customer
--        posting, if it is still posted under that name, is settled
--        blocked 'remote_missing' with its name kept, so a person sees the
--        customer and not only its invoices; nothing else marks a posted
--        customer, which is never due again. The invoice goes back to
--        pending with 'customer_missing', its attempt refunded and its
--        claim cleared. With its customer blocked it is due at once to be
--        held: the next claim holds it 'customer_blocked' (item 4j,
--        fn_erpnext_posting_due), and once the customer is posted again it
--        goes on by itself. Refuses (55000
--        erpnext_posting_not_claimed) a posting that is not a pending
--        invoice this run holds. Answers 'blocked' when it blocked the
--        customer, else 'unchanged'.
--
--  5. Grants (RFC #398 open question 1, option (a), decided for this job;
--     RFC #494 decision 4). The ten worker functions REVOKE EXECUTE FROM
--     PUBLIC, anon, authenticated and GRANT service_role alone: their only
--     caller is POST /api/workers/erpnext-sync, which holds the service role
--     anyway (sending decrypts the connection's secret through
--     fn_erpnext_connection_secret, 20261214110000), and no person or client
--     token may claim or settle a posting. This is the exception to
--     CLAUDE.md's SECURITY DEFINER grant convention the other jobs' worker
--     functions make too. Revoking from PUBLIC keeps mgm_agent and
--     mgm_worker out. The lease check records, it does not narrow: anyone
--     holding the service-role key can open a lease and then call them, so
--     the key stays the boundary. fn_erpnext_sync_tick and
--     fn_erpnext_posting_due are executable by no API role.
--     fn_erpnext_connection_secret takes no lease (decision D10 on #494's
--     PR 4): a decrypt writes nothing, and the key is the boundary either
--     way. erpnext_sync.test.ts pins the grants.
--
--  6. Lock order.
--       - The job's functions: the worker row FOR SHARE (fn_worker_lease_live),
--         then erpnext_connections FOR SHARE, then erpnext_mappings FOR
--         SHARE (the claim only), then erpnext_postings rows
--         (fn_erpnext_customer_missing: the invoice, then its customer).
--         fn_erpnext_sync_begin and fn_erpnext_sync_mark lock only their
--         erpnext_sync_state row (its foreign key takes KEY SHARE on the
--         connection row).
--       - The person-facing functions (fn_erpnext_save_connection,
--         fn_erpnext_save_selection, fn_erpnext_save_mapping,
--         fn_erpnext_connection_verified): the connection FOR UPDATE, then
--         the mapping FOR UPDATE; they read postings without a lock.
--     No job function takes a stronger lock on the connection or the
--     mapping, and none takes a share lock and then upgrades it, so a job
--     function and a person's save wait for each other and never deadlock.
--     The retry action (a later pull request) takes the connection before
--     any posting. Every job function is one short transaction: no lock is
--     held across a call to the books.
--
--  7. Realtime: erpnext_sync_state does not join supabase_realtime
--     (agent_role.test.ts fails otherwise), and no other table changes.
--
--  8. The job is a duty: this migration creates its one worker and the
--     'created' event, with no actor, and code-owner review of this file is
--     its approval; a super admin may pause it for at most 24 hours (the
--     workers view, 20261209100000) and nobody ends it. While ERPNext is off
--     for an organization the job takes no work from it ('skip').
--
--  9. The cron entry posts to the job's route with net.http_post, reading
--     the route's URL (Vault 'mgm_erpnext_sync_url') and the scheduler's
--     header secret (Vault 'mgm_scheduler_secret'), and sends the secret in
--     x-mgm-scheduler-secret, never in Authorization: Bearer, which
--     middleware reads as a client's token. With either Vault entry missing
--     or blank it raises 55000 erpnext_sync_not_configured, so the cron run
--     is recorded as failed in cron.job_run_details and nothing is called.
--     pg_net's timeout, 110 seconds, is longer than the route's maxDuration
--     (100 seconds); the route records its run whatever pg_net waits for.
--     docs/runbooks/backup-and-restore.md re-creates the cron entry after a
--     restore and clears the connections' verified marks first (amendment
--     7), and has the URL's Vault row.
--
-- 10. Running release: the release before this one has no route at
--     /api/workers/erpnext-sync, so until the application ships, a tick
--     that finds its Vault entries reaches a 404 (no lease is opened,
--     nothing is written) and the duty shows "no recorded run" on the
--     workers view, as the other jobs did; a tick without them raises.
--     Postings wait. Apply the migration with the release that ships the
--     route, and set the URL's Vault entry then (docs/releasing.md).
--     erpnext_postings is empty in production, so nothing needs a backfill.
--
-- 11. Rollback:
--       SELECT cron.unschedule('mgm-erpnext-sync');
--       DROP FUNCTION IF EXISTS public.fn_erpnext_sync_tick();
--       DROP FUNCTION IF EXISTS public.fn_erpnext_customer_missing(UUID, UUID, UUID, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_sync_mark(UUID, UUID, UUID, TEXT, UUID);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_release_unstarted(UUID, UUID, UUID[]);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_settle(UUID, UUID, UUID, TEXT, TEXT, NUMERIC);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_record_remote(UUID, UUID, UUID, TEXT, TEXT, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_begin_create(UUID, UUID, UUID, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_claim(UUID, UUID, UUID, TEXT, INTEGER, INTEGER, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_enqueue(UUID, UUID, UUID, UUID[]);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_sync_begin(UUID, UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_sync_due(UUID, UUID, INTEGER);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_posting_due(public.erpnext_postings, INTEGER, DATE);
--       DROP TABLE IF EXISTS public.erpnext_sync_state;
--       DELETE FROM public.mgm_workers WHERE job = 'erpnext-sync';
--     then put erpnext_postings back as 20261214100000 left it (drop the
--     five columns, the held index and the new CHECKs, and restore the
--     status and code-shape CHECKs, after deleting any held or skipped
--     row), re-issue fn_worker_job_spec as 20261209140000 wrote it, and
--     remove the WORKER_JOBS and WORKER_ROUTES entries.
--
-- Idempotent: CREATE OR REPLACE, IF NOT EXISTS / DROP ... IF EXISTS, an
-- insert that does nothing for an existing worker, and cron.schedule, which
-- replaces a job of the same name, so a re-run converges on the same state.

-- ── 1. The job ──────────────────────────────────────────────────────────
-- In the shape 20261208120000 gives at the function (worker-jobs.test.ts
-- parses it), re-issued whole with every job.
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
    WHEN 'monitoring-evaluate' THEN
      plugin := 'monitoring'; scope := 'installation'; kind := 'application';
      failure_limit := 5; while_off := 'skip';
    WHEN 'erpnext-sync' THEN
      plugin := 'erpnext'; scope := 'installation'; kind := 'application';
      failure_limit := 4; while_off := 'skip';
    ELSE NULL;
  END CASE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_worker_job_spec(TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- The duty's worker and its 'created' event, written once (header item 8).
WITH created AS (
  INSERT INTO public.mgm_workers (job, scope_type, org_id, label)
  VALUES ('erpnext-sync', 'installation', NULL, 'ERPNext: record customers and invoices')
  ON CONFLICT ON CONSTRAINT mgm_workers_job_org_key DO NOTHING
  RETURNING id
)
INSERT INTO public.mgm_worker_events (worker_id, action, actor_user_id)
SELECT id, 'created', NULL FROM created;

-- ── 2. erpnext_postings ─────────────────────────────────────────────────
-- Header item 2.
ALTER TABLE public.erpnext_postings
  ADD COLUMN IF NOT EXISTS mapping_version INTEGER NULL,
  ADD COLUMN IF NOT EXISTS run_id UUID NULL,
  ADD COLUMN IF NOT EXISTS customer_posting_id UUID NULL REFERENCES public.erpnext_postings(id),
  ADD COLUMN IF NOT EXISTS create_base_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS create_company TEXT NULL;

ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_mapping_version_positive;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_mapping_version_positive CHECK (mapping_version IS NULL OR mapping_version >= 1);
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_connection_version_positive;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_connection_version_positive CHECK (connection_version IS NULL OR connection_version >= 1);
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_customer_link_kind;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_customer_link_kind CHECK (kind = 'sales_invoice' OR customer_posting_id IS NULL);
-- A claim is a run and its lease together.
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_claim_together;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_claim_together CHECK ((run_id IS NULL) = (lease_expires_at IS NULL));

ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_status_known;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_status_known
  CHECK (status IN ('pending', 'held', 'drafted', 'posted', 'blocked', 'failed', 'skipped'));

ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_last_error_code_shape;
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_last_error_code_known;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_last_error_code_known CHECK (last_error_code IS NULL OR last_error_code = ANY (ARRAY[
    'erpnext_url_refused', 'erpnext_unreachable', 'erpnext_timeout', 'erpnext_redirected', 'erpnext_unauthorized',
    'erpnext_forbidden', 'erpnext_not_found', 'erpnext_duplicate', 'erpnext_rejected', 'erpnext_unavailable',
    'erpnext_bad_response',
    'total_mismatch', 'connection_changed', 'duplicate_unresolved', 'remote_cancelled', 'remote_missing',
    'source_missing', 'customer_missing', 'attempts_exhausted', 'invoice_not_issued', 'customer_blocked',
    'before_cutover', 'mgm_error',
    'invoice_not_ready', 'currency_mismatch', 'cost_center_unmapped', 'tax_account_unmapped',
    'service_charge_item_unmapped', 'tier_rate_unknown', 'invoice_empty'
  ]::TEXT[]));

CREATE INDEX IF NOT EXISTS erpnext_postings_held_idx
  ON public.erpnext_postings (org_id) WHERE status = 'held';
CREATE INDEX IF NOT EXISTS erpnext_postings_customer_posting_idx
  ON public.erpnext_postings (customer_posting_id) WHERE customer_posting_id IS NOT NULL;

-- ── 3. erpnext_sync_state ───────────────────────────────────────────────
-- Header item 3.
CREATE TABLE IF NOT EXISTS public.erpnext_sync_state (
  org_id UUID PRIMARY KEY REFERENCES public.erpnext_connections(org_id) ON DELETE CASCADE,
  last_attempt_at TIMESTAMPTZ NOT NULL,
  last_ok_at TIMESTAMPTZ NULL,
  last_code TEXT NULL,
  scan_after_id UUID NULL,
  CONSTRAINT erpnext_sync_state_last_code_known CHECK (last_code IS NULL OR last_code = ANY (ARRAY[
    'mapping_required', 'mapping_invalid', 'source_id_invalid', 'connection_changed', 'stale', 'incomplete', 'organization_failed',
    'erpnext_url_refused', 'erpnext_unreachable', 'erpnext_timeout', 'erpnext_redirected', 'erpnext_unauthorized',
    'erpnext_forbidden', 'erpnext_not_found', 'erpnext_duplicate', 'erpnext_rejected', 'erpnext_unavailable',
    'erpnext_bad_response'
  ]::TEXT[]))
);

COMMENT ON TABLE public.erpnext_sync_state IS
  'How the erpnext-sync job last went for an organization: when its part began and last ran to the end, the closed code it last stopped with, and where its scan of bills stopped. Read by staff of the organization; written only by the job''s functions.';

ALTER TABLE public.erpnext_sync_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff can read their organization's ERPNext sync state" ON public.erpnext_sync_state;
CREATE POLICY "Staff can read their organization's ERPNext sync state"
  ON public.erpnext_sync_state FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

REVOKE ALL ON public.erpnext_sync_state FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.erpnext_sync_state TO authenticated, service_role;

-- ── 4. The worker functions ─────────────────────────────────────────────

-- ── fn_erpnext_posting_due ──────────────────────────────────────────────
-- Header item 4j. VOLATILE: a claim's lease is judged by clock_timestamp(),
-- as fn_worker_lease_live judges a run's.
CREATE OR REPLACE FUNCTION public.fn_erpnext_posting_due(
  _p public.erpnext_postings,
  _mapping_version INTEGER,
  _cutover DATE
)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH s AS (
    SELECT
      -- The bill is issued on or after the cut-over as it stands now.
      (_p.kind = 'sales_invoice' AND _cutover IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.billing_line_items b
          WHERE b.id = _p.source_id AND b.issue_date IS NOT NULL AND b.issue_date >= _cutover)) AS on_cutover,
      -- No document of it can be in the books: nothing was ever sent.
      (_p.remote_name IS NULL AND _p.connection_version IS NULL) AS never_sent,
      c.status AS customer_status,
      c.remote_name AS customer_name
    FROM (SELECT 1) AS one
    LEFT JOIN public.erpnext_postings c ON c.id = _p.customer_posting_id
  )
  SELECT COALESCE((_p.lease_expires_at IS NULL OR _p.lease_expires_at < clock_timestamp())
     AND CASE
       WHEN _p.kind = 'customer' THEN
         _p.status = 'pending' AND (_p.next_retry_at IS NULL OR _p.next_retry_at <= now())
       WHEN _p.customer_posting_id IS NULL THEN false
       -- Before the cut-over and never sent: due to be skipped 'before_cutover'.
       WHEN NOT s.on_cutover AND s.never_sent THEN _p.status IN ('pending', 'held')
       ELSE (
            (_p.status = 'pending' AND (_p.next_retry_at IS NULL OR _p.next_retry_at <= now()))
         OR (_p.status = 'held' AND _mapping_version IS NOT NULL AND _p.mapping_version IS NOT NULL
             AND _p.mapping_version < _mapping_version)
         OR (_p.status = 'held' AND _p.last_error_code = 'invoice_not_issued' AND EXISTS (
               SELECT 1 FROM public.billing_line_items b
                WHERE b.id = _p.source_id AND b.invoice_number IS NOT NULL AND b.issue_date IS NOT NULL))
         OR (_p.status = 'held' AND _p.last_error_code = 'customer_blocked')
         OR (_p.status = 'skipped' AND _p.last_error_code = 'before_cutover' AND s.on_cutover)
       ) AND (
            -- Its customer is posted: the invoice can be drafted.
            (s.customer_status = 'posted' AND s.customer_name IS NOT NULL)
            -- Its customer needs a person: due to be held 'customer_blocked',
            -- unless it already is.
         OR (s.customer_status IN ('blocked', 'failed')
             AND NOT (_p.status = 'held' AND _p.last_error_code = 'customer_blocked'))
       )
     END, false)
    FROM s;
$$;

-- No GRANT, on purpose: its callers are the definer functions below.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_posting_due(public.erpnext_postings, INTEGER, DATE) FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_erpnext_sync_due ─────────────────────────────────────────────────
-- Header item 4a.
CREATE OR REPLACE FUNCTION public.fn_erpnext_sync_due(_worker UUID, _run UUID, _limit INTEGER)
RETURNS TABLE (
  org_id UUID,
  base_url TEXT,
  company TEXT,
  api_key TEXT,
  connection_version INTEGER,
  customers_mode TEXT,
  invoices_mode TEXT,
  cutover_date DATE,
  scan_after_id UUID,
  claimable INTEGER
)
LANGUAGE plpgsql
-- Not STABLE: the lease check takes the worker row FOR SHARE.
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'erpnext_sync_due_arguments: a worker, a run and a limit of 1 to 100'
      USING ERRCODE = '22023', DETAIL = 'erpnext_sync_due_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  RETURN QUERY
  SELECT c.org_id, c.base_url, c.company, c.api_key, c.version, c.customers_mode, c.invoices_mode,
         c.cutover_date, s.scan_after_id,
         (SELECT count(*)
            FROM public.erpnext_postings p
           WHERE p.org_id = c.org_id
             AND ((p.kind = 'customer' AND c.customers_mode = 'on')
               OR (p.kind = 'sales_invoice' AND c.invoices_mode <> 'off'))
             AND public.fn_erpnext_posting_due(p, m.version, c.cutover_date))::INTEGER
    FROM public.erpnext_connections c
    LEFT JOIN public.erpnext_sync_state s ON s.org_id = c.org_id
    LEFT JOIN public.erpnext_mappings m ON m.org_id = c.org_id
   WHERE c.verified_version = c.version
     AND (c.customers_mode <> 'off' OR c.invoices_mode <> 'off')
     AND c.cutover_date IS NOT NULL
     AND public.mgm_plugin_enabled_for_org(c.org_id, 'erpnext')
     AND public.mgm_plugin_enabled_for_org(c.org_id, 'billing')
     AND public.mgm_plugin_enabled_for_org(c.org_id, 'community-management')
   ORDER BY s.last_attempt_at NULLS FIRST, c.org_id
   LIMIT _limit;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_sync_due(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_sync_due(UUID, UUID, INTEGER) TO service_role;

-- ── fn_erpnext_sync_begin ───────────────────────────────────────────────
-- Header item 4b.
CREATE OR REPLACE FUNCTION public.fn_erpnext_sync_begin(_worker UUID, _run UUID, _org UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _org IS NULL THEN
    RAISE EXCEPTION 'erpnext_sync_begin_arguments: a worker, a run and an organization'
      USING ERRCODE = '22023', DETAIL = 'erpnext_sync_begin_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  INSERT INTO public.erpnext_sync_state AS s (org_id, last_attempt_at)
  VALUES (_org, now())
  ON CONFLICT (org_id) DO UPDATE SET last_attempt_at = GREATEST(now(), s.last_attempt_at);
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_sync_begin(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_sync_begin(UUID, UUID, UUID) TO service_role;

-- ── fn_erpnext_enqueue ──────────────────────────────────────────────────
-- Header item 4c.
CREATE OR REPLACE FUNCTION public.fn_erpnext_enqueue(_worker UUID, _run UUID, _org UUID, _bills UUID[])
RETURNS TABLE (customers_added INTEGER, invoices_added INTEGER, skipped_before_cutover INTEGER, claimable INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_conn     public.erpnext_connections%ROWTYPE;
  v_mapping  INTEGER;
  v_bill     RECORD;
  v_customer UUID;
  v_invoice  UUID;
  v_customers INTEGER := 0;
  v_invoices  INTEGER := 0;
  v_skipped   INTEGER := 0;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _org IS NULL OR _bills IS NULL
     OR cardinality(_bills) > 500 OR array_position(_bills, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'erpnext_enqueue_arguments: a worker, a run, an organization and at most 500 bills'
      USING ERRCODE = '22023', DETAIL = 'erpnext_enqueue_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  IF NOT public.mgm_plugin_enabled_for_org(_org, 'erpnext') THEN
    RETURN QUERY SELECT 0, 0, 0, 0;
    RETURN;
  END IF;

  SELECT * INTO v_conn FROM public.erpnext_connections c WHERE c.org_id = _org FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, 0, 0, 0;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM unnest(_bills) AS x(id)
      LEFT JOIN public.billing_line_items b ON b.id = x.id
      LEFT JOIN public.billing_periods bp ON bp.id = b.billing_period_id
      LEFT JOIN public.microgrids m ON m.id = bp.microgrid_id
      LEFT JOIN public.communities co ON co.id = m.community_id
     WHERE co.org_id IS DISTINCT FROM _org OR bp.status IS DISTINCT FROM 'closed'
  ) THEN
    RAISE EXCEPTION 'erpnext_enqueue_foreign: a bill that is not one of the organization''s bills of a closed period'
      USING ERRCODE = '22023', DETAIL = 'erpnext_enqueue_foreign';
  END IF;

  FOR v_bill IN
    SELECT DISTINCT b.id, b.tenant_id, b.issue_date
      FROM public.billing_line_items b
     WHERE b.id = ANY (_bills)
     ORDER BY b.id
  LOOP
    IF v_bill.issue_date IS NULL OR v_conn.cutover_date IS NULL OR v_bill.issue_date < v_conn.cutover_date THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    IF v_conn.customers_mode = 'on' THEN
      v_customer := NULL;
      INSERT INTO public.erpnext_postings (org_id, kind, source_id)
      VALUES (_org, 'customer', v_bill.tenant_id)
      ON CONFLICT ON CONSTRAINT erpnext_postings_source_once DO NOTHING
      RETURNING id INTO v_customer;
      IF v_customer IS NOT NULL THEN
        v_customers := v_customers + 1;
      END IF;
    END IF;

    IF v_conn.invoices_mode <> 'off' THEN
      SELECT p.id INTO v_customer
        FROM public.erpnext_postings p
       WHERE p.org_id = _org AND p.kind = 'customer' AND p.source_id = v_bill.tenant_id;
      v_invoice := NULL;
      INSERT INTO public.erpnext_postings (org_id, kind, source_id, customer_posting_id)
      VALUES (_org, 'sales_invoice', v_bill.id, v_customer)
      ON CONFLICT ON CONSTRAINT erpnext_postings_source_once DO NOTHING
      RETURNING id INTO v_invoice;
      IF v_invoice IS NOT NULL THEN
        v_invoices := v_invoices + 1;
      END IF;
    END IF;
  END LOOP;

  SELECT mp.version INTO v_mapping FROM public.erpnext_mappings mp WHERE mp.org_id = _org;

  RETURN QUERY
  SELECT v_customers, v_invoices, v_skipped,
         (SELECT count(*)
            FROM public.erpnext_postings p
           WHERE p.org_id = _org
             AND ((p.kind = 'customer' AND v_conn.customers_mode = 'on')
               OR (p.kind = 'sales_invoice' AND v_conn.invoices_mode <> 'off'))
             AND public.fn_erpnext_posting_due(p, v_mapping, v_conn.cutover_date))::INTEGER;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_enqueue(UUID, UUID, UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_enqueue(UUID, UUID, UUID, UUID[]) TO service_role;

-- ── fn_erpnext_claim ────────────────────────────────────────────────────
-- Header item 4d.
CREATE OR REPLACE FUNCTION public.fn_erpnext_claim(
  _worker UUID,
  _run UUID,
  _org UUID,
  _kind TEXT,
  _connection_version INTEGER,
  _mapping_version INTEGER,
  _limit INTEGER
)
RETURNS TABLE (
  disposition TEXT,
  posting_id UUID,
  source_id UUID,
  attempt_count INTEGER,
  remote_name TEXT,
  create_connection_version INTEGER,
  customer_remote_name TEXT,
  error_code TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_conn     public.erpnext_connections%ROWTYPE;
  v_mapping  INTEGER;
  v_lease    TIMESTAMPTZ;
  v_p        public.erpnext_postings%ROWTYPE;
  v_customer TEXT;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _org IS NULL
     OR _kind IS NULL OR _kind NOT IN ('customer', 'sales_invoice')
     OR _connection_version IS NULL OR _connection_version < 1
     OR _mapping_version IS NULL OR _mapping_version < 1
     OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'erpnext_claim_arguments: a worker, a run, an organization, a kind, two versions and a limit of 1 to 10'
      USING ERRCODE = '22023', DETAIL = 'erpnext_claim_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  IF NOT public.mgm_plugin_enabled_for_org(_org, 'erpnext') THEN
    RETURN;
  END IF;

  SELECT * INTO v_conn FROM public.erpnext_connections c WHERE c.org_id = _org FOR SHARE;
  -- No cut-over sends nothing (D2): fn_erpnext_save_selection requires one
  -- whenever a mode is on, and fn_erpnext_sync_due takes no organization
  -- without one.
  IF NOT FOUND
     OR v_conn.cutover_date IS NULL
     OR (_kind = 'customer' AND v_conn.customers_mode <> 'on')
     OR (_kind = 'sales_invoice' AND v_conn.invoices_mode = 'off') THEN
    RETURN;
  END IF;
  IF v_conn.verified_version IS DISTINCT FROM v_conn.version OR v_conn.version <> _connection_version THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID, NULL::INTEGER, NULL::TEXT, NULL::INTEGER, NULL::TEXT, NULL::TEXT;
    RETURN;
  END IF;

  SELECT mp.version INTO v_mapping FROM public.erpnext_mappings mp WHERE mp.org_id = _org FOR SHARE;
  IF NOT FOUND OR v_mapping <> _mapping_version THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID, NULL::INTEGER, NULL::TEXT, NULL::INTEGER, NULL::TEXT, NULL::TEXT;
    RETURN;
  END IF;

  SELECT r.lease_expires_at INTO v_lease FROM public.mgm_worker_runs r WHERE r.id = _run;

  FOR v_p IN
    SELECT p.*
      FROM public.erpnext_postings p
     WHERE p.org_id = _org AND p.kind = _kind
       AND public.fn_erpnext_posting_due(p, _mapping_version, v_conn.cutover_date)
     ORDER BY p.created_at, p.id
     LIMIT _limit
       FOR NO KEY UPDATE OF p SKIP LOCKED
  LOOP
    -- Invoices that would otherwise wait unseen (header item 4d): one whose
    -- bill is now before the cut-over and of which nothing was ever sent is
    -- skipped 'before_cutover'; one whose customer posting needs a person
    -- is held 'customer_blocked' until its customer is posted again.
    IF _kind = 'sales_invoice' THEN
      IF v_p.remote_name IS NULL AND v_p.connection_version IS NULL AND NOT EXISTS (
           SELECT 1 FROM public.billing_line_items b
            WHERE b.id = v_p.source_id AND b.issue_date IS NOT NULL AND b.issue_date >= v_conn.cutover_date) THEN
        UPDATE public.erpnext_postings
           SET status = 'skipped', last_error_code = 'before_cutover', next_retry_at = NULL,
               run_id = NULL, lease_expires_at = NULL, updated_at = now()
         WHERE id = v_p.id;
        RETURN QUERY SELECT 'skipped'::TEXT, v_p.id, v_p.source_id, v_p.attempt_count, NULL::TEXT,
                            v_p.connection_version, NULL::TEXT, 'before_cutover'::TEXT;
        CONTINUE;
      END IF;
      IF EXISTS (SELECT 1 FROM public.erpnext_postings c
                  WHERE c.id = v_p.customer_posting_id AND c.status IN ('blocked', 'failed')) THEN
        UPDATE public.erpnext_postings
           SET status = 'held', last_error_code = 'customer_blocked', next_retry_at = NULL,
               mapping_version = _mapping_version, run_id = NULL, lease_expires_at = NULL, updated_at = now()
         WHERE id = v_p.id;
        RETURN QUERY SELECT 'held'::TEXT, v_p.id, v_p.source_id, v_p.attempt_count, NULL::TEXT,
                            v_p.connection_version, NULL::TEXT, 'customer_blocked'::TEXT;
        CONTINUE;
      END IF;
    END IF;

    -- The repair guard (header items 2 and 4d; CLAUDE.md's ERPNext
    -- paragraph; ADR-012 D4): a create of unknown result sent to other books
    -- is blocked; one sent to the same books through an older version only
    -- moves to the connection's version, and the job's lookup by
    -- mgm_source_id adopts the document if it is there.
    IF v_p.remote_name IS NULL AND v_p.connection_version IS NOT NULL AND v_p.connection_version <> v_conn.version THEN
      IF v_p.create_base_url IS DISTINCT FROM v_conn.base_url OR v_p.create_company IS DISTINCT FROM v_conn.company THEN
        UPDATE public.erpnext_postings
           SET status = 'blocked', last_error_code = 'connection_changed', next_retry_at = NULL,
               run_id = NULL, lease_expires_at = NULL, updated_at = now()
         WHERE id = v_p.id;
        RETURN QUERY SELECT 'blocked'::TEXT, v_p.id, v_p.source_id, v_p.attempt_count, NULL::TEXT,
                            v_p.connection_version, NULL::TEXT, 'connection_changed'::TEXT;
        CONTINUE;
      END IF;
      v_p.connection_version := v_conn.version;
    END IF;

    IF v_p.attempt_count >= 8 THEN
      UPDATE public.erpnext_postings
         SET status = 'failed', last_error_code = 'attempts_exhausted', next_retry_at = NULL,
             run_id = NULL, lease_expires_at = NULL, updated_at = now()
       WHERE id = v_p.id;
      RETURN QUERY SELECT 'failed'::TEXT, v_p.id, v_p.source_id, v_p.attempt_count, NULL::TEXT,
                          v_p.connection_version, NULL::TEXT, 'attempts_exhausted'::TEXT;
      CONTINUE;
    END IF;

    UPDATE public.erpnext_postings
       SET status = 'pending', attempt_count = v_p.attempt_count + 1, run_id = _run, lease_expires_at = v_lease,
           mapping_version = _mapping_version, connection_version = v_p.connection_version, updated_at = now()
     WHERE id = v_p.id;

    v_customer := NULL;
    IF v_p.customer_posting_id IS NOT NULL THEN
      SELECT c.remote_name INTO v_customer FROM public.erpnext_postings c WHERE c.id = v_p.customer_posting_id;
    END IF;

    RETURN QUERY SELECT 'claimed'::TEXT, v_p.id, v_p.source_id, v_p.attempt_count + 1, v_p.remote_name,
                        v_p.connection_version, v_customer, NULL::TEXT;
  END LOOP;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_claim(UUID, UUID, UUID, TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_claim(UUID, UUID, UUID, TEXT, INTEGER, INTEGER, INTEGER) TO service_role;

-- ── fn_erpnext_begin_create ─────────────────────────────────────────────
-- Header item 4e.
CREATE OR REPLACE FUNCTION public.fn_erpnext_begin_create(_worker UUID, _run UUID, _posting UUID, _connection_version INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org  UUID;
  v_conn public.erpnext_connections%ROWTYPE;
  v_p    public.erpnext_postings%ROWTYPE;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _posting IS NULL OR _connection_version IS NULL OR _connection_version < 1 THEN
    RAISE EXCEPTION 'erpnext_begin_create_arguments: a worker, a run, a posting and a connection version'
      USING ERRCODE = '22023', DETAIL = 'erpnext_begin_create_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  -- The organization, read without a lock, so the connection is locked
  -- before the posting (header item 6).
  SELECT p.org_id INTO v_org FROM public.erpnext_postings p WHERE p.id = _posting;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_posting_not_found: no posting %', _posting
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_posting_not_found';
  END IF;
  SELECT * INTO v_conn FROM public.erpnext_connections c WHERE c.org_id = v_org FOR SHARE;
  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting FOR UPDATE;

  IF v_p.run_id IS DISTINCT FROM _run OR v_p.status <> 'pending' OR v_p.remote_name IS NOT NULL THEN
    RAISE EXCEPTION 'erpnext_posting_not_claimed: posting % is not an unnamed posting this run holds', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_not_claimed';
  END IF;

  IF v_conn.org_id IS NULL
     OR NOT public.mgm_plugin_enabled_for_org(v_org, 'erpnext')
     OR NOT public.mgm_plugin_enabled_for_org(v_org, 'billing')
     OR NOT public.mgm_plugin_enabled_for_org(v_org, 'community-management')
     OR (v_p.kind = 'customer' AND v_conn.customers_mode <> 'on')
     OR (v_p.kind = 'sales_invoice' AND v_conn.invoices_mode = 'off')
     OR v_conn.verified_version IS DISTINCT FROM v_conn.version
     OR v_conn.version <> _connection_version THEN
    RETURN 'stale';
  END IF;

  -- The repair guard's rule (header item 4d): only other books block.
  IF v_p.connection_version IS NOT NULL AND v_p.connection_version <> v_conn.version
     AND (v_p.create_base_url IS DISTINCT FROM v_conn.base_url OR v_p.create_company IS DISTINCT FROM v_conn.company) THEN
    UPDATE public.erpnext_postings
       SET status = 'blocked', last_error_code = 'connection_changed', next_retry_at = NULL,
           run_id = NULL, lease_expires_at = NULL, updated_at = now()
     WHERE id = _posting;
    RETURN 'blocked';
  END IF;

  -- The invoice's bill is now before the cut-over (header item 4e): the job
  -- has just looked for the document by its source id and not found it, so
  -- nothing of it is in these books, and it is skipped.
  IF v_p.kind = 'sales_invoice' AND NOT EXISTS (
       SELECT 1 FROM public.billing_line_items b
        WHERE b.id = v_p.source_id AND b.issue_date IS NOT NULL
          AND v_conn.cutover_date IS NOT NULL AND b.issue_date >= v_conn.cutover_date) THEN
    UPDATE public.erpnext_postings
       SET status = 'skipped', last_error_code = 'before_cutover', next_retry_at = NULL,
           run_id = NULL, lease_expires_at = NULL, updated_at = now()
     WHERE id = _posting;
    RETURN 'skipped';
  END IF;

  UPDATE public.erpnext_postings
     SET connection_version = v_conn.version, create_base_url = v_conn.base_url, create_company = v_conn.company,
         updated_at = now()
   WHERE id = _posting;
  RETURN 'ok';
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_begin_create(UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_begin_create(UUID, UUID, UUID, INTEGER) TO service_role;

-- ── fn_erpnext_record_remote ────────────────────────────────────────────
-- Header item 4f.
CREATE OR REPLACE FUNCTION public.fn_erpnext_record_remote(
  _worker UUID,
  _run UUID,
  _posting UUID,
  _remote_name TEXT,
  _base_url TEXT,
  _company TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org  UUID;
  v_conn public.erpnext_connections%ROWTYPE;
  v_p    public.erpnext_postings%ROWTYPE;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _posting IS NULL
     OR _remote_name IS NULL OR char_length(_remote_name) NOT BETWEEN 1 AND 140
     OR _base_url IS NULL OR _company IS NULL THEN
    RAISE EXCEPTION 'erpnext_record_remote_arguments: a worker, a run, a posting, a name of 1 to 140 characters and the books it is in'
      USING ERRCODE = '22023', DETAIL = 'erpnext_record_remote_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  SELECT p.org_id INTO v_org FROM public.erpnext_postings p WHERE p.id = _posting;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_posting_not_found: no posting %', _posting
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_posting_not_found';
  END IF;
  -- Header items 4f and 6: the connection FOR SHARE, before the posting.
  SELECT * INTO v_conn FROM public.erpnext_connections c WHERE c.org_id = v_org FOR SHARE;
  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting FOR UPDATE;

  IF v_p.run_id IS DISTINCT FROM _run OR v_p.status <> 'pending' THEN
    RAISE EXCEPTION 'erpnext_posting_not_claimed: posting % is not one this run holds', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_not_claimed';
  END IF;

  IF v_conn.org_id IS NULL OR v_conn.base_url IS DISTINCT FROM _base_url OR v_conn.company IS DISTINCT FROM _company THEN
    UPDATE public.erpnext_postings
       SET status = 'blocked', last_error_code = 'connection_changed', next_retry_at = NULL,
           run_id = NULL, lease_expires_at = NULL, updated_at = now()
     WHERE id = _posting;
    RETURN 'blocked';
  END IF;

  IF v_p.remote_name IS NOT NULL THEN
    IF v_p.remote_name = _remote_name THEN
      RETURN 'recorded';
    END IF;
    RAISE EXCEPTION 'erpnext_remote_conflict: posting % already names another document', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_remote_conflict';
  END IF;

  UPDATE public.erpnext_postings
     SET remote_doctype = CASE v_p.kind WHEN 'customer' THEN 'Customer' ELSE 'Sales Invoice' END,
         remote_name = _remote_name,
         updated_at = now()
   WHERE id = _posting;
  RETURN 'recorded';
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_record_remote(UUID, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_record_remote(UUID, UUID, UUID, TEXT, TEXT, TEXT) TO service_role;

-- ── fn_erpnext_settle ───────────────────────────────────────────────────
-- Header item 4g. The code lists here are src/lib/erpnext/sync-codes.ts's
-- TRANSIENT_CODES, BLOCKED_CODES, HELD_CODES and ORGANIZATION_CODES;
-- sync-codes.test.ts reads them out of this function and fails while they
-- differ.
CREATE OR REPLACE FUNCTION public.fn_erpnext_settle(
  _worker UUID,
  _run UUID,
  _posting UUID,
  _outcome TEXT,
  _code TEXT DEFAULT NULL,
  _posted_total NUMERIC DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_p       public.erpnext_postings%ROWTYPE;
  v_status  TEXT;
  v_started TIMESTAMPTZ;
  v_backoff BOOLEAN;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _posting IS NULL OR _outcome IS NULL
     OR (_posted_total IS NOT NULL AND _posted_total < 0)
     -- In parentheses: PL/pgSQL ends an IF's condition at the first THEN outside them.
     OR NOT (CASE _outcome
       WHEN 'posted' THEN _code IS NULL
       WHEN 'drafted' THEN _code IS NULL AND _posted_total IS NOT NULL
       WHEN 'retry' THEN _code = ANY (ARRAY['erpnext_unreachable', 'erpnext_timeout', 'erpnext_unavailable', 'mgm_error']::TEXT[])
       WHEN 'blocked' THEN _code = ANY (ARRAY[
         'erpnext_rejected', 'invoice_not_ready', 'currency_mismatch', 'source_missing', 'customer_missing',
         'duplicate_unresolved', 'total_mismatch', 'remote_cancelled', 'remote_missing', 'connection_changed'
       ]::TEXT[])
       WHEN 'held' THEN _code = ANY (ARRAY[
         'cost_center_unmapped', 'tax_account_unmapped', 'service_charge_item_unmapped', 'tier_rate_unknown',
         'invoice_not_issued', 'customer_blocked'
       ]::TEXT[])
       WHEN 'skipped' THEN _code = ANY (ARRAY['invoice_empty', 'before_cutover']::TEXT[])
       WHEN 'release' THEN _code IS NULL OR _code = ANY (ARRAY[
         'erpnext_unauthorized', 'erpnext_url_refused', 'erpnext_redirected', 'erpnext_forbidden',
         'erpnext_bad_response', 'erpnext_not_found'
       ]::TEXT[])
       ELSE false
     END IS TRUE) THEN
    RAISE EXCEPTION 'erpnext_settle_arguments: a worker, a run, a posting, and an outcome with a code it takes'
      USING ERRCODE = '22023', DETAIL = 'erpnext_settle_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_posting_not_found: no posting %', _posting
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_posting_not_found';
  END IF;
  IF v_p.status <> 'pending' THEN
    RAISE EXCEPTION 'erpnext_posting_settled: posting % is %', _posting, v_p.status
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_settled';
  END IF;
  IF v_p.run_id IS DISTINCT FROM _run THEN
    RAISE EXCEPTION 'erpnext_posting_not_claimed: posting % is not one this run holds', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_not_claimed';
  END IF;
  IF _outcome IN ('posted', 'drafted') AND v_p.remote_name IS NULL THEN
    RAISE EXCEPTION 'erpnext_posting_unrecorded: posting % has no document recorded', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_unrecorded';
  END IF;
  IF _outcome = 'drafted' AND v_p.kind <> 'sales_invoice' THEN
    RAISE EXCEPTION 'erpnext_settle_arguments: only an invoice is drafted'
      USING ERRCODE = '22023', DETAIL = 'erpnext_settle_arguments';
  END IF;

  -- Header item 4g: a retry, and a release with an organization-level
  -- code, keep the attempt and wait; a hold and a plain release refund it.
  v_backoff := _outcome = 'retry' OR (_outcome = 'release' AND _code IS NOT NULL);
  v_status := CASE
    WHEN v_backoff THEN CASE WHEN v_p.attempt_count < 8 THEN 'pending' ELSE 'failed' END
    WHEN _outcome = 'release' THEN 'pending'
    ELSE _outcome
  END;
  -- The wait is counted from when this run began, less a minute, so the
  -- run every 15 minutes after it finds the posting due however late in
  -- this run it was settled; a run ends within its lease (the time bound
  -- plus 60 seconds), long before that.
  SELECT r.started_at INTO v_started FROM public.mgm_worker_runs r WHERE r.id = _run;

  UPDATE public.erpnext_postings
     SET status = v_status,
         last_error_code = CASE
           WHEN _outcome IN ('posted', 'drafted') THEN NULL
           WHEN _outcome = 'release' THEN COALESCE(_code, v_p.last_error_code)
           ELSE _code
         END,
         next_retry_at = CASE
           WHEN v_backoff AND v_status = 'pending' THEN
             v_started - interval '1 minute'
               + LEAST(interval '15 minutes' * power(2, GREATEST(v_p.attempt_count, 1) - 1), interval '12 hours')
           WHEN _outcome = 'release' AND v_status = 'pending' THEN now()
           ELSE NULL
         END,
         attempt_count = CASE
           WHEN _outcome = 'held' OR (_outcome = 'release' AND _code IS NULL) THEN GREATEST(v_p.attempt_count - 1, 0)
           ELSE v_p.attempt_count
         END,
         posted_total = CASE WHEN _outcome IN ('posted', 'drafted') THEN _posted_total ELSE v_p.posted_total END,
         posted_at = CASE WHEN _outcome = 'posted' THEN now() ELSE v_p.posted_at END,
         run_id = NULL,
         lease_expires_at = NULL,
         updated_at = now()
   WHERE id = _posting;

  RETURN v_status;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_settle(UUID, UUID, UUID, TEXT, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_settle(UUID, UUID, UUID, TEXT, TEXT, NUMERIC) TO service_role;

-- ── fn_erpnext_release_unstarted ────────────────────────────────────────
-- Header item 4h.
CREATE OR REPLACE FUNCTION public.fn_erpnext_release_unstarted(_worker UUID, _run UUID, _postings UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _postings IS NULL OR cardinality(_postings) > 100 THEN
    RAISE EXCEPTION 'erpnext_release_unstarted_arguments: a worker, a run and at most 100 postings'
      USING ERRCODE = '22023', DETAIL = 'erpnext_release_unstarted_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  UPDATE public.erpnext_postings
     SET attempt_count = GREATEST(attempt_count - 1, 0), run_id = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE id = ANY (_postings) AND status = 'pending' AND run_id = _run;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_release_unstarted(UUID, UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_release_unstarted(UUID, UUID, UUID[]) TO service_role;

-- ── fn_erpnext_customer_missing ─────────────────────────────────────────
-- Header item 4k.
CREATE OR REPLACE FUNCTION public.fn_erpnext_customer_missing(
  _worker UUID,
  _run UUID,
  _posting UUID,
  _remote_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org      UUID;
  v_p        public.erpnext_postings%ROWTYPE;
  v_customer public.erpnext_postings%ROWTYPE;
  v_blocked  BOOLEAN := false;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _posting IS NULL
     OR _remote_name IS NULL OR char_length(_remote_name) NOT BETWEEN 1 AND 140 THEN
    RAISE EXCEPTION 'erpnext_customer_missing_arguments: a worker, a run, an invoice posting and its customer''s name of 1 to 140 characters'
      USING ERRCODE = '22023', DETAIL = 'erpnext_customer_missing_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  SELECT p.org_id INTO v_org FROM public.erpnext_postings p WHERE p.id = _posting;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_posting_not_found: no posting %', _posting
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_posting_not_found';
  END IF;
  -- Header item 6: the connection FOR SHARE, then the invoice, then its customer.
  PERFORM 1 FROM public.erpnext_connections c WHERE c.org_id = v_org FOR SHARE;
  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting FOR UPDATE;

  IF v_p.run_id IS DISTINCT FROM _run OR v_p.status <> 'pending' OR v_p.kind <> 'sales_invoice'
     OR v_p.customer_posting_id IS NULL THEN
    RAISE EXCEPTION 'erpnext_posting_not_claimed: posting % is not an invoice this run holds', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_not_claimed';
  END IF;

  SELECT * INTO v_customer FROM public.erpnext_postings c WHERE c.id = v_p.customer_posting_id FOR UPDATE;
  IF v_customer.status = 'posted' AND v_customer.remote_name = _remote_name THEN
    UPDATE public.erpnext_postings
       SET status = 'blocked', last_error_code = 'remote_missing', next_retry_at = NULL, updated_at = now()
     WHERE id = v_customer.id;
    v_blocked := true;
  END IF;

  -- The invoice waits for its customer. With the customer blocked here it
  -- is due at once and the next claim holds it 'customer_blocked'; with the
  -- customer otherwise not posted it is not due until the customer is
  -- (fn_erpnext_posting_due).
  UPDATE public.erpnext_postings
     SET last_error_code = 'customer_missing', next_retry_at = now(),
         attempt_count = GREATEST(attempt_count - 1, 0),
         run_id = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE id = _posting;

  RETURN CASE WHEN v_blocked THEN 'blocked' ELSE 'unchanged' END;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_customer_missing(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_customer_missing(UUID, UUID, UUID, TEXT) TO service_role;

-- ── fn_erpnext_sync_mark ────────────────────────────────────────────────
-- Header item 4i. The list is erpnext_sync_state_last_code_known's.
CREATE OR REPLACE FUNCTION public.fn_erpnext_sync_mark(_worker UUID, _run UUID, _org UUID, _code TEXT, _scan_after_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _org IS NULL OR (_code IS NOT NULL AND _code <> ALL (ARRAY[
    'mapping_required', 'mapping_invalid', 'source_id_invalid', 'connection_changed', 'stale', 'incomplete', 'organization_failed',
    'erpnext_url_refused', 'erpnext_unreachable', 'erpnext_timeout', 'erpnext_redirected', 'erpnext_unauthorized',
    'erpnext_forbidden', 'erpnext_not_found', 'erpnext_duplicate', 'erpnext_rejected', 'erpnext_unavailable',
    'erpnext_bad_response'
  ]::TEXT[])) THEN
    RAISE EXCEPTION 'erpnext_sync_mark_arguments: a worker, a run, an organization and a code of the list, or none'
      USING ERRCODE = '22023', DETAIL = 'erpnext_sync_mark_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  INSERT INTO public.erpnext_sync_state AS s (org_id, last_attempt_at, last_ok_at, last_code, scan_after_id)
  VALUES (_org, now(), CASE WHEN _code IS NULL THEN now() END, _code, _scan_after_id)
  ON CONFLICT (org_id) DO UPDATE
     SET last_code = EXCLUDED.last_code,
         last_ok_at = CASE WHEN _code IS NULL THEN now() ELSE s.last_ok_at END,
         scan_after_id = EXCLUDED.scan_after_id;
END;
$$;

-- Header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_sync_mark(UUID, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_sync_mark(UUID, UUID, UUID, TEXT, UUID) TO service_role;

-- ── 5. The cron entry ───────────────────────────────────────────────────
-- Header item 9.
CREATE OR REPLACE FUNCTION public.fn_erpnext_sync_tick()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_url    TEXT;
  v_secret TEXT;
BEGIN
  SELECT s.decrypted_secret INTO v_url FROM vault.decrypted_secrets s WHERE s.name = 'mgm_erpnext_sync_url' LIMIT 1;
  SELECT s.decrypted_secret INTO v_secret FROM vault.decrypted_secrets s WHERE s.name = 'mgm_scheduler_secret' LIMIT 1;
  IF v_url IS NULL OR btrim(v_url) = '' OR v_secret IS NULL OR btrim(v_secret) = '' THEN
    RAISE EXCEPTION 'erpnext_sync_not_configured: set mgm_erpnext_sync_url and mgm_scheduler_secret in Vault'
      USING ERRCODE = '55000', DETAIL = 'erpnext_sync_not_configured';
  END IF;
  RETURN net.http_post(
    url := btrim(v_url),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-mgm-scheduler-secret', btrim(v_secret)),
    body := '{}'::jsonb,
    timeout_milliseconds := 110000
  );
END;
$$;

-- No GRANT, on purpose (header item 5): pg_cron runs it as its owner.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_sync_tick() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('mgm-erpnext-sync', '*/15 * * * *', 'SELECT public.fn_erpnext_sync_tick()');
