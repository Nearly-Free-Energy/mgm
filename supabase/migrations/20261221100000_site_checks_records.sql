-- The site checks plugin's records (RFC #525, ADR-013; docs/site-checks.md
-- slice 1).
--
-- An engineer at a site works through a checklist and records, for each
-- line, a status, a reading if the line has one, and a comment. This
-- migration adds the plugin's name, off without a row, the checklists and
-- their versions and lines, the runs and their results, the history of every
-- change to a result, and the functions that write them. Photos (slice 2)
-- come with 20261221110000; sign-off, the report and the certificate are
-- later slices and are not here.
--
--  1. The plugin name. 'site-checks' joins the three name lists and the list
--     of plugins that are off while an organization has no row for them.
--
--  2. Checklists. check_lists (a named list of an organization),
--     check_list_versions (one imported version of it) and check_lines (the
--     lines of a version, in order). A version is frozen the first time a run
--     uses it (frozen_at), and nothing here edits a version or its lines
--     after import, so a past result always reads against the line it was
--     recorded for (ADR-013 decision 2). A new version is a new import.
--
--  3. Runs. check_runs (one use of a checklist version at one microgrid),
--     check_results (one row per line of the run's version, created open when
--     the run starts) and check_result_changes (one row for every change to
--     a result: who, when, the old and the new values), so a retest keeps the
--     first finding (decision 3).
--
--  4. Row-level security. One FOR SELECT policy on each table, for staff of
--     the organization (user_can_access_org). No API role writes any of them:
--     INSERT, UPDATE, DELETE and TRUNCATE are revoked from authenticated and
--     service_role, as on the operations and ERPNext tables, so "written
--     only by these functions" is a privilege, not a line in each function.
--     No table here is granted to mgm_agent or has a tenant policy, and none
--     joins the supabase_realtime publication.
--
--  5. Functions, each a person's: each decides its caller by auth.uid(), so,
--     like the operations and ERPNext functions, each is granted to
--     authenticated alone. Each checks, in this order, a signed-in caller
--     (site_checks_unauthenticated), access to the organization
--     (site_checks_forbidden), the plugin (site_checks_disabled) and then its
--     arguments. Refusals raise with the code as DETAIL.
--       fn_site_checks_import       imports one checklist version from JSON
--       fn_site_checks_start_run    starts a run, freezing the version
--       fn_site_checks_record       records one line's result
--       fn_site_checks_submit_run   submits a run with no line open
--
--  6. Counts. fn_site_checks_run_counts (SECURITY INVOKER, a read) counts a
--     microgrid's runs' results by status in the database, so the runs list
--     never reads the results row by row past the database API's row limit.
--
--  Access is the organization's: user_can_access_org. MGM ships no staff
--  role narrower than an organization (the microgrid scope type exists in
--  the enum but no role uses it, CLAUDE.md "Role constants"), and
--  user_can_access_microgrid is that same check through the microgrid's
--  community, so a microgrid-level check would grant exactly the same.
--
-- Rules a later migration must keep, or revisit here:
--   * The engineer sets the status; MGM only suggests it (decision 4). No
--     function here derives a status from a reading.
--   * A result is written only while its run is in progress. Submitting is
--     the end of slice 1's life; returning a run and signing it come with
--     slice 3, which decides who may return one.
--   * A version used by a run is never edited or deleted while the run
--     exists (check_runs.version_id has no ON DELETE action, so deleting a
--     used version fails); deleting a microgrid deletes its runs, and
--     deleting an organization deletes everything here, by cascade.

-- ── 1. The plugin name, off without a row ───────────────────────────────
--
-- The CHECKs and fn_mgm_set_plugin_enabled of 20261214100000 (their latest
-- definition) with 'site-checks' added; fn_mgm_set_plugin_enabled keeps its
-- body, its access check (user_can_access_org, so a tenant cannot switch it)
-- and its grants. src/lib/plugins/__tests__/default-off-plugins.test.ts
-- reads the newest migration's lists and fails while they and the catalog
-- differ.

ALTER TABLE public.mgm_plugins
  DROP CONSTRAINT IF EXISTS mgm_plugins_name_known;
ALTER TABLE public.mgm_plugins
  ADD CONSTRAINT mgm_plugins_name_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring',
      'erpnext',
      'site-checks'
    )
  );

