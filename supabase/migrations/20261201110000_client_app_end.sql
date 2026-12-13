-- #273 (ACM A7): an administrator ends another person's connected app.
--
-- A connected app is a person's consent to a client that is not a browser
-- (20261201100000). Ending it for someone else does what
-- fn_client_sessions_end does with no session (20261126170000, ADR-008
-- decision 5): every session the person has for the client is deleted,
-- their consent is revoked, so the next sign-in asks again, and any approval
-- record the consent page wrote for that client and the token hook has not
-- used yet is used up.
--
--   fn_client_app_end_for_user(_user_id, _client_id)
--       from the Users page: the staff the caller reaches by
--       fn_client_app_staff_target (a super admin: any other person the
--       Users page lists; an org manager: any other person holding an
--       org_manager row for an organization they manage, never a super
--       admin). POST /api/users/[id]/apps/end, org.end-user-app.
--   fn_client_app_end_for_tenant_access(_tenant_id, _access_id, _client_id)
--       from a unit's access list: the person holding that tenant row of
--       that unit, named by the row, never by a user id, and only when
--       every row they hold is a tenant row (fn_client_app_tenant_only), on
--       a unit whose microgrid the caller can access, while community
--       management is on for its organization.
--       POST /api/tenants/[id]/access/[accessId]/apps/end,
--       community.end-tenant-app.
--
-- Each checks the caller and ends the app in one transaction, as the
-- function's owner, so no MGM route reaches the service role for this, and
-- the same rule holds for a signed-in caller who calls the function through
-- the database API directly. fn_client_sessions_end stays service_role only
-- (its grants are not changed); these functions call it as its owner.
--
-- The caller's own id is refused with 42501 and DETAIL 'self': a person
-- revokes their own apps from Connected apps (ADR-008 decision 4), and
-- decision 1 keeps a client's token from ending its person's other apps.
-- That holds while no client token reaches these functions on a person's
-- behalf for anyone else either: the routes are not in AGENT_ROUTES, and
-- mgm_agent cannot run the functions (below). An operator client holds its
-- person's access, so `mgm do` may end someone else's app as the person
-- could from the page.
--
-- Answers, the shape of fn_client_sessions_end's: ('ended', sessions ended,
-- whether a consent was revoked). A second end answers ('ended', 0, false),
-- and so does the unit path for a person holding a staff row, with nothing
-- ended (section 2).
-- Refusals, each raised:
--   42501             no signed-in caller, or a person the caller may not
--                     reach (one who does not exist, a tenant-only person on
--                     the per-user path, a unit whose microgrid the caller
--                     cannot access); DETAIL 'self' for the caller's own id
--                     or row;
--   22004             a NULL argument;
--   P0002             an unknown unit (to a caller who reaches every
--                     microgrid), or an access row that is not a tenant row
--                     of that unit, DETAIL 'tenant_not_found' or
--                     'access_not_found';
--   55000             community management is off for the unit's
--                     organization, DETAIL 'community_management_disabled'.
--
-- The unit path asks the plugin itself because a signed-in caller can call
-- the function through the database API without the route's composer
-- (composeCommunityManagement); isPluginEnabledForOrg asks the plugin's own
-- state only, and if the gate comes to ask more, ask it here too.
--
-- The functions run as their owner (postgres), which needs SELECT on
-- auth.oauth_consents and auth.sessions (the helpers and the lists,
-- 20261201100000), and DELETE on auth.sessions and UPDATE on
-- auth.oauth_consents (fn_client_sessions_end). The local stack and CI grant
-- them; a hosted project is checked by hand before release (ADR-008
-- decision 9, docs/releasing.md).
--
-- Grants: each function decides its caller by auth.uid() alone, which the
-- service role does not carry, so it is granted to authenticated only, like
-- the operations write functions and the connected-apps lists (CLAUDE.md,
-- "Migration conventions — SECURITY DEFINER grants"). Revoking from PUBLIC
-- keeps the assistant's role (mgm_agent, #274) out.

