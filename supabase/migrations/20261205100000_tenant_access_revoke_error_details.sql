-- fn_tenant_access_revoke names each of its two P0002 refusals in DETAIL
-- (#227).
--
-- 20261118100100 raised P0002 for both an unknown tenant ('Tenant not
-- found.') and an access id that is not this tenant's ('This tenant has no
-- such access.'), so DELETE /api/tenants/[id]/access/[accessId] told them
-- apart by the message text, and rewording a message would change the
-- route's answer. Each now carries a DETAIL code the route matches instead:
-- 'tenant_not_found' and 'access_not_found'. Everything else is as
-- 20261118100100 wrote it: the same checks in the same order, the same
-- messages and SQLSTATEs, and the same sign-out of a person whose last role
-- row this was, so the comment above that function still describes it.
--
-- CREATE OR REPLACE keeps the function's grants; they are stated again so
-- this file reads as the function's whole definition.

CREATE OR REPLACE FUNCTION public.fn_tenant_access_revoke(_tenant_id UUID, _access_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_microgrid UUID;
  v_user UUID;
BEGIN
  SELECT microgrid_id INTO v_microgrid FROM tenants WHERE id = _tenant_id;

  IF auth.uid() IS NULL OR NOT user_can_access_microgrid(v_microgrid) THEN
    RAISE EXCEPTION 'You do not have permission to manage access to this tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF v_microgrid IS NULL THEN
    RAISE EXCEPTION 'Tenant not found.'
      USING ERRCODE = 'P0002', DETAIL = 'tenant_not_found';
  END IF;

  DELETE FROM user_roles
  WHERE id = _access_id
    AND role = 'tenant'
    AND scope_type = 'tenant'
    AND scope_id = _tenant_id
  RETURNING user_id INTO v_user;

  IF v_user IS NULL THEN
    RAISE EXCEPTION 'This tenant has no such access.'
      USING ERRCODE = 'P0002', DETAIL = 'access_not_found';
  END IF;

  IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = v_user) THEN
    RETURN FALSE;
  END IF;

  DELETE FROM auth.sessions WHERE user_id = v_user;
  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_tenant_access_revoke(UUID, UUID) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_tenant_access_revoke(UUID, UUID) TO authenticated, service_role;