ALTER TABLE public.mgm_plugin_audit_log
  DROP CONSTRAINT IF EXISTS mgm_plugin_audit_log_plugin_known;
ALTER TABLE public.mgm_plugin_audit_log
  ADD CONSTRAINT mgm_plugin_audit_log_plugin_known CHECK (
    plugin_name IN (
      'organization-directory',
      'community-management',
      'metering',
      'billing',
      'payments',
      'pesapal',
      'tenant-app',
      'operations',
      'assistant',
      'notifying',
      'monitoring',
      'erpnext',
      'site-checks'
    )
  );

CREATE OR REPLACE FUNCTION public.fn_mgm_set_plugin_enabled(
  _org_id UUID,
  _plugin_name TEXT,
  _plugin_version TEXT,
  _enabled BOOLEAN
)
RETURNS mgm_plugins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_previous BOOLEAN;
  v_row mgm_plugins%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'Not authorized to change plugins for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF _plugin_name NOT IN ('organization-directory', 'community-management', 'metering', 'billing', 'payments', 'pesapal', 'tenant-app', 'operations', 'assistant', 'notifying', 'monitoring', 'erpnext', 'site-checks') THEN
    RAISE EXCEPTION 'Unknown plugin: %', _plugin_name
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_version IS NULL OR btrim(_plugin_version) = '' THEN
    RAISE EXCEPTION 'Plugin version is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF _plugin_name = 'organization-directory' AND NOT _enabled THEN
    RAISE EXCEPTION 'organization-directory cannot be disabled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT enabled INTO v_previous
  FROM mgm_plugins
  WHERE org_id = _org_id
    AND plugin_name = _plugin_name;

  INSERT INTO mgm_plugins (org_id, plugin_name, version, enabled)
  VALUES (_org_id, _plugin_name, btrim(_plugin_version), _enabled)
  ON CONFLICT (org_id, plugin_name)
  DO UPDATE SET
    version = EXCLUDED.version,
    enabled = EXCLUDED.enabled,
    updated_at = now()
  RETURNING * INTO v_row;

  INSERT INTO mgm_plugin_audit_log (
    org_id,
    plugin_name,
    action,
    previous_enabled,
    new_enabled,
    actor_user_id
  )
  VALUES (
    _org_id,
    _plugin_name,
    CASE WHEN _enabled THEN 'enabled' ELSE 'disabled' END,
    v_previous,
    _enabled,
    auth.uid()
  );

  RETURN v_row;
END;
$$;

-- The SECURITY DEFINER convention (CLAUDE.md), as in 20261214100000.
REVOKE EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- The function of 20261214100000 with 'site-checks' added to the NOT IN
-- list: a run is an organization's field record and its photos take
-- storage, so a missing row must not switch it on for every organization
-- (ADR-013 decision 1). The names in that list must be exactly the
-- catalog's plugins with `defaultEnabled: false` in
-- src/lib/plugins/bundled.ts, today tenant-app, operations, assistant,
-- notifying, monitoring, erpnext and site-checks. The newest migration that
-- re-issues this function wins, so a later one that adds a default-off
-- plugin must carry these seven names too. It still answers any signed-in
-- caller about any organization, with no access check, as 20261118140000
-- § 2 sets out; CREATE OR REPLACE keeps the EXECUTE 20261126160000 gives
-- mgm_agent.

CREATE OR REPLACE FUNCTION public.mgm_plugin_enabled_for_org(_org_id UUID, _plugin_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT enabled
      FROM mgm_plugins
      WHERE org_id = _org_id
        AND plugin_name = _plugin_name
    ),
    _plugin_name NOT IN ('tenant-app', 'operations', 'assistant', 'notifying', 'monitoring', 'erpnext', 'site-checks')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) IS
  'Whether a plugin is on for an organization; a missing row answers the plugin''s default (tenant-app, operations, assistant, notifying, monitoring, erpnext and site-checks off, every other plugin on). Answers any signed-in caller about any organization id, with no access check: tenant-only accounts, which hold no organization access, are among its callers (composeTenantApp asks it with a tenant''s own token). It discloses only that organization''s plugin on/off state, for an id the caller already has, and is not an access check. If an access check is added, let a tenant through for their own unit''s organization first, or every tenant is refused.';

-- ── 2. Checklists ───────────────────────────────────────────────────────