-- ── 1. From the Users page ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_client_app_end_for_user(_user_id UUID, _client_id UUID)
RETURNS TABLE (outcome TEXT, sessions_ended INTEGER, consent_revoked BOOLEAN)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You do not have permission to end this person''s apps.'
      USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR _client_id IS NULL THEN
    RAISE EXCEPTION 'fn_client_app_end_for_user needs a person and a client'
      USING ERRCODE = '22004';
  END IF;
  IF _user_id = auth.uid() THEN
    RAISE EXCEPTION 'Revoke your own apps from Connected apps.'
      USING ERRCODE = '42501', DETAIL = 'self';
  END IF;
  IF fn_client_app_staff_target(_user_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'You do not have permission to end this person''s apps.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT e.outcome, e.sessions_ended, e.consent_revoked
                 FROM fn_client_sessions_end(_user_id, _client_id, NULL) AS e;
END;
$$;

COMMENT ON FUNCTION public.fn_client_app_end_for_user(UUID, UUID) IS
  '#273. Ends _user_id''s app _client_id (fn_client_sessions_end with no session) for a caller fn_client_app_staff_target lets reach them: a super admin any other person the Users page lists, an org manager any other org manager of their organizations, never a super admin. Refuses the caller''s own id (42501, DETAIL self). authenticated only.';

-- The service role carries no auth.uid(), so it is not granted (header).
REVOKE EXECUTE ON FUNCTION public.fn_client_app_end_for_user(UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_client_app_end_for_user(UUID, UUID) TO authenticated;

-- ── 2. From a unit's access list ────────────────────────────────────────
--
-- Checks in fn_client_grants_of_tenant's order: microgrid access first, so
-- an unknown unit and another organization's unit answer alike to a caller
-- who does not reach every microgrid; then the unit; then the plugin; then
-- the access row, the caller's own, and the tenant-only rule.

CREATE OR REPLACE FUNCTION public.fn_client_app_end_for_tenant_access(_tenant_id UUID, _access_id UUID, _client_id UUID)
RETURNS TABLE (outcome TEXT, sessions_ended INTEGER, consent_revoked BOOLEAN)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_microgrid UUID;
  v_org UUID;
  v_user UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You do not have permission to manage access to this tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF _tenant_id IS NULL OR _access_id IS NULL OR _client_id IS NULL THEN
    RAISE EXCEPTION 'fn_client_app_end_for_tenant_access needs a unit, an access and a client'
      USING ERRCODE = '22004';
  END IF;

  SELECT t.microgrid_id, co.org_id INTO v_microgrid, v_org
    FROM tenants t
    JOIN microgrids mg ON mg.id = t.microgrid_id
    JOIN communities co ON co.id = mg.community_id
   WHERE t.id = _tenant_id;

  IF user_can_access_microgrid(v_microgrid) IS NOT TRUE THEN
    RAISE EXCEPTION 'You do not have permission to manage access to this tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF v_microgrid IS NULL THEN
    RAISE EXCEPTION 'Tenant not found.'
      USING ERRCODE = 'P0002', DETAIL = 'tenant_not_found';
  END IF;
  IF mgm_plugin_enabled_for_org(v_org, 'community-management') IS NOT TRUE THEN
    RAISE EXCEPTION 'community_management_disabled: community management is turned off for this organization'
      USING ERRCODE = '55000', DETAIL = 'community_management_disabled';
  END IF;

  SELECT ur.user_id INTO v_user
    FROM user_roles ur
   WHERE ur.id = _access_id
     AND ur.role = 'tenant'
     AND ur.scope_type = 'tenant'
     AND ur.scope_id = _tenant_id;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'This address no longer has access to this unit.'
      USING ERRCODE = 'P0002', DETAIL = 'access_not_found';
  END IF;
  IF v_user = auth.uid() THEN
    RAISE EXCEPTION 'Revoke your own apps from Connected apps.'
      USING ERRCODE = '42501', DETAIL = 'self';
  END IF;
  -- A person who also holds a staff row is reached only from the Users
  -- page. They are answered as a person with nothing connected, with
  -- nothing ended, so the unit's access list tells no caller which of its
  -- people hold a staff row anywhere, as fn_client_grants_of_tenant lists
  -- neither; if that list comes to show such a person, revisit this.
  IF fn_client_app_tenant_only(v_user) IS NOT TRUE THEN
    RETURN QUERY SELECT 'ended'::TEXT, 0, false;
    RETURN;
  END IF;

  RETURN QUERY SELECT e.outcome, e.sessions_ended, e.consent_revoked
                 FROM fn_client_sessions_end(v_user, _client_id, NULL) AS e;
END;
$$;

COMMENT ON FUNCTION public.fn_client_app_end_for_tenant_access(UUID, UUID, UUID) IS
  '#273. Ends the app _client_id of the person holding tenant row _access_id of unit _tenant_id (fn_client_sessions_end with no session), only when every row they hold is a tenant row (otherwise it ends nothing and answers as for a person with nothing connected), for a caller who can access the unit''s microgrid, while community management is on for its organization. Never takes a user id. Refuses the caller''s own row (42501, DETAIL self). authenticated only.';

-- The service role carries no auth.uid(), so it is not granted (header).
REVOKE EXECUTE ON FUNCTION public.fn_client_app_end_for_tenant_access(UUID, UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_client_app_end_for_tenant_access(UUID, UUID, UUID) TO authenticated;
