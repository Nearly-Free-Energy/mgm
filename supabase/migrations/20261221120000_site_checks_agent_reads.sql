-- Site checks: what an assistant's agent client reads of a microgrid's runs
-- (RFC #525; ADR-007 decisions 6 and 7; ADR-008 decisions 7 and 8).
--
-- The two views `checks.runs` and `checks.run` (src/lib/site-checks/views.ts)
-- are marked for an assistant with entries in src/lib/gui/assistant-reads.ts
-- that set `agentClient`. An agent client's token runs as mgm_agent
-- (20261126160000), which reads only what a migration grants it, so this
-- grants the role exactly what those loaders read with the caller's client,
-- and nothing else:
--
--  1. SELECT by column on six of the plugin's seven tables, and on
--     microgrids.timezone. Never:
--       - a run's title (check_runs.title, typed when a run is started) or
--         a line's comment (check_results.comment, written on site): free
--         text the views carry only in their exts, which the entries
--         withhold;
--       - a person: started_by, submitted_by, recorded_by, added_by,
--         imported_by, created_by;
--       - a photo's storage path, type, size, dimensions or time (ADR-013
--         decision 7: photos are never sent to a model provider);
--       - a result's revision, or any of check_result_changes, which holds
--         old and new comments and who changed them.
--     The checklist's own text (its name, and each line's section, title,
--     what to check and what to look for) is granted: it is the imported
--     checklist, not something written about a site or a person. The join
--     columns (org_id, version_id, check_list_id, run_id, line_id,
--     result_id) are granted because the database API's embedded reads join
--     on them and the policies read org_id.
--
--  2. A twin TO mgm_agent of each table's staff read policy, with the same
--     USING (user_can_access_org(org_id)), since those policies are
--     TO authenticated and do not reach the role (20261221100000 § 4,
--     20261221110000).
--
--  3. A RESTRICTIVE read policy TO mgm_agent on each of the six tables that
--     requires both the assistant and Site checks on for the row's
--     organization, so an agent token reads no run, result, line or photo
--     row of an organization that has either off, whatever policy is added
--     later. microgrids already holds the assistant's RESTRICTIVE policy
--     (20261129100000). The GUI host refuses an agent client a view whose
--     plugin is off before its loader runs (dispatchView in
--     src/lib/gui/host/server/view.ts); this holds the same in the database
--     for a direct call.
--
--  4. EXECUTE on fn_site_checks_run_counts, the runs list's counts. It is
--     SECURITY INVOKER and reads check_runs (id, microgrid_id) and
--     check_results (run_id, status) as the caller, under the grants and
--     policies above. user_can_access_org and mgm_plugin_enabled_for_org,
--     which the policies call, were granted to the role by 20261126160000.
--
-- No write is granted, and nothing on storage. If a loader of these views
-- reads another column, grant it here in a new migration after deciding it
-- is inside ADR-007 decision 6, and move the lists in
-- src/lib/supabase/__tests__/agent_role.test.ts in the same commit.

-- ── 1. Columns ──────────────────────────────────────────────────────────────

GRANT SELECT (id, org_id, name) ON public.check_lists TO mgm_agent;
GRANT SELECT (id, org_id, check_list_id, version, line_count) ON public.check_list_versions TO mgm_agent;
GRANT SELECT (
  id, org_id, version_id, position, ref, section, title, what, look_for, reading_unit, reading_min, reading_max
) ON public.check_lines TO mgm_agent;
GRANT SELECT (id, org_id, microgrid_id, version_id, status, started_at, submitted_at) ON public.check_runs TO mgm_agent;
GRANT SELECT (id, org_id, run_id, line_id, status, reading_value, reading_unit, recorded_at) ON public.check_results TO mgm_agent;
GRANT SELECT (id, org_id, result_id) ON public.check_photos TO mgm_agent;

-- The run's dates are shown in the microgrid's zone. An IANA zone name is
-- inside ADR-007 decision 6 (metering.site-day's ext carries it).
GRANT SELECT (timezone) ON public.microgrids TO mgm_agent;

-- ── 2. Twins of the staff read policies ────────────────────────────────────

DROP POLICY IF EXISTS "Agent tokens read their organization's checklists" ON public.check_lists;
CREATE POLICY "Agent tokens read their organization's checklists"
  ON public.check_lists FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

DROP POLICY IF EXISTS "Agent tokens read their organization's checklist versions" ON public.check_list_versions;
CREATE POLICY "Agent tokens read their organization's checklist versions"
  ON public.check_list_versions FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

DROP POLICY IF EXISTS "Agent tokens read their organization's checklist lines" ON public.check_lines;
CREATE POLICY "Agent tokens read their organization's checklist lines"
  ON public.check_lines FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

DROP POLICY IF EXISTS "Agent tokens read their organization's check runs" ON public.check_runs;
CREATE POLICY "Agent tokens read their organization's check runs"
  ON public.check_runs FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

DROP POLICY IF EXISTS "Agent tokens read their organization's check results" ON public.check_results;
CREATE POLICY "Agent tokens read their organization's check results"
  ON public.check_results FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

DROP POLICY IF EXISTS "Agent tokens read their organization's check photos" ON public.check_photos;
CREATE POLICY "Agent tokens read their organization's check photos"
  ON public.check_photos FOR SELECT TO mgm_agent
  USING (user_can_access_org(org_id));

-- ── 3. Only while the assistant and Site checks are both on ────────────────
--
-- "Both" in each name is the assistant and Site checks (a policy's name is
-- cut at 63 bytes).

DROP POLICY IF EXISTS "Agent tokens read checklists only while both are on" ON public.check_lists;
CREATE POLICY "Agent tokens read checklists only while both are on"
  ON public.check_lists AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

DROP POLICY IF EXISTS "Agent tokens read checklist versions only while both are on" ON public.check_list_versions;
CREATE POLICY "Agent tokens read checklist versions only while both are on"
  ON public.check_list_versions AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

DROP POLICY IF EXISTS "Agent tokens read checklist lines only while both are on" ON public.check_lines;
CREATE POLICY "Agent tokens read checklist lines only while both are on"
  ON public.check_lines AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

DROP POLICY IF EXISTS "Agent tokens read check runs only while both are on" ON public.check_runs;
CREATE POLICY "Agent tokens read check runs only while both are on"
  ON public.check_runs AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

DROP POLICY IF EXISTS "Agent tokens read check results only while both are on" ON public.check_results;
CREATE POLICY "Agent tokens read check results only while both are on"
  ON public.check_results AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

DROP POLICY IF EXISTS "Agent tokens read check photos only while both are on" ON public.check_photos;
CREATE POLICY "Agent tokens read check photos only while both are on"
  ON public.check_photos AS RESTRICTIVE FOR SELECT TO mgm_agent
  USING (mgm_plugin_enabled_for_org(org_id, 'assistant') AND mgm_plugin_enabled_for_org(org_id, 'site-checks'));

-- ── 4. The runs list's counts ──────────────────────────────────────────────

GRANT EXECUTE ON FUNCTION public.fn_site_checks_run_counts(UUID) TO mgm_agent;