CREATE TABLE public.check_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT check_lists_name_once UNIQUE (org_id, name),
  -- (id, org_id) is unique, so a version names its list and its organization together.
  CONSTRAINT check_lists_id_org UNIQUE (id, org_id),
  CONSTRAINT check_lists_name_shape CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 200)
);

COMMENT ON TABLE public.check_lists IS
  'A named checklist of an organization (site checks, ADR-013). Read by staff of the organization; written only by fn_site_checks_import.';

CREATE TABLE public.check_list_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_list_id UUID NOT NULL,
  org_id UUID NOT NULL,
  version TEXT NOT NULL,
  line_count INTEGER NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  imported_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Set by the first run that uses the version; never cleared.
  frozen_at TIMESTAMPTZ NULL,
  CONSTRAINT check_list_versions_list FOREIGN KEY (check_list_id, org_id)
    REFERENCES public.check_lists(id, org_id) ON DELETE CASCADE,
  CONSTRAINT check_list_versions_once UNIQUE (check_list_id, version),
  CONSTRAINT check_list_versions_id_org UNIQUE (id, org_id),
  CONSTRAINT check_list_versions_version_shape CHECK (version = btrim(version) AND char_length(version) BETWEEN 1 AND 40),
  CONSTRAINT check_list_versions_line_count_bounded CHECK (line_count BETWEEN 1 AND 500)
);

COMMENT ON TABLE public.check_list_versions IS
  'One imported version of a checklist, frozen once a run uses it. Read by staff of the organization; written only by fn_site_checks_import and fn_site_checks_start_run (frozen_at).';

CREATE TABLE public.check_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL,
  org_id UUID NOT NULL,
  position INTEGER NOT NULL,
  ref TEXT NOT NULL,
  section TEXT NOT NULL,
  title TEXT NOT NULL,
  what TEXT NOT NULL,
  look_for TEXT NOT NULL,
  -- The reading a line takes, if any: its unit and, optionally, its limits.
  reading_unit TEXT NULL,
  reading_min NUMERIC NULL,
  reading_max NUMERIC NULL,
  CONSTRAINT check_lines_version FOREIGN KEY (version_id, org_id)
    REFERENCES public.check_list_versions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT check_lines_ref_once UNIQUE (version_id, ref),
  CONSTRAINT check_lines_position_once UNIQUE (version_id, position),
  CONSTRAINT check_lines_id_version UNIQUE (id, version_id),
  CONSTRAINT check_lines_position_bounded CHECK (position BETWEEN 1 AND 500),
  CONSTRAINT check_lines_ref_shape CHECK (ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'),
  CONSTRAINT check_lines_section_shape CHECK (section = btrim(section) AND char_length(section) BETWEEN 1 AND 200),
  CONSTRAINT check_lines_title_shape CHECK (title = btrim(title) AND char_length(title) BETWEEN 1 AND 300),
  CONSTRAINT check_lines_what_shape CHECK (char_length(what) <= 2000),
  CONSTRAINT check_lines_look_for_shape CHECK (char_length(look_for) <= 2000),
  CONSTRAINT check_lines_unit_shape CHECK (reading_unit IS NULL OR (reading_unit = btrim(reading_unit) AND char_length(reading_unit) BETWEEN 1 AND 16)),
  CONSTRAINT check_lines_limits_need_unit CHECK (reading_unit IS NOT NULL OR (reading_min IS NULL AND reading_max IS NULL)),
  CONSTRAINT check_lines_limits_ordered CHECK (reading_min IS NULL OR reading_max IS NULL OR reading_min <= reading_max),
  -- NUMERIC also holds NaN and the infinities; a limit is a real number.
  CONSTRAINT check_lines_limits_finite CHECK (
    (reading_min IS NULL OR reading_min NOT IN ('NaN', 'Infinity', '-Infinity'))
    AND (reading_max IS NULL OR reading_max NOT IN ('NaN', 'Infinity', '-Infinity'))
  )
);

COMMENT ON TABLE public.check_lines IS
  'The lines of a checklist version, in order. Read by staff of the organization; written only by fn_site_checks_import, never changed after.';

-- ── 3. Runs ─────────────────────────────────────────────────────────────

