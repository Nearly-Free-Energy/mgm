-- The ERPNext plugin's pages: a person's retry of a posting that needs
-- attention (RFC #494 § 6.3, § 14; the decisions of 14 December 2026 on
-- #494, item 5; ADR-012 D15, resolved here, D19, D24, D30 and D31).
--
--  1. What this adds:
--       - two columns on erpnext_postings, retried_at and retried_by, the
--         last person's retry (item 3); two CHECKs, one of them on
--         20261215100000's create_base_url and create_company (item 2);
--         and an index for the postings page, which lists an
--         organization's postings by status, newest change first;
--       - fn_erpnext_retry_posting, a person's retry (item 3);
--       - fn_erpnext_create_refused, the job's block of a create the books
--         refused (item 6);
--       - fn_erpnext_waiting_count, the waiting postings the job could take
--         (item 7).
--     Nothing else: no policy, grant or other function changes, and no
--     job function is re-issued.
--
--  2. create_base_url and create_company are 20261215100000's (its header
--     item 2): fn_erpnext_begin_create writes them with connection_version
--     just before each insert in the books, and the claim's repair guard
--     reads them (ADR-012 D4). This migration adds only a CHECK that they
--     are set together, and two writers that clear them with
--     connection_version: the retry of a remote_missing posting (item 3e)
--     and fn_erpnext_create_refused (item 6) (20261215100000 header item 2:
--     "a later migration that clears connection_version clears the other
--     two with it"). No job function is re-issued here (ADR-012 D24).
--
--  3. fn_erpnext_retry_posting(_org_id, _posting_id): a person moves one
--     posting that needs attention back to the job, which tries it again by
--     its own rules at its next run. Nothing in MGM edits or deletes a
--     posting; this is the only person's write of one.
--     a. Checks, in order, each raised with its code as DETAIL:
--          fn_erpnext_require_staff (erpnext_unauthenticated 42501,
--            erpnext_forbidden 42501, erpnext_disabled 55000);
--          erpnext_retry_arguments    22023  no posting named;
--          erpnext_not_connected      55000  no connection is saved;
--          erpnext_retry_not_found    P0002  no such posting of this
--                                            organization;
--          erpnext_retry_customer_first 55000  an invoice held
--                                            'customer_blocked': its
--                                            customer needs the retry, and
--                                            the invoice goes on by itself
--                                            once its customer is posted
--                                            (ADR-012 D32);
--          erpnext_retry_before_cutover 55000  an invoice skipped
--                                            'before_cutover': a retry
--                                            would only skip it again;
--                                            moving the cut-over to or
--                                            before its bill's issue date
--                                            takes it again (D33);
--          erpnext_retry_not_offered  55000  the posting does not need
--                                            attention: it is held for
--                                            the mapping or its bill,
--                                            drafted, posted or skipped
--                                            'invoice_empty';
--          erpnext_retry_mode_off     55000  its kind is off in the
--                                            selection, so the job would
--                                            not take it;
--          erpnext_retry_other_books  55000  a create of unknown result
--                                            went to books other than the
--                                            ones the connection names now
--                                            (item 3d).
--        A pending posting is answered 'unchanged' after the lock, before
--        the status checks: a second send of the same retry, or one while
--        the job holds the posting, writes nothing.
--     b. Which postings: every failed one (eight attempts used, or a code
--        the books or MGM's own step, mgm_error, answered that many times),
--        and every blocked one. Each
--        code's reason is in ADR-012 D19. remote_cancelled included: the job
--        reads a posting with a recorded name by that name, so a document
--        still cancelled is only blocked remote_cancelled again, and one
--        deleted in the books since is blocked remote_missing, which a
--        retry then records again (item 3e). Nothing else ever reads it
--        again, so without the retry it would need attention for good.
--     c. What it writes: status pending, attempt_count 0, next_retry_at,
--        last_error_code, run_id and lease_expires_at cleared, retried_at
--        now() and retried_by the caller. The attempts restart, so a failed
--        posting gets the job's eight attempts again.
--     d. A create of unknown result (remote_name NULL, connection_version
--        set): the claim's repair guard (20261215100000 header item 4d,
--        ADR-012 D4) blocks it 'connection_changed' only when
--        create_base_url or create_company is not the connection's now, and
--        otherwise moves its connection_version to the connection's and
--        claims it, so the job looks the document up by its source id in
--        those books before it creates anything. The retry leaves
--        connection_version as it is, since the claim moves it, and only
--        refuses early what the claim would block again: when create_* is
--        not the connection's address and company now (or the create
--        predates create_*, none in production), erpnext_retry_other_books,
--        and the postings page says to point the connection back to those
--        books. A, then B, then A again is allowed.
--     e. remote_missing: the books no longer hold the document by its
--        recorded name. The retry forgets the name (remote_doctype,
--        remote_name, posted_total, posted_at) and the create's books
--        (connection_version and create_*, since no create is outstanding),
--        so the job records the document again: it looks it up by source
--        id first and adopts a document that carries it, and creates one
--        only when none does. The page's confirmation says so (a customer
--        merged into another in the books loses MGM's id and is created
--        again; a deleted draft is drafted again).
--     f. It answers (outcome, status, waits_for): 'retried' or 'unchanged';
--        the status afterwards, always pending; and what the job will wait
--        for before it takes the posting, read in the same transaction, the
--        first that applies of: 'plugins' (billing or community management
--        is off, so fn_erpnext_sync_due takes no run for the organization;
--        ERPNext depends on both, so normally unreachable), 'connection_test'
--        (the connection as it stands has not passed its test), 'mapping'
--        (no mapping is saved, D3), 'customer' (an invoice whose customer is
--        not recorded, fn_erpnext_posting_due), 'cutover' (an invoice whose
--        bill has no issue date, or is before the cut-over, or there is
--        none: the job skips it 'before_cutover', D33), 'backoff' (a pending posting answered 'unchanged' whose
--        next_retry_at, at most 12 hours away, has not come), else NULL.
--     g. Grants: it decides its caller by auth.uid(), so it is granted to
--        authenticated alone (CLAUDE.md, "Migration conventions — SECURITY
--        DEFINER grants"), and to nothing else: not service_role, not
--        mgm_agent.
--
--  4. Lock order (20261215100000 header item 6): the connection FOR SHARE,
--     then the one posting FOR UPDATE. Against the job:
--       - the claim takes postings FOR NO KEY UPDATE SKIP LOCKED, so it
--         skips a posting the retry holds, and a claimed posting is pending,
--         which the retry answers 'unchanged';
--       - settle, release and customer_missing need a claim this run holds;
--         the retry clears run_id, so a run that outlived its claim is
--         refused (erpnext_posting_not_claimed) rather than settling a
--         retried posting;
--       - customer_missing locks the connection FOR SHARE, the invoice and
--         then its customer, and the retry one posting after the
--         connection, so the two never wait on each other in a circle;
--       - fn_erpnext_save_connection and fn_erpnext_save_selection take the
--         connection FOR UPDATE, so a retry waits for a save and reads the
--         version and selection it committed.
--
--  5. The DETAIL codes above are in ERPNEXT_REFUSALS
--     (src/lib/erpnext/refusals.ts); refusals.test.ts reads them here.
--
--  6. fn_erpnext_create_refused(_worker, _run, _posting): the job's block
--     of a posting whose insert the books refused with a 4xx answer that is
--     not a duplicate (erpnext_rejected, from insertDraft alone,
--     src/lib/erpnext/sync-posting.ts). Such an answer means the books
--     created nothing, so in the same transaction as the block it clears
--     connection_version, create_base_url and create_company, which
--     fn_erpnext_begin_create wrote just before the insert: the posting is
--     no longer a create of unknown result. Without that, once the
--     connection moved to other books (which the in-use check allows, since
--     no name is recorded) the claim's repair guard and the retry's other-
--     books check (item 3d) would hold it blocked for good, about books
--     that hold nothing of it. Every other block keeps them, since a
--     refusal by any other call says nothing about an earlier insert. It is
--     a worker function like the job's others: fn_worker_lease_live first,
--     then the posting FOR UPDATE, which must be pending, held by this run
--     and unnamed (erpnext_posting_not_claimed otherwise); arguments
--     missing raise erpnext_create_refused_arguments (22023). It answers
--     'blocked'. Granted to service_role alone (20261215100000 header
--     item 5).
--
--  7. fn_erpnext_waiting_count(_org_id, _before, _kinds): how many of the
--     organization's pending or held postings of those kinds last changed
--     before _before and wait for the job rather than for a person, by
--     fn_erpnext_posting_due's rules (20261215100000 header item 4j): an
--     invoice nothing of which was sent (no remote_name and no
--     connection_version) counts only while its bill is issued on or after
--     the cut-over, since one before it is skipped 'before_cutover' by the
--     next claim and not drafted, so moving the cut-over later does not
--     leave the bills it excluded counted as waiting; an invoice already
--     sent counts whatever its bill's date, since the job still claims it,
--     reads it back or looks it up by source id, and only
--     fn_erpnext_begin_create skips it (ADR-012 D33); and an invoice held
--     'customer_blocked' is left out, since it waits for a person's retry
--     of its customer and the postings page and the watcher count it with
--     what needs attention (ADR-012 D31, D32). A skipped posting is never
--     counted, not even one skipped 'before_cutover' whose bill is on or
--     after the cut-over again, which fn_erpnext_posting_due makes due: the
--     one difference between the two, decided so (D31). The
--     erpnext.attention watcher's "waited more than a day" reads it. It is
--     SECURITY INVOKER, so the caller's own read policies decide what it
--     sees (staff of the organization), and is granted to authenticated
--     alone: the service role and mgm_agent have no use for it.
--
--  8. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_create_refused(UUID, UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_retry_posting(UUID, UUID);
--       DROP INDEX IF EXISTS public.erpnext_postings_page_idx;
--       ALTER TABLE public.erpnext_postings
--         DROP CONSTRAINT IF EXISTS erpnext_postings_create_together,
--         DROP CONSTRAINT IF EXISTS erpnext_postings_retried_together,
--         DROP COLUMN IF EXISTS retried_at, DROP COLUMN IF EXISTS retried_by;
--     A posting a retry moved back stays pending, as the job left it then.
--     The job's sync-posting.ts calls fn_erpnext_create_refused, so roll
--     the application back first.
--
-- Running release: the release before this one never calls the new
-- functions, so apply this migration with the release that ships the
-- pages.
--
-- Idempotent: IF NOT EXISTS, DROP ... IF EXISTS and CREATE OR REPLACE.

-- ── 1. erpnext_postings ─────────────────────────────────────────────────
ALTER TABLE public.erpnext_postings
  ADD COLUMN IF NOT EXISTS retried_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS retried_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL;

-- Header item 2: the books of a create, set and cleared together.
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_create_together;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_create_together CHECK ((create_base_url IS NULL) = (create_company IS NULL));
-- A person who is later deleted leaves the time.
ALTER TABLE public.erpnext_postings DROP CONSTRAINT IF EXISTS erpnext_postings_retried_together;
ALTER TABLE public.erpnext_postings
  ADD CONSTRAINT erpnext_postings_retried_together CHECK (retried_by IS NULL OR retried_at IS NOT NULL);

-- The postings page: one organization, by status, newest change first.
CREATE INDEX IF NOT EXISTS erpnext_postings_page_idx
  ON public.erpnext_postings (org_id, status, updated_at DESC, id DESC);

-- ── 2. fn_erpnext_retry_posting ─────────────────────────────────────────
-- Header item 3.
CREATE OR REPLACE FUNCTION public.fn_erpnext_retry_posting(_org_id UUID, _posting_id UUID)
RETURNS TABLE (outcome TEXT, status TEXT, waits_for TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_conn    public.erpnext_connections%ROWTYPE;
  v_p       public.erpnext_postings%ROWTYPE;
  v_outcome TEXT := 'retried';
  v_waits   TEXT;
BEGIN
  PERFORM public.fn_erpnext_require_staff(_org_id);

  IF _posting_id IS NULL THEN
    RAISE EXCEPTION 'erpnext_retry_arguments: name the posting to retry'
      USING ERRCODE = '22023', DETAIL = 'erpnext_retry_arguments';
  END IF;

  -- Header item 4: the connection, then the posting.
  SELECT * INTO v_conn FROM public.erpnext_connections c WHERE c.org_id = _org_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_not_connected: save the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_connected';
  END IF;

  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting_id AND p.org_id = _org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_retry_not_found: no such posting of this organization'
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_retry_not_found';
  END IF;

  IF v_p.status = 'pending' THEN
    v_outcome := 'unchanged';
  ELSE
    IF v_p.status = 'held' AND v_p.last_error_code = 'customer_blocked' THEN
      RAISE EXCEPTION 'erpnext_retry_customer_first: retry the invoice''s customer; the invoice goes on once it is recorded'
        USING ERRCODE = '55000', DETAIL = 'erpnext_retry_customer_first';
    END IF;
    IF v_p.status = 'skipped' AND v_p.last_error_code = 'before_cutover' THEN
      RAISE EXCEPTION 'erpnext_retry_before_cutover: the bill is before the cut-over; move the cut-over to record it'
        USING ERRCODE = '55000', DETAIL = 'erpnext_retry_before_cutover';
    END IF;
    IF v_p.status NOT IN ('blocked', 'failed') THEN
      RAISE EXCEPTION 'erpnext_retry_not_offered: only a blocked or failed posting is retried'
        USING ERRCODE = '55000', DETAIL = 'erpnext_retry_not_offered';
    END IF;
    IF (v_p.kind = 'customer' AND v_conn.customers_mode <> 'on')
       OR (v_p.kind = 'sales_invoice' AND v_conn.invoices_mode = 'off') THEN
      RAISE EXCEPTION 'erpnext_retry_mode_off: MGM does not record this kind of document now'
        USING ERRCODE = '55000', DETAIL = 'erpnext_retry_mode_off';
    END IF;

    IF v_p.status = 'blocked' AND v_p.last_error_code = 'remote_missing' THEN
      -- Header item 3e.
      v_p.remote_doctype := NULL;
      v_p.remote_name := NULL;
      v_p.posted_total := NULL;
      v_p.posted_at := NULL;
      v_p.connection_version := NULL;
      v_p.create_base_url := NULL;
      v_p.create_company := NULL;
    ELSIF v_p.remote_name IS NULL AND v_p.connection_version IS NOT NULL
          AND (v_p.create_base_url IS DISTINCT FROM v_conn.base_url OR v_p.create_company IS DISTINCT FROM v_conn.company) THEN
      -- Header item 3d: the claim's repair guard would block it again. In
      -- the same books it is left to the claim, which moves its
      -- connection_version (20261215100000 header item 4d).
      RAISE EXCEPTION 'erpnext_retry_other_books: a create of unknown result went to other books'
        USING ERRCODE = '55000', DETAIL = 'erpnext_retry_other_books';
    END IF;

    UPDATE public.erpnext_postings
       SET status = 'pending',
           attempt_count = 0,
           next_retry_at = NULL,
           last_error_code = NULL,
           run_id = NULL,
           lease_expires_at = NULL,
           remote_doctype = v_p.remote_doctype,
           remote_name = v_p.remote_name,
           posted_total = v_p.posted_total,
           posted_at = v_p.posted_at,
           connection_version = v_p.connection_version,
           create_base_url = v_p.create_base_url,
           create_company = v_p.create_company,
           retried_at = now(),
           retried_by = auth.uid(),
           updated_at = now()
     WHERE id = v_p.id;
  END IF;

  -- Header item 3f.
  v_waits := CASE
    WHEN NOT public.mgm_plugin_enabled_for_org(_org_id, 'billing')
      OR NOT public.mgm_plugin_enabled_for_org(_org_id, 'community-management') THEN 'plugins'
    WHEN v_conn.verified_version IS DISTINCT FROM v_conn.version THEN 'connection_test'
    WHEN NOT EXISTS (SELECT 1 FROM public.erpnext_mappings m WHERE m.org_id = _org_id) THEN 'mapping'
    WHEN v_p.kind = 'sales_invoice' AND NOT EXISTS (
           SELECT 1 FROM public.erpnext_postings c
            WHERE c.id = v_p.customer_posting_id AND c.status = 'posted' AND c.remote_name IS NOT NULL) THEN 'customer'
    WHEN v_p.kind = 'sales_invoice' AND NOT EXISTS (
           SELECT 1 FROM public.billing_line_items b
            WHERE b.id = v_p.source_id AND b.issue_date IS NOT NULL
              AND v_conn.cutover_date IS NOT NULL AND b.issue_date >= v_conn.cutover_date) THEN 'cutover'
    -- Only a posting left pending: a retry clears next_retry_at.
    WHEN v_p.next_retry_at IS NOT NULL AND v_p.next_retry_at > now() THEN 'backoff'
    ELSE NULL
  END;

  RETURN QUERY SELECT v_outcome, 'pending'::TEXT, v_waits;
END;
$$;

-- Header item 3g: decides its caller by auth.uid(), which the service role
-- does not carry, so it is granted to authenticated alone.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_retry_posting(UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_retry_posting(UUID, UUID) TO authenticated;

-- ── 3. fn_erpnext_create_refused ────────────────────────────────────────
-- Header item 6.
CREATE OR REPLACE FUNCTION public.fn_erpnext_create_refused(_worker UUID, _run UUID, _posting UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_p public.erpnext_postings%ROWTYPE;
BEGIN
  IF _worker IS NULL OR _run IS NULL OR _posting IS NULL THEN
    RAISE EXCEPTION 'erpnext_create_refused_arguments: a worker, a run and a posting'
      USING ERRCODE = '22023', DETAIL = 'erpnext_create_refused_arguments';
  END IF;

  PERFORM public.fn_worker_lease_live(_worker, 'erpnext-sync', _run);

  SELECT * INTO v_p FROM public.erpnext_postings p WHERE p.id = _posting FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_posting_not_found: no posting %', _posting
      USING ERRCODE = 'P0002', DETAIL = 'erpnext_posting_not_found';
  END IF;
  IF v_p.run_id IS DISTINCT FROM _run OR v_p.status <> 'pending' OR v_p.remote_name IS NOT NULL THEN
    RAISE EXCEPTION 'erpnext_posting_not_claimed: posting % is not an unnamed posting this run holds', _posting
      USING ERRCODE = '55000', DETAIL = 'erpnext_posting_not_claimed';
  END IF;

  UPDATE public.erpnext_postings
     SET status = 'blocked',
         last_error_code = 'erpnext_rejected',
         next_retry_at = NULL,
         connection_version = NULL,
         create_base_url = NULL,
         create_company = NULL,
         run_id = NULL,
         lease_expires_at = NULL,
         updated_at = now()
   WHERE id = _posting;
  RETURN 'blocked';
END;
$$;

-- As 20261215100000 header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_create_refused(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_create_refused(UUID, UUID, UUID) TO service_role;

-- ── 4. fn_erpnext_waiting_count ─────────────────────────────────────────
-- Header item 7. The invoice conditions follow fn_erpnext_posting_due
-- (20261215100000 header item 4j: an invoice before the cut-over is skipped
-- when nothing of it was sent, remote_name and connection_version both
-- NULL, its never_sent; one whose customer needs a person is held
-- 'customer_blocked'); if that function's rules change, change this with
-- them.
CREATE OR REPLACE FUNCTION public.fn_erpnext_waiting_count(_org_id UUID, _before TIMESTAMPTZ, _kinds TEXT[])
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::INTEGER
    FROM public.erpnext_postings p
    LEFT JOIN public.erpnext_connections c ON c.org_id = p.org_id
   WHERE p.org_id = _org_id
     AND p.status IN ('pending', 'held')
     AND p.kind = ANY (_kinds)
     AND p.updated_at < _before
     AND (p.kind <> 'sales_invoice' OR (
           NOT (p.status = 'held' AND p.last_error_code = 'customer_blocked')
           AND (p.remote_name IS NOT NULL
             OR p.connection_version IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM public.billing_line_items b
                WHERE b.id = p.source_id AND b.issue_date IS NOT NULL
                  AND c.cutover_date IS NOT NULL AND b.issue_date >= c.cutover_date))));
$$;

-- Header item 7: read by the person's own client alone.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]) TO authenticated;
