-- Re-creates the objects MGM's migrations attach to tables in schemas that
-- Supabase manages (auth, storage), and MGM's one grant of a role to a role
-- Supabase manages. A logical restore loses them: the Supabase CLI's schema
-- dump leaves those schemas out, pg_dump writes a table's triggers and
-- policies only together with the table, and roles.sql comments out every
-- grant to a role Supabase manages (filter_roles in
-- scripts/backup/export-database.sh). Restoring the migration history
-- afterwards marks the defining migrations as applied, so nothing would
-- bring them back.
--
-- Run it after data.sql, in the same transaction, from a checkout of the MGM
-- release being restored (docs/runbooks/backup-and-restore.md, the logical
-- restore's "Restore the database" step). It is idempotent: each object is
-- dropped if it exists, then created. It does not open or commit a
-- transaction of its own.
--
-- Each statement is copied from the newest migration that defines the object.
-- scripts/tests/test_restore_managed_schema_objects.py compares this file with
-- supabase/migrations and fails when a migration adds, changes or drops such
-- a trigger or policy, or touches a Supabase-managed table in another way the
-- test does not model; update this file and the runbook when it does.

SET search_path = public, pg_temp;

-- From supabase/migrations/20261114230100_converge_production.sql
DROP TRIGGER IF EXISTS trg_create_profile_on_auth_user ON auth.users;
CREATE TRIGGER trg_create_profile_on_auth_user
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_create_profile_on_auth_user();

-- From supabase/migrations/00064_mgm_release3_pilot_billing_bridge.sql
DROP POLICY IF EXISTS "invoice_logos_select" ON storage.objects;
CREATE POLICY "invoice_logos_select" ON storage.objects
  FOR SELECT
  USING (
    bucket_id = 'invoice-logos'
    AND EXISTS (
      SELECT 1 FROM communities AS comm
      WHERE comm.id::text = (storage.foldername(storage.objects.name))[1]
        AND user_can_access_org(comm.org_id)
    )
  );

DROP POLICY IF EXISTS "invoice_logos_insert" ON storage.objects;
CREATE POLICY "invoice_logos_insert" ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'invoice-logos'
    AND EXISTS (
      SELECT 1 FROM communities AS comm
      WHERE comm.id::text = (storage.foldername(storage.objects.name))[1]
        AND user_can_access_org(comm.org_id)
    )
  );

DROP POLICY IF EXISTS "invoice_logos_update" ON storage.objects;
CREATE POLICY "invoice_logos_update" ON storage.objects
  FOR UPDATE
  USING (
    bucket_id = 'invoice-logos'
    AND EXISTS (
      SELECT 1 FROM communities AS comm
      WHERE comm.id::text = (storage.foldername(storage.objects.name))[1]
        AND user_can_access_org(comm.org_id)
    )
  )
  WITH CHECK (
    bucket_id = 'invoice-logos'
    AND EXISTS (
      SELECT 1 FROM communities AS comm
      WHERE comm.id::text = (storage.foldername(storage.objects.name))[1]
        AND user_can_access_org(comm.org_id)
    )
  );

DROP POLICY IF EXISTS "invoice_logos_delete" ON storage.objects;
CREATE POLICY "invoice_logos_delete" ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'invoice-logos'
    AND EXISTS (
      SELECT 1 FROM communities AS comm
      WHERE comm.id::text = (storage.foldername(storage.objects.name))[1]
        AND user_can_access_org(comm.org_id)
    )
  );

-- From supabase/migrations/20261221110000_site_checks_photos.sql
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

-- From supabase/migrations/20261126160000_mgm_agent_role.sql. roles.sql
-- creates mgm_agent, and schema.sql its grants and policy, but without this
-- PostgREST cannot switch an agent client's token to it. A grant that is
-- already there is left as it is. An export from a database that never ran
-- 20261126160000 has no such role, since migrations are pushed apart from
-- releases, so the grant is skipped there rather than stopping the restore;
-- schema.sql would already have failed had it granted the missing role
-- anything. (One line: a BEGIN that starts a line reads as transaction
-- control to scripts/tests/test_restore_managed_schema_objects.py.)
DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mgm_agent') THEN GRANT mgm_agent TO authenticator; END IF; END $$;

RESET search_path;
