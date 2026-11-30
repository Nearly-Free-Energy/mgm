-- #273 (ACM A7), ADR-008 decision 4: the lists behind Connected apps.
--
-- A person's connected apps are their consents in Supabase Auth
-- (auth.oauth_consents, one row per person and client) joined to the label
-- and kind MGM gives each client (mgm_clients). Neither is readable by a
-- signed-in caller: auth.* is Supabase Auth's, and mgm_clients is readable
-- only by service_role and supabase_auth_admin (20261126090000). These
-- functions read both as their owner and answer only the rows the caller may
-- see, so every page reads them with the caller's own client and none needs
-- the service role.
--
--   fn_client_grants_list()           the caller's own apps.
--   fn_client_grants_visible()        the apps of the staff an administrator
--                                     reaches on the Users page
--                                     (fn_client_app_staff_target).
--   fn_client_grants_of_tenant(_id)   the apps of a unit's tenants, named by
--                                     their access row, never a user id.
--
-- Each row: the client, its MGM kind and label (both NULL for a client
-- mgm_clients no longer lists, which can still be revoked), when the consent
-- was given, and how many of the person's sessions of that client have not
-- ended (auth.sessions rows for the person and client whose not_after, if
-- any, is still ahead; Supabase Auth deletes a session row when it signs the
-- session out, so a session abandoned without signing out stays counted
-- until it expires). Revoked consents are left out. Nothing else about a
-- session (IP address, user agent) and no consent scopes are returned.
--
-- Who an administrator reaches (decided 30 November 2026 for #273):
--   - a super admin: any other person the Users page lists, that is, anyone
--     holding a row whose role is not tenant, and anyone holding no row who
--     has been staff or has never been a tenant (fn_list_visible_users,
--     20261118140000). If that listing changes, change this rule with it;
--   - an org manager: any other person holding an org_manager row for an
--     organization the manager can access, and never a super admin. The
--     roles are allow-listed rather than read off scope_type: the role and
--     scope-type CHECK lets a super_admin row carry a scope_id, and a super
--     admin may also hold an org_manager row;
--   - through a unit's access list: only people whose rows are all tenant
--     rows, on a unit whose microgrid the caller can access, while the
--     community-management plugin is on for its organization (the gate the
--     access list's routes pass through composeCommunityManagement, asked
--     here as well because a signed-in caller can call this function
--     through the database API directly). A person holding a staff row is
--     reached only by the per-user rule, so an org manager cannot reach a
--     super admin or another organization's staff by giving them a unit.
-- The caller is never among the people reached: a person revokes their own
-- apps from Connected apps (ADR-008 decision 4), and decision 1 keeps a
-- client's token from ending its person's other apps.
--
-- This migration adds only the reads. The functions that end another
-- person's app come with the routes and actions that call them.
--
-- The functions run as their owner (postgres), which needs SELECT on
-- auth.oauth_consents and auth.sessions. The local stack and CI grant it; a
-- hosted project is checked by hand before release (ADR-008 decision 9,
-- docs/releasing.md). client_sessions_end.test.ts pins the columns read
-- here (user_id, client_id, granted_at, revoked_at; user_id,
-- oauth_client_id), and connected_apps.test.ts pins not_after.
--
-- Grants: the three lists decide the caller by auth.uid() alone, which the
-- service role does not carry, so they are granted to authenticated only,
-- like the operations write functions (CLAUDE.md, "Migration conventions —
-- SECURITY DEFINER grants"). Revoking from PUBLIC keeps the assistant's
-- role (mgm_agent, #274) out. The two rule helpers are SECURITY INVOKER and
-- executable by no API role; the lists call them as their owner.

-- ── 1. The rule helpers ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_client_app_staff_target(_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
     AND _user_id IS NOT NULL
     AND _user_id <> auth.uid()
     AND (
       (
         is_super_admin()
         AND (
           EXISTS (
             SELECT 1 FROM user_roles r
              WHERE r.user_id = _user_id
                AND r.role <> 'tenant'
           )
           OR (
             EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _user_id)
             AND NOT EXISTS (
               SELECT 1 FROM user_roles t
                WHERE t.user_id = _user_id
                  AND t.scope_type = 'tenant'
             )
             AND (
               EXISTS (SELECT 1 FROM staff_access_accounts sa WHERE sa.user_id = _user_id)
               OR NOT EXISTS (SELECT 1 FROM tenant_access_accounts ta WHERE ta.user_id = _user_id)
             )
           )
         )
       )
       OR (
         EXISTS (
           SELECT 1 FROM user_roles r
            WHERE r.user_id = _user_id
              AND r.role = 'org_manager'
              AND r.scope_type = 'org'
              AND r.scope_id IS NOT NULL
              AND user_can_access_org(r.scope_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM user_roles s
            WHERE s.user_id = _user_id
              AND s.role = 'super_admin'
         )
       )
     );
$$;

COMMENT ON FUNCTION public.fn_client_app_staff_target(UUID) IS
  '#273. Whether the caller may see and end the connected apps of _user_id from the Users page: a super admin reaches any other person the Users page lists, an org manager any other person holding an org_manager row for an organization they manage, never a super admin. Executable by no API role; the connected-apps functions call it as their owner. Revisit with fn_list_visible_users.';

CREATE OR REPLACE FUNCTION public.fn_client_app_tenant_only(_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
           SELECT 1 FROM user_roles t
            WHERE t.user_id = _user_id
              AND t.role = 'tenant'
         )
     AND NOT EXISTS (
           SELECT 1 FROM user_roles r
            WHERE r.user_id = _user_id
              AND r.role <> 'tenant'
         );
$$;

COMMENT ON FUNCTION public.fn_client_app_tenant_only(UUID) IS
  '#273. Whether every row _user_id holds is a tenant row (and there is one): the only people a unit''s access list reaches for connected apps. Executable by no API role; the connected-apps functions call it as their owner.';

REVOKE EXECUTE ON FUNCTION public.fn_client_app_staff_target(UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_client_app_tenant_only(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. The caller's own apps ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_client_grants_list()
RETURNS TABLE (client_id UUID, kind TEXT, label TEXT, granted_at TIMESTAMPTZ, sessions INTEGER)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.client_id,
         m.kind,
         m.label,
         c.granted_at,
         (SELECT count(*)::INTEGER
            FROM auth.sessions s
           WHERE s.user_id = c.user_id
             AND s.oauth_client_id = c.client_id
             AND (s.not_after IS NULL OR s.not_after > now())) AS sessions
    FROM auth.oauth_consents c
    LEFT JOIN mgm_clients m ON m.client_id = c.client_id
   WHERE auth.uid() IS NOT NULL
     AND c.user_id = auth.uid()
     AND c.revoked_at IS NULL
   ORDER BY c.granted_at, c.client_id;
$$;

COMMENT ON FUNCTION public.fn_client_grants_list() IS
  '#273, ADR-008 decision 4. The caller''s own connected apps: unrevoked consents with MGM''s kind and label (NULL once mgm_clients no longer lists the client) and the count of sessions not yet ended. authenticated only.';

-- The service role carries no auth.uid(), so it is not granted: the
-- exception to GRANT … TO authenticated, service_role (header).
REVOKE EXECUTE ON FUNCTION public.fn_client_grants_list() FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_client_grants_list() TO authenticated;

-- ── 3. The apps of the staff an administrator reaches ───────────────────

CREATE OR REPLACE FUNCTION public.fn_client_grants_visible()
RETURNS TABLE (user_id UUID, client_id UUID, kind TEXT, label TEXT, granted_at TIMESTAMPTZ, sessions INTEGER)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.user_id,
         c.client_id,
         m.kind,
         m.label,
         c.granted_at,
         (SELECT count(*)::INTEGER
            FROM auth.sessions s
           WHERE s.user_id = c.user_id
             AND s.oauth_client_id = c.client_id
             AND (s.not_after IS NULL OR s.not_after > now())) AS sessions
    FROM auth.oauth_consents c
    LEFT JOIN mgm_clients m ON m.client_id = c.client_id
   WHERE c.revoked_at IS NULL
     AND fn_client_app_staff_target(c.user_id)
   ORDER BY c.user_id, c.granted_at, c.client_id;
$$;

COMMENT ON FUNCTION public.fn_client_grants_visible() IS
  '#273. The connected apps of every person fn_client_app_staff_target lets the caller reach from the Users page, never the caller''s own and never a person whose rows are all tenant rows. Empty for a caller who reaches nobody. authenticated only.';

-- The service role carries no auth.uid(), so it is not granted (header).
REVOKE EXECUTE ON FUNCTION public.fn_client_grants_visible() FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_client_grants_visible() TO authenticated;

-- ── 4. The apps of a unit's tenants ─────────────────────────────────────
--
-- Checks in fn_tenant_access_list's order, then the plugin: a caller without
-- access to the unit's microgrid gets 42501 before anything else, so an
-- unknown unit and another organization's unit answer alike (a super admin,
-- who reaches every microgrid, gets P0002 for an unknown one); then
-- community-management must be on for the unit's organization, which the
-- plugin gate asks of the access list's routes (isPluginEnabledForOrg asks
-- the plugin's own state only; if the gate comes to ask more, ask it here).

CREATE OR REPLACE FUNCTION public.fn_client_grants_of_tenant(_tenant_id UUID)
RETURNS TABLE (access_id UUID, client_id UUID, kind TEXT, label TEXT, granted_at TIMESTAMPTZ, sessions INTEGER)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_microgrid UUID;
  v_org UUID;
BEGIN
  SELECT t.microgrid_id, co.org_id INTO v_microgrid, v_org
    FROM tenants t
    JOIN microgrids mg ON mg.id = t.microgrid_id
    JOIN communities co ON co.id = mg.community_id
   WHERE t.id = _tenant_id;

  IF auth.uid() IS NULL OR NOT user_can_access_microgrid(v_microgrid) THEN
    RAISE EXCEPTION 'You do not have permission to manage access to this tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF v_microgrid IS NULL THEN
    RAISE EXCEPTION 'Tenant not found.'
      USING ERRCODE = 'P0002';
  END IF;
  IF NOT mgm_plugin_enabled_for_org(v_org, 'community-management') THEN
    RAISE EXCEPTION 'community_management_disabled: community management is turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'community_management_disabled';
  END IF;

  RETURN QUERY
    SELECT ur.id,
           c.client_id,
           m.kind,
           m.label,
           c.granted_at,
           (SELECT count(*)::INTEGER
              FROM auth.sessions s
             WHERE s.user_id = c.user_id
               AND s.oauth_client_id = c.client_id
               AND (s.not_after IS NULL OR s.not_after > now()))
      FROM user_roles ur
      JOIN auth.oauth_consents c ON c.user_id = ur.user_id AND c.revoked_at IS NULL
      LEFT JOIN mgm_clients m ON m.client_id = c.client_id
     WHERE ur.role = 'tenant'
       AND ur.scope_type = 'tenant'
       AND ur.scope_id = _tenant_id
       AND ur.user_id <> auth.uid()
       AND fn_client_app_tenant_only(ur.user_id)
     ORDER BY ur.created_at, ur.id, c.granted_at, c.client_id;
END;
$$;

COMMENT ON FUNCTION public.fn_client_grants_of_tenant(UUID) IS
  '#273. The connected apps of a unit''s tenants whose rows are all tenant rows, named by their access row (user_roles.id), never a user id. Refuses (42501) a caller who cannot access the unit''s microgrid, P0002 for an unknown unit, 55000 community_management_disabled while that plugin is off for the organization. authenticated only.';

-- The service role carries no auth.uid(), so it is not granted (header).
REVOKE EXECUTE ON FUNCTION public.fn_client_grants_of_tenant(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_client_grants_of_tenant(UUID) TO authenticated;
