-- The ERPNext plugin's pages: a person's retry of a posting that needs
-- attention (RFC #494 § 6.3, § 14; the decisions of 14 December 2026 on
-- #494, item 5; ADR-012 D15, resolved here, D19, D24, D30 and D31).
--
--  1. What this adds:
--       - four columns on erpnext_postings: create_base_url and
--         create_company, the books a create of unknown result was sent to
--         (item 2), and retried_at and retried_by, the last person's retry
--         (item 3); two CHECKs; and an index for the postings page, which
--         lists an organization's postings by status, newest change first;
--       - fn_erpnext_begin_create, re-issued to record those books
--         (item 2);
--       - fn_erpnext_retry_posting, a person's retry (item 3);
--       - fn_erpnext_create_refused, the job's block of a create the books
--         refused (item 6);
--       - fn_erpnext_waiting_count, the waiting postings the job could take
--         (item 7).
--     Nothing else: no policy, grant or other function changes.
--
--  2. create_base_url and create_company. fn_erpnext_begin_create writes
--     them with connection_version, from the connection row it holds FOR
--     SHARE, just before each insert in the books, and nothing else writes
--     them but the retry (items 3d, 3e) and fn_erpnext_create_refused, which
--     clears them (item 6). They say which books a create of
--     unknown result may have reached, which the connection version alone
--     does not: a key rotation moves the version and keeps the books. The
--     body is 20261215100000's, with only those two columns added to its
--     last UPDATE; if the job's own pull request changes that body before
--     both merge, re-issue it here with the change (ADR-012 D24).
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
--          erpnext_retry_not_offered  55000  the posting does not need
--                                            attention: it is held,
--                                            drafted, posted or skipped;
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
--        the books answered that many times), and every blocked one. Each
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
--        set): the claim's repair guard blocks it while its version is not
--        the connection's (20261215100000 header item 4d). The retry lets
--        the job read it back only in the books it was sent to: when
--        create_base_url and create_company are the connection's address
--        and company now, it moves connection_version to the connection's
--        version, so the job looks the document up by its source id in
--        those books before it creates anything (ADR-012 decision 11);
--        otherwise, or when the create predates create_* (none in
--        production), it refuses erpnext_retry_other_books, and the
--        postings page says to point the connection back to those books.
--        A, then B, then A again is allowed.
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
--        none), 'backoff' (a pending posting answered 'unchanged' whose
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
--     before _before and could still be taken by the job: an invoice counts
--     only while its bill is issued on or after the cut-over, as
--     fn_erpnext_posting_due requires, so moving the cut-over later does not
--     leave the bills it excluded counted as waiting for good. The
--     erpnext.attention watcher's "waited more than a day" reads it. It is
--     SECURITY INVOKER, so the caller's own read policies decide what it
--     sees (staff of the organization), and is granted to authenticated
--     alone: the service role and mgm_agent have no use for it.
--
--  8. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_create_refused(UUID, UUID, UUID);
--       DROP FUNCTION IF EXISTS public.fn_erpnext_retry_posting(UUID, UUID);
--       re-issue fn_erpnext_begin_create as 20261215100000 wrote it;
--       DROP INDEX IF EXISTS public.erpnext_postings_page_idx;
--       ALTER TABLE public.erpnext_postings
--         DROP CONSTRAINT IF EXISTS erpnext_postings_create_together,
--         DROP CONSTRAINT IF EXISTS erpnext_postings_retried_together,
--         DROP COLUMN IF EXISTS create_base_url, DROP COLUMN IF EXISTS create_company,
--         DROP COLUMN IF EXISTS retried_at, DROP COLUMN IF EXISTS retried_by;
--     A posting a retry moved back stays pending, as the job left it then.
--
-- Running release: the release before this one never writes the new
-- columns, so apply this migration with the release that ships the pages.
-- Postings created by the job before it have create_* NULL; none exist in
-- production.
--
-- Idempotent: IF NOT EXISTS, DROP ... IF EXISTS and CREATE OR REPLACE.

-- ── 1. erpnext_postings ─────────────────────────────────────────────────
ALTER TABLE public.erpnext_postings
  ADD COLUMN IF NOT EXISTS create_base_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS create_company TEXT NULL,
  ADD COLUMN IF NOT EXISTS retried_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS retried_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL;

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

-- ── 2. fn_erpnext_begin_create ──────────────────────────────────────────
-- 20261215100000 header item 4e, and header item 2 above.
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
  -- before the posting (20261215100000 header item 6).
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
     OR (v_p.kind = 'customer' AND v_conn.customers_mode <> 'on')
     OR (v_p.kind = 'sales_invoice' AND v_conn.invoices_mode = 'off')
     OR v_conn.verified_version IS DISTINCT FROM v_conn.version
     OR v_conn.version <> _connection_version
     OR (v_p.kind = 'sales_invoice' AND NOT EXISTS (
           SELECT 1 FROM public.billing_line_items b
            WHERE b.id = v_p.source_id AND b.issue_date IS NOT NULL
              AND v_conn.cutover_date IS NOT NULL AND b.issue_date >= v_conn.cutover_date)) THEN
    RETURN 'stale';
  END IF;

  IF v_p.connection_version IS NOT NULL AND v_p.connection_version <> v_conn.version THEN
    UPDATE public.erpnext_postings
       SET status = 'blocked', last_error_code = 'connection_changed', next_retry_at = NULL,
           run_id = NULL, lease_expires_at = NULL, updated_at = now()
     WHERE id = _posting;
    RETURN 'blocked';
  END IF;

  UPDATE public.erpnext_postings
     SET connection_version = v_conn.version,
         create_base_url = v_conn.base_url,
         create_company = v_conn.company,
         updated_at = now()
   WHERE id = _posting;
  RETURN 'ok';
END;
$$;

-- As 20261215100000 header item 5.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_begin_create(UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_begin_create(UUID, UUID, UUID, INTEGER) TO service_role;

-- ── 3. fn_erpnext_retry_posting ─────────────────────────────────────────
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
    ELSIF v_p.remote_name IS NULL AND v_p.connection_version IS NOT NULL THEN
      -- Header item 3d.
      IF v_p.create_base_url IS DISTINCT FROM v_conn.base_url OR v_p.create_company IS DISTINCT FROM v_conn.company THEN
        RAISE EXCEPTION 'erpnext_retry_other_books: a create of unknown result went to other books'
          USING ERRCODE = '55000', DETAIL = 'erpnext_retry_other_books';
      END IF;
      v_p.connection_version := v_conn.version;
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

-- ── 4. fn_erpnext_create_refused ────────────────────────────────────────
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

-- ── 5. fn_erpnext_waiting_count ─────────────────────────────────────────
-- Header item 7. The invoice condition is fn_erpnext_posting_due's; if that
-- changes, change this with it.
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
     AND (p.kind <> 'sales_invoice' OR EXISTS (
           SELECT 1 FROM public.billing_line_items b
            WHERE b.id = p.source_id AND b.issue_date IS NOT NULL
              AND c.cutover_date IS NOT NULL AND b.issue_date >= c.cutover_date));
$$;

-- Header item 7: read by the person's own client alone.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_erpnext_waiting_count(UUID, TIMESTAMPTZ, TEXT[]) TO authenticated;
