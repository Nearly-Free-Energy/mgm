-- #310: fn_set_invoice_logo(_community_id, _path) makes _path the
-- community's invoice logo, communities.invoice_config ->
-- branding.logo_storage_path, in one UPDATE that changes that key alone.
--
-- POST /api/communities/[id]/invoice-logo calls it after storing the image.
-- The route used to read invoice_config and write the whole document back
-- under a compare-and-set, which a long configuration could not compare in
-- full (the API gateway's URL limit), so a settings save landing between
-- the read and the write could be overwritten. Here the row is locked first
-- (SELECT ... FOR UPDATE) and the new value is built from the locked row: a
-- concurrent settings save either commits first, and the lock waits for it
-- and reads the row it wrote, or waits for this one and writes its own
-- document after it, as any two settings saves do.
--
-- - _path must name an object in the community's own folder of the
--   invoice-logos bucket, as the route names it: '<community id>/<sha256 of
--   the bytes, 64 lowercase hex>.png' or '.jpg'. Anything else raises 22023,
--   so a caller of the function through the database API can set only a path
--   in its own community's folder. If the route names objects another way,
--   or accepts another image type, change this pattern with it in a new
--   migration.
-- - Answers true when it wrote, false when _path is already the logo, in
--   which case it writes nothing (the route's "already the invoice logo").
-- - A branding section that is missing, or is not an object, is replaced by
--   one holding the logo path alone; an invoice_config that is not an object
--   is replaced by {"branding": {...}}. That is what the route did before.
--   jsonb_set with create_missing creates only the last key of a path, so
--   branding is built first.
-- - A NULL community or path raises 22004.
-- - No row the caller may update: raises 42501, before deciding whether the
--   path is already the logo. The lock is what decides it: under row-level
--   security, SELECT ... FOR UPDATE returns only a row that passes the
--   table's UPDATE policies as well as its SELECT policies, so a community
--   the caller may read but not update, or cannot reach, or that does not
--   exist, is refused rather than answered "already the logo". The UPDATE
--   that follows checks its own row count too.
--
-- SECURITY INVOKER: the caller's own row-level security on communities
-- ("Authorized users can access communities", user_can_access_org) decides,
-- exactly as it did for the route's own UPDATE, and so does the
-- community-management trigger (trg_mgm_require_community_plugin_enabled_
-- communities, 42501 while that plugin is off), which fires only when the
-- function writes. No other trigger on communities fires on UPDATE (the
-- retention trigger is BEFORE DELETE). If communities gains a trigger or
-- policy that treats an UPDATE of invoice_config differently, revisit this.
--
-- The grants follow the SECURITY DEFINER convention although it is an
-- invoker function: nothing gains from anon running it, and revoking from
-- PUBLIC keeps the assistant's role (mgm_agent, #274) out.
--
-- The invoice-logos bucket takes PNG and JPEG only from now on, the types
-- the route accepts (it reads the type from the file's bytes). Objects
-- already stored of another type stay, and invoices that name one still
-- render as before; only new uploads of it are refused.

CREATE OR REPLACE FUNCTION public.fn_set_invoice_logo(_community_id UUID, _path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_config JSONB;
  v_changed INTEGER;
BEGIN
  IF _community_id IS NULL OR _path IS NULL THEN
    RAISE EXCEPTION 'fn_set_invoice_logo: community and path are required'
      USING ERRCODE = '22004';
  END IF;

  IF _path !~ ('^' || _community_id::text || '/[0-9a-f]{64}\.(png|jpg)$') THEN
    RAISE EXCEPTION 'fn_set_invoice_logo: the path must name an image in the community''s own folder'
      USING ERRCODE = '22023';
  END IF;

  SELECT c.invoice_config INTO v_config
  FROM communities c
  WHERE c.id = _community_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'community not found'
      USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(v_config -> 'branding') = 'object'
    AND v_config -> 'branding' -> 'logo_storage_path' = to_jsonb(_path) THEN
    RETURN false;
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
  WHERE c.id = _community_id;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed = 0 THEN
    RAISE EXCEPTION 'community not found'
      USING ERRCODE = '42501';
  END IF;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_set_invoice_logo(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_invoice_logo(UUID, TEXT) TO authenticated, service_role;

UPDATE storage.buckets
SET allowed_mime_types = ARRAY['image/png', 'image/jpeg']::text[]
WHERE id = 'invoice-logos';