CREATE TABLE public.check_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  microgrid_id UUID NOT NULL REFERENCES public.microgrids(id) ON DELETE CASCADE,
  -- No ON DELETE action: a version a run used cannot be deleted while the run exists.
  version_id UUID NOT NULL,
  title TEXT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NULL,
  submitted_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT check_runs_version FOREIGN KEY (version_id, org_id)
    REFERENCES public.check_list_versions(id, org_id),
  CONSTRAINT check_runs_id_org UNIQUE (id, org_id),
  CONSTRAINT check_runs_status_known CHECK (status IN ('in_progress', 'submitted')),
  CONSTRAINT check_runs_title_shape CHECK (title IS NULL OR (title = btrim(title) AND char_length(title) BETWEEN 1 AND 200)),
  CONSTRAINT check_runs_submitted_together CHECK ((status = 'submitted') = (submitted_at IS NOT NULL))
);

COMMENT ON TABLE public.check_runs IS
  'One use of a checklist version at one microgrid. Read by staff of the organization; written only by fn_site_checks_start_run and fn_site_checks_submit_run.';

CREATE INDEX check_runs_microgrid_idx ON public.check_runs (microgrid_id, started_at DESC);
CREATE INDEX check_runs_version_idx ON public.check_runs (version_id);

CREATE TABLE public.check_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL,
  org_id UUID NOT NULL,
  line_id UUID NOT NULL REFERENCES public.check_lines(id),
  status TEXT NOT NULL DEFAULT 'open',
  reading_value NUMERIC NULL,
  reading_unit TEXT NULL,
  comment TEXT NULL,
  -- How many times the result was changed; 0 while it is as the run started it.
  revision INTEGER NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NULL,
  recorded_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT check_results_run FOREIGN KEY (run_id, org_id)
    REFERENCES public.check_runs(id, org_id) ON DELETE CASCADE,
  CONSTRAINT check_results_line_once UNIQUE (run_id, line_id),
  CONSTRAINT check_results_id_org UNIQUE (id, org_id),
  CONSTRAINT check_results_status_known CHECK (status IN ('open', 'meets', 'fails', 'clarify', 'not_applicable', 'monitoring')),
  CONSTRAINT check_results_reading_with_unit CHECK ((reading_value IS NULL) = (reading_unit IS NULL)),
  CONSTRAINT check_results_reading_finite CHECK (reading_value IS NULL OR reading_value NOT IN ('NaN', 'Infinity', '-Infinity')),
  CONSTRAINT check_results_comment_shape CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 4000),
  CONSTRAINT check_results_revision_bounded CHECK (revision >= 0),
  CONSTRAINT check_results_recorded_together CHECK ((revision = 0) = (recorded_at IS NULL))
);

COMMENT ON TABLE public.check_results IS
  'What a run recorded for one line, created open when the run starts. Read by staff of the organization; written only by fn_site_checks_start_run and fn_site_checks_record.';

CREATE INDEX check_results_line_idx ON public.check_results (line_id);

CREATE TABLE public.check_result_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id UUID NOT NULL,
  org_id UUID NOT NULL,
  revision INTEGER NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  old_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  old_reading_value NUMERIC NULL,
  new_reading_value NUMERIC NULL,
  old_comment TEXT NULL,
  new_comment TEXT NULL,
  CONSTRAINT check_result_changes_result FOREIGN KEY (result_id, org_id)
    REFERENCES public.check_results(id, org_id) ON DELETE CASCADE,
  CONSTRAINT check_result_changes_revision_once UNIQUE (result_id, revision),
  CONSTRAINT check_result_changes_revision_positive CHECK (revision >= 1)
);

COMMENT ON TABLE public.check_result_changes IS
  'Every change to a site check result: who, when, the old and the new status, reading and comment. Insert-only: written only by fn_site_checks_record.';

-- ── 4. Row-level security and privileges ───────────────────────────────

ALTER TABLE public.check_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_list_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_result_changes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can read their organization's checklists"
  ON public.check_lists FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's checklist versions"
  ON public.check_list_versions FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's checklist lines"
  ON public.check_lines FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's check runs"
  ON public.check_runs FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's check results"
  ON public.check_results FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's check result changes"
  ON public.check_result_changes FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

REVOKE ALL ON public.check_lists FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.check_list_versions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.check_lines FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.check_runs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.check_results FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.check_result_changes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.check_lists TO authenticated, service_role;
GRANT SELECT ON public.check_list_versions TO authenticated, service_role;
GRANT SELECT ON public.check_lines TO authenticated, service_role;
GRANT SELECT ON public.check_runs TO authenticated, service_role;
GRANT SELECT ON public.check_results TO authenticated, service_role;
GRANT SELECT ON public.check_result_changes TO authenticated, service_role;

