-- The site checks plugin's photos (RFC #525, ADR-013 decision 7;
-- docs/site-checks.md slice 2).
--
-- A result may carry photos. The image is shrunk in the browser (longest
-- side 1600 px) and sent to POST /api/checks/results/<id>/photos, which
-- stores it in a private bucket with the person's own session and then
-- records it here. Photos are read through short-lived signed links, and are
-- never sent to a model provider (ADR-007).
--
--  1. The bucket `site-check-photos`: private, JPEG, PNG or WebP, at most
--     3 MiB an object. One folder per organization:
--     `{org_id}/{run_id}/{result_id}/{photo id}.{ext}`.
--
--  2. storage.objects policies for it. SELECT for staff of the organization
--     the first folder names; INSERT for the same, only while the plugin is
--     on for that organization, and only at the shape a photo is recorded
--     at (`{org}/{run}/{result}/{uuid}.{jpg|png|webp}`, the run that
--     organization's and in progress, the result that run's), so a direct
--     upload with a person's token is held to the same gate and the same
--     place as the route. No UPDATE policy, and DELETE
--     only of an object its uploader stored that no photo row names (after
--     the table, below): nobody replaces or removes a recorded photo through
--     the API. A photo's row goes with its result when the run or microgrid
--     is deleted; its object is then removed by an operator
--     (docs/plugins/site-checks.md).
--
--  3. check_photos: one row per stored photo of a result. Read by staff;
--     written only by fn_site_checks_add_photo, which checks the caller,
--     the organization, the plugin, that the run is in progress and that
--     the object is stored in the result's own folder. The type and size it
--     records are the stored object's, as Storage measured them, never the
--     caller's word.
--
-- Rules a later migration must keep, or revisit here:
--   * The first folder of every object is its organization's id, so the
--     policies key on it, as the invoice-logos policies key on a community
--     (00033). The comparison is on text (org.id::text = folder), so a
--     name whose first folder is not a uuid matches no organization rather
--     than failing a cast.
--   * fn_site_checks_add_photo reads storage.objects as its owner, to see
--     that the object it records exists. If photos move to another store,
--     revisit that check.

-- ── 1. The bucket ───────────────────────────────────────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'site-check-photos',
  'site-check-photos',
  false,
  3145728,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO NOTHING;

-- ── 2. Its policies ─────────────────────────────────────────────────────

DROP POLICY IF EXISTS "site_check_photos_select" ON storage.objects;
CREATE POLICY "site_check_photos_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'site-check-photos'
    AND EXISTS (
      SELECT 1 FROM public.organizations AS org
      WHERE org.id::text = (storage.foldername(storage.objects.name))[1]
        AND public.user_can_access_org(org.id)
    )
  );

-- The shape is checked on text before any lookup, so a name that is not
-- four parts of uuids ending in a known extension matches nothing. The run
-- and result are read under the uploader's own row-level security.
DROP POLICY IF EXISTS "site_check_photos_insert" ON storage.objects;
CREATE POLICY "site_check_photos_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'site-check-photos'
    AND storage.objects.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)$'
    AND EXISTS (
      SELECT 1
      FROM public.organizations AS org
      JOIN public.check_runs AS run
        ON run.org_id = org.id
       AND run.id::text = (storage.foldername(storage.objects.name))[2]
       AND run.status = 'in_progress'
      JOIN public.check_results AS res
        ON res.run_id = run.id
       AND res.id::text = (storage.foldername(storage.objects.name))[3]
      WHERE org.id::text = (storage.foldername(storage.objects.name))[1]
        AND public.user_can_access_org(org.id)
        AND public.mgm_plugin_enabled_for_org(org.id, 'site-checks')
    )
  );

-- ── 3. The photos of a result ───────────────────────────────────────────

CREATE TABLE public.check_photos (
  id UUID PRIMARY KEY,
  result_id UUID NOT NULL,
  org_id UUID NOT NULL,
  storage_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER NULL,
  height INTEGER NULL,
  taken_at TIMESTAMPTZ NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  added_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT check_photos_result FOREIGN KEY (result_id, org_id)
    REFERENCES public.check_results(id, org_id) ON DELETE CASCADE,
  CONSTRAINT check_photos_path_once UNIQUE (storage_path),
  CONSTRAINT check_photos_content_type_known CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT check_photos_bytes_bounded CHECK (bytes BETWEEN 1 AND 3145728),
  CONSTRAINT check_photos_size_bounded CHECK (
    (width IS NULL OR width BETWEEN 1 AND 10000) AND (height IS NULL OR height BETWEEN 1 AND 10000)
  )
);

COMMENT ON TABLE public.check_photos IS
  'The photos of a site check result, stored in the site-check-photos bucket. Read by staff of the organization; written only by fn_site_checks_add_photo.';

CREATE INDEX check_photos_result_idx ON public.check_photos (result_id, added_at);

ALTER TABLE public.check_photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can read their organization's check photos"
  ON public.check_photos FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

REVOKE ALL ON public.check_photos FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.check_photos TO authenticated, service_role;

-- The DELETE policy for the one object nothing records: the photo route
-- stores an object and then records it, and when the record is refused
-- (the run was submitted, the line has 20 photos) it removes what it
-- stored. So a person may remove an object they uploaded themselves
-- (owner) while no check_photos row names it, and only in a folder of an
-- organization they still have access to: the NOT EXISTS reads under their
-- own row-level security on check_photos, which shows them every photo of
-- that organization and none of another's, so the folder condition keeps a
-- former member from passing it on a recorded photo. A recorded photo is
-- never removed through the API.
DROP POLICY IF EXISTS "site_check_photos_delete_unrecorded" ON storage.objects;
CREATE POLICY "site_check_photos_delete_unrecorded" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'site-check-photos'
    AND owner = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.organizations AS org
      WHERE org.id::text = (storage.foldername(storage.objects.name))[1]
        AND public.user_can_access_org(org.id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.check_photos AS photo
      WHERE photo.storage_path = storage.objects.name
    )
  );

