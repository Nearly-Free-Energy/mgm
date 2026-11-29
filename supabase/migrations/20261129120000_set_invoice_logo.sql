-- #310: fn_set_invoice_logo(_community_id, _path) makes _path the
-- community's invoice logo, communities.invoice_config ->
-- branding.logo_storage_path, in one UPDATE that changes that key alone.
--
-- POST /api/communities/[id]/invoice-logo calls it after storing the image.
-- The route used to read invoice_config and write the whole document back
-- under a compare-and-set, which a long configuration could not compare in
-- full (the API gateway's URL limit), so a settings save landing between
-- the read and the write could be overwritten. Here the new value is built
-- from the row the UPDATE itself locks: a concurrent settings save either
-- commits first, and this UPDATE re-reads the row it wrote and keeps it, or
-- waits for this one and writes its own document after it, as any two
-- settings saves do.
--
-- - Answers true when it wrote, false when _path is already the logo, in
--   which case it writes nothing (the route's "already the invoice logo").
-- - A branding section that is missing, or is not an object, is replaced by
--   one holding the logo path alone; an invoice_config that is not an object
--   is replaced by {"branding": {...}}. That is what the route did before.
--   jsonb_set with create_missing creates only the last key of a path, so
--   branding is built first.
-- - A NULL community or path raises 22004.
-- - No row the caller may see: raises 42501, so a community the caller
--   cannot reach (or that does not exist) is refused rather than answered
--   "already the logo".
--
-- SECURITY INVOKER: the caller's own row-level security on communities
-- ("Authorized users can access communities", user_can_access_org) decides,
-- exactly as it did for the route's own UPDATE, and so does the
-- community-management trigger (trg_mgm_require_community_plugin_enabled_
-- communities, 42501 while that plugin is off), which fires only when the
-- function writes. No other trigger on communities fires on UPDATE (the
-- retention trigger is BEFORE DELETE). If communities gains a trigger or
-- policy that treats an UPDATE of invoice_config differently, revisit this.
-- It does not validate _path: the route builds it, and InvoiceConfigSchema
-- is the settings save's check, not the database's.
--
-- The grants follow the SECURITY DEFINER convention although it is an
-- invoker function: nothing gains from anon running it, and revoking from
-- PUBLIC keeps the assistant's role (mgm_agent, #274) out.

CREATE OR REPLACE FUNCTION public.fn_set_invoice_logo(_community_id UUID, _path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_changed INTEGER;
BEGIN
  IF _community_id IS NULL OR _path IS NULL THEN
    RAISE EXCEPTION 'fn_set_invoice_logo: community and path are required'
      USING ERRCODE = '22004';
  END IF;

  UPDATE communities c
  SET invoice_config = jsonb_set(
    CASE WHEN jsonb_typeof(c.invoice_config) = 'object' THEN c.invoice_config ELSE '{}'::jsonb END,
    '{branding}',
    CASE WHEN jsonb_typeof(c.invoice_config -> 'branding') = 'object'
      THEN c.invoice_config -> 'branding'
      ELSE '{}'::jsonb
    END || jsonb_build_object('logo_storage_path', _path),
    true
  )
  WHERE c.id = _community_id
    AND (jsonb_typeof(c.invoice_config -> 'branding') IS DISTINCT FROM 'object'
      OR c.invoice_config -> 'branding' -> 'logo_storage_path' IS DISTINCT FROM to_jsonb(_path));
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed > 0 THEN
    RETURN true;
  END IF;

  PERFORM 1 FROM communities WHERE id = _community_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'community not found'
      USING ERRCODE = '42501';
  END IF;
  RETURN false;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_set_invoice_logo(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_invoice_logo(UUID, TEXT) TO authenticated, service_role;