-- ── 5. The functions ────────────────────────────────────────────────────

-- The checks every function here makes first, in this order. SECURITY
-- INVOKER and executable by no API role: it runs inside the definer
-- functions below, as their owner, with the caller's auth.uid().
CREATE FUNCTION public.fn_site_checks_require_staff(_org_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'site_checks_unauthenticated: sign in first'
      USING ERRCODE = '42501', DETAIL = 'site_checks_unauthenticated';
  END IF;
  IF _org_id IS NULL OR NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'site_checks_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'site_checks_forbidden';
  END IF;
  IF NOT mgm_plugin_enabled_for_org(_org_id, 'site-checks') THEN
    RAISE EXCEPTION 'site_checks_disabled: the site checks plugin is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'site_checks_disabled';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_site_checks_require_staff(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- Imports one version of a checklist from its JSON:
--   { "name": text, "version": text,
--     "lines": [ { "ref", "section", "title", "what", "look_for",
--                  "reading"?: { "unit", "min"?, "max"? } } ] }
-- Keys it does not know are ignored. The list is found by name in the
-- organization, or created. Answers the new version's id.
--
-- Refusals after the three common checks, each with its code as DETAIL:
--   site_checks_invalid_checklist  22023  not the shape above, or a value
--                                         outside a column's bounds; the
--                                         message names the line
--   site_checks_duplicate_ref      22023  two lines with one reference
--   site_checks_version_exists     23505  that list already has that version
CREATE FUNCTION public.fn_site_checks_import(_org_id UUID, _checklist JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name     TEXT;
  v_version  TEXT;
  v_lines    JSONB;
  v_line     JSONB;
  v_reading  JSONB;
  v_list_id  UUID;
  v_version_id UUID;
  v_position INTEGER := 0;
  v_ref      TEXT;
  v_section  TEXT;
  v_title    TEXT;
  v_what     TEXT;
  v_look_for TEXT;
  v_unit     TEXT;
  v_min      NUMERIC;
  v_max      NUMERIC;
  v_refs     TEXT[] := ARRAY[]::TEXT[];
BEGIN
  PERFORM fn_site_checks_require_staff(_org_id);

  IF _checklist IS NULL OR jsonb_typeof(_checklist) <> 'object'
     OR jsonb_typeof(_checklist -> 'name') IS DISTINCT FROM 'string'
     OR jsonb_typeof(_checklist -> 'version') IS DISTINCT FROM 'string'
     OR jsonb_typeof(_checklist -> 'lines') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'site_checks_invalid_checklist: a checklist has a name, a version and a list of lines'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
  END IF;

  v_name := btrim(_checklist ->> 'name');
  v_version := btrim(_checklist ->> 'version');
  v_lines := _checklist -> 'lines';
  IF char_length(v_name) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'site_checks_invalid_checklist: the name is 1 to 200 characters'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
  END IF;
  IF char_length(v_version) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'site_checks_invalid_checklist: the version is 1 to 40 characters'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
  END IF;
  IF jsonb_array_length(v_lines) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'site_checks_invalid_checklist: a checklist has 1 to 500 lines'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
  END IF;

  INSERT INTO check_lists (org_id, name, created_by)
  VALUES (_org_id, v_name, auth.uid())
  ON CONFLICT (org_id, name) DO NOTHING;
  SELECT id INTO v_list_id FROM check_lists WHERE org_id = _org_id AND name = v_name;

  IF EXISTS (SELECT 1 FROM check_list_versions WHERE check_list_id = v_list_id AND version = v_version) THEN
    RAISE EXCEPTION 'site_checks_version_exists: % already has a version %', v_name, v_version
      USING ERRCODE = '23505', DETAIL = 'site_checks_version_exists';
  END IF;

  -- Two imports of the same version at once both pass the check above; the
  -- unique constraint stops the second, which gets the same answer.
  BEGIN
    INSERT INTO check_list_versions (check_list_id, org_id, version, line_count, imported_by)
    VALUES (v_list_id, _org_id, v_version, jsonb_array_length(v_lines), auth.uid())
    RETURNING id INTO v_version_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'site_checks_version_exists: % already has a version %', v_name, v_version
      USING ERRCODE = '23505', DETAIL = 'site_checks_version_exists';
  END;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    v_position := v_position + 1;
    IF jsonb_typeof(v_line) <> 'object'
       OR jsonb_typeof(v_line -> 'ref') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line -> 'section') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line -> 'title') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line -> 'what') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line -> 'look_for') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'site_checks_invalid_checklist: line % needs ref, section, title, what and look_for as text', v_position
        USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
    END IF;
    v_ref := btrim(v_line ->> 'ref');
    v_section := btrim(v_line ->> 'section');
    v_title := btrim(v_line ->> 'title');
    v_what := btrim(v_line ->> 'what');
    v_look_for := btrim(v_line ->> 'look_for');
    v_unit := NULL;
    v_min := NULL;
    v_max := NULL;

    IF v_ref !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'
       OR char_length(v_section) NOT BETWEEN 1 AND 200
       OR char_length(v_title) NOT BETWEEN 1 AND 300
       OR char_length(v_what) > 2000
       OR char_length(v_look_for) > 2000 THEN
      RAISE EXCEPTION 'site_checks_invalid_checklist: line % has a value outside its bounds', v_position
        USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
    END IF;
    IF v_ref = ANY (v_refs) THEN
      RAISE EXCEPTION 'site_checks_duplicate_ref: the reference % is used twice', v_ref
        USING ERRCODE = '22023', DETAIL = 'site_checks_duplicate_ref';
    END IF;
    v_refs := v_refs || v_ref;

    v_reading := v_line -> 'reading';
    IF v_reading IS NOT NULL AND jsonb_typeof(v_reading) <> 'null' THEN
      IF jsonb_typeof(v_reading) <> 'object'
         OR jsonb_typeof(v_reading -> 'unit') IS DISTINCT FROM 'string'
         OR (v_reading ? 'min' AND jsonb_typeof(v_reading -> 'min') NOT IN ('number', 'null'))
         OR (v_reading ? 'max' AND jsonb_typeof(v_reading -> 'max') NOT IN ('number', 'null')) THEN
        RAISE EXCEPTION 'site_checks_invalid_checklist: line %''s reading needs a unit, and its limits are numbers', v_position
          USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
      END IF;
      v_unit := btrim(v_reading ->> 'unit');
      v_min := (v_reading ->> 'min')::NUMERIC;
      v_max := (v_reading ->> 'max')::NUMERIC;
      IF char_length(v_unit) NOT BETWEEN 1 AND 16 OR (v_min IS NOT NULL AND v_max IS NOT NULL AND v_min > v_max) THEN
        RAISE EXCEPTION 'site_checks_invalid_checklist: line %''s unit is 1 to 16 characters and its minimum is not above its maximum', v_position
          USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_checklist';
      END IF;
    END IF;

    INSERT INTO check_lines (version_id, org_id, position, ref, section, title, what, look_for, reading_unit, reading_min, reading_max)
    VALUES (v_version_id, _org_id, v_position, v_ref, v_section, v_title, v_what, v_look_for, v_unit, v_min, v_max);
  END LOOP;

  RETURN v_version_id;