-- Records a photo the route has stored. The object must be in the result's
-- own folder, named by the photo's id, and stored already. Recording the
-- same photo id again answers the row as it is and writes nothing.
--
-- Refusals: site_checks_forbidden for a result the caller cannot read; after
-- the common checks of 20261221100000:
--   site_checks_run_closed       55000  the run is no longer in progress
--   site_checks_invalid_photo    22023  the path is not the result's folder
--                                       and the photo's id, or the stored
--                                       object's type or size, or the
--                                       dimensions, are out of bounds
--
-- _content_type and _bytes are what the caller says it stored; the row
-- takes the stored object's own type and size from storage.objects
-- (metadata mimetype and size, set by Storage on upload), and refuses an
-- object whose type does not match the path's extension.
--   site_checks_photo_missing    22023  no such object is stored
--   site_checks_photo_limit      54000  the result has 20 photos already
CREATE FUNCTION public.fn_site_checks_add_photo(
  _result_id UUID,
  _photo_id UUID,
  _storage_path TEXT,
  _content_type TEXT,
  _bytes INTEGER,
  _width INTEGER DEFAULT NULL,
  _height INTEGER DEFAULT NULL,
  _taken_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS public.check_photos
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result public.check_results%ROWTYPE;
  v_status TEXT;
  v_ext    TEXT;
  v_type   TEXT;
  v_bytes  BIGINT;
  v_row    public.check_photos%ROWTYPE;
BEGIN
  SELECT * INTO v_result FROM check_results WHERE id = _result_id;
  PERFORM fn_site_checks_require_staff(v_result.org_id);

  SELECT * INTO v_row FROM check_photos WHERE id = _photo_id AND result_id = _result_id;
  IF FOUND THEN
    RETURN v_row;
  END IF;

  SELECT status INTO v_status FROM check_runs WHERE id = v_result.run_id FOR SHARE;
  IF v_status <> 'in_progress' THEN
    RAISE EXCEPTION 'site_checks_run_closed: the run is no longer in progress'
      USING ERRCODE = '55000', DETAIL = 'site_checks_run_closed';
  END IF;

  v_ext := CASE _content_type WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' END;
  IF v_ext IS NULL
     OR _photo_id IS NULL
     OR _storage_path IS DISTINCT FROM format('%s/%s/%s/%s.%s', v_result.org_id, v_result.run_id, v_result.id, _photo_id, v_ext)
     OR (_width IS NOT NULL AND _width NOT BETWEEN 1 AND 10000)
     OR (_height IS NOT NULL AND _height NOT BETWEEN 1 AND 10000) THEN
    RAISE EXCEPTION 'site_checks_invalid_photo: the photo is not in its result''s folder, or its type, size or dimensions are out of bounds'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_photo';
  END IF;

  SELECT o.metadata ->> 'mimetype',
         CASE WHEN (o.metadata ->> 'size') ~ '^[0-9]{1,12}$' THEN (o.metadata ->> 'size')::BIGINT END
    INTO v_type, v_bytes
    FROM storage.objects AS o
   WHERE o.bucket_id = 'site-check-photos' AND o.name = _storage_path;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'site_checks_photo_missing: the photo is not stored'
      USING ERRCODE = '22023', DETAIL = 'site_checks_photo_missing';
  END IF;
  -- The stored object's own type and size: they must be the path's type
  -- and within the bucket's cap.
  IF v_type IS DISTINCT FROM _content_type OR v_bytes IS NULL OR v_bytes NOT BETWEEN 1 AND 3145728 THEN
    RAISE EXCEPTION 'site_checks_invalid_photo: the stored photo''s type or size is not one a photo may have'
      USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_photo';
  END IF;

  -- The result is locked, so two photos added at once are counted in turn.
  PERFORM 1 FROM check_results WHERE id = _result_id FOR UPDATE;
  IF (SELECT count(*) FROM check_photos WHERE result_id = _result_id) >= 20 THEN
    RAISE EXCEPTION 'site_checks_photo_limit: a line takes at most 20 photos'
      USING ERRCODE = '54000', DETAIL = 'site_checks_photo_limit';
  END IF;

  -- The same photo recorded twice at once: the second answers the first's
  -- row. A photo id already used by another result is refused.
  BEGIN
    INSERT INTO check_photos (id, result_id, org_id, storage_path, content_type, bytes, width, height, taken_at, added_by)
    VALUES (_photo_id, _result_id, v_result.org_id, _storage_path, v_type, v_bytes::INTEGER, _width, _height, _taken_at, auth.uid())
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_row FROM check_photos WHERE id = _photo_id AND result_id = _result_id AND storage_path = _storage_path;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'site_checks_invalid_photo: that photo id is already used'
        USING ERRCODE = '22023', DETAIL = 'site_checks_invalid_photo';
    END IF;
  END;
  RETURN v_row;
END;
$$;

-- Decides its caller by auth.uid(), which the service role does not carry,
-- so it is granted to authenticated alone, like the operations functions.
REVOKE EXECUTE ON FUNCTION public.fn_site_checks_add_photo(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_site_checks_add_photo(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ) TO authenticated;