END;
$$;

-- Decides its caller by auth.uid(), which the service role does not carry,
-- so it is granted to authenticated alone, like the operations functions.
REVOKE EXECUTE ON FUNCTION public.fn_site_checks_import(UUID, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_import(UUID, JSONB) TO authenticated;

-- Starts a run of a checklist version at a microgrid: freezes the version
-- (frozen_at, the first time) and creates one open result for each of its
-- lines. Answers the run's id.
--
-- Refusals: site_checks_forbidden for a microgrid the caller cannot read, as
-- for an organization (the same answer, so it tells nobody which microgrids
-- exist); after the common checks:
--   site_checks_version_not_found  22023  no version of this organization
--   site_checks_invalid_title      22023  a title over 200 characters
CREATE FUNCTION public.fn_site_checks_start_run(_microgrid_id UUID, _version_id UUID, _title TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_org_id UUID;
  v_title  TEXT := NULLIF(btrim(COALESCE(_title, '')), '');
  v_run_id UUID;
BEGIN
  SELECT c.org_id INTO v_org_id
  FROM microgrids m JOIN communities c ON c.id = m.community_id
  WHERE m.id = _microgrid_id;
  PERFORM fn_site_checks_require_staff(v_org_id);

  IF v_title IS NOT NULL AND char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'site_checks_invalid_title: a title is at most 200 characters'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_title';
  END IF;

  -- The version row is locked, so two runs starting at once freeze it once.
  PERFORM 1 FROM check_list_versions WHERE id = _version_id AND org_id = v_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'site_checks_version_not_found: no such checklist version in this organization'
      USING ERRCODE = '22023', DETAIL = 'site_checks_version_not_found';
  END IF;
  UPDATE check_list_versions SET frozen_at = now() WHERE id = _version_id AND frozen_at IS NULL;

  INSERT INTO check_runs (org_id, microgrid_id, version_id, title, started_by)
  VALUES (v_org_id, _microgrid_id, _version_id, v_title, auth.uid())
  RETURNING id INTO v_run_id;

  INSERT INTO check_results (run_id, org_id, line_id)
  SELECT v_run_id, v_org_id, l.id FROM check_lines l WHERE l.version_id = _version_id ORDER BY l.position;

  RETURN v_run_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_site_checks_start_run(UUID, UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_start_run(UUID, UUID, TEXT) TO authenticated;

-- Records one line's result: its status, its reading (a number, only on a
-- line that takes one; the unit is the line's) and its comment. A send
-- that changes nothing writes nothing (repeat "safe"); any other appends one
-- row to check_result_changes with the old and the new values and counts the
-- revision. The status is the engineer's: nothing here derives it from the
-- reading (ADR-013 decision 4). Answers the result as it now stands.
--
-- _expected_revision is the revision the sender last saw (ADR-013 decision
-- 3 as accepted). A save that would change a result someone else has
-- changed since is refused, so two phones on one run never overwrite each
-- other unseen. A send that carries the values the result already holds
-- answers the result whatever revision it names, so sending a save again
-- after it landed stays "safe". Left NULL, no revision is checked: the
-- command line, which cannot read a revision yet, sends none.
--
-- Refusals: site_checks_forbidden for a result the caller cannot read; after
-- the common checks:
--   site_checks_run_closed        55000  the run is no longer in progress
--   site_checks_result_changed    55000  changed since _expected_revision
--   site_checks_invalid_status    22023  not one of the six statuses
--   site_checks_no_reading        22023  a reading for a line that takes none
--   site_checks_invalid_reading   22023  NaN or an infinity
--   site_checks_invalid_comment   22023  a comment over 4,000 characters
CREATE FUNCTION public.fn_site_checks_record(
  _result_id UUID,
  _status TEXT,
  _reading NUMERIC DEFAULT NULL,
  _comment TEXT DEFAULT NULL,
  _expected_revision INTEGER DEFAULT NULL
)
RETURNS public.check_results
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old     public.check_results%ROWTYPE;
  v_row     public.check_results%ROWTYPE;
  v_status  TEXT;
  v_unit    TEXT;
  v_comment TEXT := NULLIF(btrim(COALESCE(_comment, '')), '');
BEGIN
  SELECT * INTO v_old FROM check_results WHERE id = _result_id;
  PERFORM fn_site_checks_require_staff(v_old.org_id);

  -- The run first, then the result, as fn_site_checks_submit_run locks them.
  SELECT status INTO v_status FROM check_runs WHERE id = v_old.run_id FOR SHARE;
  IF v_status <> 'in_progress' THEN
    RAISE EXCEPTION 'site_checks_run_closed: the run is no longer in progress'
      USING ERRCODE = '55000', DETAIL = 'site_checks_run_closed';
  END IF;
  SELECT * INTO v_old FROM check_results WHERE id = _result_id FOR UPDATE;

  IF _status IS NULL OR _status NOT IN ('open', 'meets', 'fails', 'clarify', 'not_applicable', 'monitoring') THEN
    RAISE EXCEPTION 'site_checks_invalid_status: the status is one of open, meets, fails, clarify, not_applicable or monitoring'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_status';
  END IF;
  SELECT reading_unit INTO v_unit FROM check_lines WHERE id = v_old.line_id;
  IF _reading IS NOT NULL AND v_unit IS NULL THEN
    RAISE EXCEPTION 'site_checks_no_reading: this line takes no reading'
      USING ERRCODE = '22023', DETAIL = 'site_checks_no_reading';
  END IF;
  IF _reading IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'site_checks_invalid_reading: the reading must be a number'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_reading';
  END IF;
  IF v_comment IS NOT NULL AND char_length(v_comment) > 4000 THEN
    RAISE EXCEPTION 'site_checks_invalid_comment: a comment is at most 4,000 characters'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_comment';
  END IF;

  IF v_old.status = _status
     AND v_old.reading_value IS NOT DISTINCT FROM _reading
     AND v_old.comment IS NOT DISTINCT FROM v_comment THEN
    RETURN v_old;
  END IF;
  IF _expected_revision IS NOT NULL AND _expected_revision <> v_old.revision THEN
    RAISE EXCEPTION 'site_checks_result_changed: this line was changed elsewhere since it was read (now revision %)', v_old.revision
      USING ERRCODE = '55000', DETAIL = 'site_checks_result_changed';
  END IF;

  UPDATE check_results
     SET status = _status,
         reading_value = _reading,
         reading_unit = CASE WHEN _reading IS NULL THEN NULL ELSE v_unit END,
         comment = v_comment,
         revision = revision + 1,
         recorded_at = now(),
         recorded_by = auth.uid()
   WHERE id = _result_id
  RETURNING * INTO v_row;

  INSERT INTO check_result_changes (
    result_id, org_id, revision, changed_by,
    old_status, new_status, old_reading_value, new_reading_value, old_comment, new_comment
  )
  VALUES (
    v_row.id, v_row.org_id, v_row.revision, auth.uid(),
    v_old.status, v_row.status, v_old.reading_value, v_row.reading_value, v_old.comment, v_row.comment
  );

  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_site_checks_record(UUID, TEXT, NUMERIC, TEXT, INTEGER) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_record(UUID, TEXT, NUMERIC, TEXT, INTEGER) TO authenticated;

-- Submits a run: every line must have a status other than open. A run
-- already submitted answers as it is and writes nothing (repeat "safe").
-- Answers the run.
--
-- Refusals: site_checks_forbidden for a run the caller cannot read; after
-- the common checks:
--   site_checks_lines_open  55000  a line is still open; the message counts them
CREATE FUNCTION public.fn_site_checks_submit_run(_run_id UUID)
RETURNS public.check_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run  public.check_runs%ROWTYPE;
  v_open INTEGER;
BEGIN
  SELECT * INTO v_run FROM check_runs WHERE id = _run_id;
  PERFORM fn_site_checks_require_staff(v_run.org_id);

  SELECT * INTO v_run FROM check_runs WHERE id = _run_id FOR UPDATE;
  IF v_run.status = 'submitted' THEN
    RETURN v_run;
  END IF;

  SELECT count(*) INTO v_open FROM check_results WHERE run_id = _run_id AND status = 'open';
  IF v_open > 0 THEN
    RAISE EXCEPTION 'site_checks_lines_open: % line(s) are still open', v_open
      USING ERRCODE = '55000', DETAIL = 'site_checks_lines_open';
  END IF;

  UPDATE check_runs
     SET status = 'submitted', submitted_at = now(), submitted_by = auth.uid()
   WHERE id = _run_id
  RETURNING * INTO v_run;
  RETURN v_run;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_site_checks_submit_run(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_submit_run(UUID) TO authenticated;

-- ── 6. Counts by status, for the list of a microgrid's runs ──────────────
--
-- One row per run of the microgrid the caller can read, with how many of
-- its results are in each status, counted here so no read of the results
-- meets the database API's row limit. SECURITY INVOKER: the caller's own
-- row-level security on check_runs and check_results decides what is
-- counted, so it answers nothing the tables would not.

CREATE FUNCTION public.fn_site_checks_run_counts(_microgrid_id UUID)
RETURNS TABLE (run_id UUID, counts JSONB)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT r.id,
         jsonb_build_object(
           'open',           count(*) FILTER (WHERE res.status = 'open'),
           'meets',          count(*) FILTER (WHERE res.status = 'meets'),
           'fails',          count(*) FILTER (WHERE res.status = 'fails'),
           'clarify',        count(*) FILTER (WHERE res.status = 'clarify'),
           'not_applicable', count(*) FILTER (WHERE res.status = 'not_applicable'),
           'monitoring',     count(*) FILTER (WHERE res.status = 'monitoring')
         )
    FROM check_runs AS r
    LEFT JOIN check_results AS res ON res.run_id = r.id
   WHERE r.microgrid_id = _microgrid_id
   GROUP BY r.id;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_site_checks_run_counts(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_run_counts(UUID) TO authenticated;
