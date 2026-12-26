-- Notifying's plugin and records (#468, NTF 1; RFC #454 § 3.2, § 3.3, § 4.5
-- to § 4.7, § 5.3, § 5.4, decisions 1, 2, 7 and 8; ADR-011 decisions 1, 2, 7
-- and 8).
--
--  1. What this adds: 'notifying' joins the plugin names and the plugins
--     that are off without a state row (section 1); three tables,
--     public.notifying_subscriptions (who is told), public.notifying_notices
--     (the outbox: one row per event a producer hands over) and
--     public.notifying_deliveries (one row per notice and subscription);
--     their guard triggers; the recipient re-check
--     fn_notifying_recipient_is_staff; the person-facing functions
--     fn_notifying_subscribe, fn_notifying_unsubscribe, fn_notifying_health
--     and fn_notifying_source_counts; and fn_notifying_enqueue, the
--     producer's hand-over. Nothing else: the notifying-deliver worker, its
--     claim, settle, retries and retention pass are NTF 2 (#469); the page,
--     the watcher, the actions and the test send are NTF 3 (#470).
--
--  2. No topic yet. The topic CHECKs on notifying_subscriptions and
--     notifying_notices (notifying_subscriptions_topic_known,
--     notifying_notices_topic_known) list the topics the runtime root
--     registers in noticeTopics (src/lib/notifying/topics.ts), and none is
--     registered yet, so both list none and refuse every row; no delivery
--     can exist without a notice. A producer's migration re-issues both
--     CHECKs with its topic added, in the same commit as the topic's
--     registration (MON 5, #472, adds 'monitoring.incident').
--     src/lib/notifying/__tests__/registries.test.ts builds the root and
--     fails while the registered topics and the newest migration's two lists
--     differ. The channel CHECKs on notifying_subscriptions and
--     notifying_deliveries are the same kind of mirror, of noticeChannels,
--     and list 'email'. Each list is written ARRAY[...]::TEXT[] so that it
--     may be empty; that test parses that shape.
--
--  3. Who reads what. notifying_subscriptions has one FOR SELECT ... TO
--     authenticated policy: a person reads their own rows (user_id =
--     auth.uid()) and no one else's, so nobody's subscription, and with it
--     their address, is shown to another person (RFC § 4.5). The count of
--     subscribers per topic comes from fn_notifying_health. notifying_notices
--     and notifying_deliveries have row security on and no policy. No policy
--     or grant for anon, tenants (the policy names only a person's own rows,
--     and a tenant-only person cannot subscribe) or mgm_agent: a grant to
--     mgm_agent comes with the pull request that needs it (ADR-008 decision
--     7), and none does. No helper body changes; user_can_access_org is
--     called, not edited.
--
--  4. Privileges. Every table privilege is revoked from PUBLIC, anon,
--     authenticated and service_role on all three tables; authenticated gets
--     SELECT on notifying_subscriptions back, under its policy. No API role
--     writes any of them: subscriptions change through
--     fn_notifying_subscribe and fn_notifying_unsubscribe, notices and
--     deliveries are written by fn_notifying_enqueue and (NTF 2) the claim,
--     settle and retention functions, each SECURITY DEFINER and writing as
--     the owner. The billing triggers and audit functions trust every role
--     but authenticated and anon (RFC #398 § 3), so never grant a write here
--     to another role either. A later GRANT ... ON ALL TABLES IN SCHEMA
--     public would give the writes back; if one is ever written, revoke them
--     on these three tables again in the same migration.
--     notifying_records.test.ts pins the privileges.
--
--  5. The person-facing functions (fn_notifying_subscribe,
--     fn_notifying_unsubscribe, fn_notifying_health,
--     fn_notifying_source_counts) decide their caller by auth.uid(), which
--     the service role does not carry, so, as the operations functions do,
--     they REVOKE EXECUTE ... FROM PUBLIC, anon, service_role and grant
--     authenticated alone (RFC § 4.4, ADR-011 "Person-facing functions";
--     CLAUDE.md lists that exception, MON 8 adds these names to it). Order
--     of checks: a signed-in caller (notifying_unauthenticated), the
--     arguments (notifying_arguments), user_can_access_org for the caller
--     (notifying_forbidden), then, for the two writes only,
--     mgm_plugin_enabled_for_org(org, 'notifying') (notifying_disabled).
--     A caller without access is refused before the plugin is asked, so it
--     learns nothing about the organization (the 20261126190000 order).
--     Reads ask no plugin: counts stay readable while Notifying is off, as
--     stored investigations do. Each refusal raises with its code as DETAIL.
--
--  6. fn_notifying_enqueue is executable by NO role (REVOKE from PUBLIC,
--     anon, authenticated and service_role, and no GRANT; RFC § 5.3, answered
--     on #454 on 9 December 2026). Its only caller will be MON 5's
--     fn_monitoring_apply, a definer function owned by postgres, which calls
--     it as the owner in the same transaction as an incident's transition,
--     so the service role cannot call it directly. It still refuses a call
--     that does not name a worker holding a live lease (an open run of
--     mgm_worker_runs whose lease_expires_at is after now(), 20261208120000
--     item 10), whose job's plugin (fn_worker_job_spec) is not the topic's
--     producer, or, for an organization worker, that names another
--     organization. The topic's producer is the plugin whose alias is the
--     topic's namespace; SQL knows the job's plugin by name, so the check
--     compares the namespace with the plugin's name, which holds for every
--     producer whose alias is its name (Monitoring's is). A producer whose
--     alias differs from its name is refused here, which fails closed;
--     registries.test.ts fails for such a topic until this check maps it.
--     When Notifying is off for the organization it answers 'skipped' and
--     writes nothing, rather than raising, so turning Notifying off never
--     rolls an incident back (RFC § 5.3). A repeated dedupe key returns the
--     notice already stored, as 'existing', and inserts no delivery. A topic
--     the CHECK does not list is refused only while Notifying is on, since
--     an organization with it off gets 'skipped' before the insert; the
--     route has parsed each notice against its topic's shape before calling
--     fn_monitoring_apply (RFC § 5.3), so that does not reach the outbox.
--
--  7. Fan-out at hand-over (RFC § 4.7): one delivery for each subscription of
--     that organization and topic whose minimum severity the notice meets.
--     Whether each recipient may still receive it is decided at send time
--     (NTF 2's claim re-checks it with fn_notifying_recipient_is_staff and
--     settles a refused one 'dropped').
--
--  8. fn_notifying_recipient_is_staff(_user_id, _org_id) is the staff
--     audience's re-check (RFC § 4.5): a super_admin row, or an org_manager
--     row with scope_type 'org' and scope_id the organization. That is the
--     test user_can_access_org makes for its caller (is_super_admin() OR that
--     org_manager row, both through auth.uid()), made here for another
--     person, since a send runs with no auth.uid(). If user_can_access_org's
--     or is_super_admin's meaning ever changes, change this with it:
--     notifying_records.test.ts checks, for each fixture user (super admin,
--     manager of this organization and of another, tenant-only, no role),
--     that the two agree. It is SECURITY INVOKER and executable by no API
--     role; its callers are definer functions (fn_notifying_health here, the
--     claim in NTF 2), which run it as the owner.
--
--  9. Guards (SECURITY INVOKER, exempting no role, EXECUTE revoked from
--     every API role, plain BEFORE UPDATE comparing each column literally
--     with IS DISTINCT FROM; the 20261126190000 item 16 reasoning): a
--     subscription's person, organization, topic, channel and creation are
--     fixed, so only its minimum severity and updated_at change; a notice
--     never changes; a delivery's notice, organization, channel and creation
--     are fixed, its subscription may only become NULL (ON DELETE SET NULL
--     when the subscription goes), it leaves 'pending' once and never comes
--     back, and a settled delivery changes no further. notifying_records.test.ts
--     pins each table's columns and checks that each guard's body compares
--     every one, so a column added to a table but not to its guard fails it.
--
-- 10. Keys that hold whoever writes: a delivery's notice and organization
--     are one foreign key to the notice's (id, org_id), so a delivery cannot
--     name another organization's notice; its subscription, organization
--     and channel are one foreign key to the subscription's (id, org_id,
--     channel), ON DELETE SET NULL (subscription_id) (Postgres 15+), so it
--     cannot name another organization's or channel's subscription, and a
--     deleted subscription leaves the delivery with no subscription, which
--     NTF 2's claim settles 'dropped' (RFC § 4.7).
--
-- 11. Users and organizations: a subscription goes with its person (ON
--     DELETE CASCADE on user_id) and its deliveries keep their record with
--     no subscription. Deleting an organization deletes its subscriptions,
--     notices and deliveries by ON DELETE CASCADE, which runs as the tables'
--     owner. A notice records no person (RFC § 5.4).
--
-- 12. Realtime: no table here joins supabase_realtime (agent_role.test.ts
--     fails if one does) until what mgm_agent may receive is decided (#268).
--
-- 13. Restore: the replica-mode load of data.sql fires no trigger, so the
--     guards do not refuse restored rows; CHECK constraints still apply.
--
-- 14. Running release: the release before this one bundles no Notifying
--     plugin and never asks about it. Until this file runs,
--     mgm_plugin_enabled_for_org answers TRUE for a name it does not list,
--     so nothing may rely on Notifying being off before it: the release that
--     bundles the plugin ships with this migration. No row exists until a
--     topic does, so no cutover.
--
-- 15. Rollback:
--       DROP FUNCTION IF EXISTS public.fn_notifying_enqueue(UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB, JSONB);
--       DROP FUNCTION IF EXISTS public.fn_notifying_source_counts(UUID, TEXT, UUID);
--       DROP FUNCTION IF EXISTS public.fn_notifying_health(UUID);
--       DROP FUNCTION IF EXISTS public.fn_notifying_unsubscribe(UUID, TEXT, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_notifying_subscribe(UUID, TEXT, TEXT, TEXT);
--       DROP FUNCTION IF EXISTS public.fn_notifying_recipient_is_staff(UUID, UUID);
--       DROP TABLE IF EXISTS public.notifying_deliveries, public.notifying_notices, public.notifying_subscriptions;
--       DROP FUNCTION IF EXISTS public.fn_notifying_subscriptions_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_notifying_notices_guard_update();
--       DROP FUNCTION IF EXISTS public.fn_notifying_deliveries_guard_update();
--     then re-issue the plugin lists of 20261129100000 without
--     'notifying', and remove the Notifying entry from
--     src/lib/plugins/bundled.ts.
--
-- Idempotent: CREATE ... IF NOT EXISTS, DROP ... IF EXISTS, CREATE OR
-- REPLACE and DROP POLICY IF EXISTS before each CREATE POLICY, so a re-run
-- converges on the same state.

-- ── 1. The plugin name, off without a row ───────────────────────────────
--
-- The CHECKs and fn_mgm_set_plugin_enabled of 20261129100000 (their latest
-- definition) with 'notifying' added; fn_mgm_set_plugin_enabled keeps its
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
      'notifying'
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
      'notifying'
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

  IF _plugin_name NOT IN ('organization-directory', 'community-management', 'metering', 'billing', 'payments', 'pesapal', 'tenant-app', 'operations', 'assistant', 'notifying') THEN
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

-- The SECURITY DEFINER convention (CLAUDE.md), as in 20261129100000.
REVOKE EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_mgm_set_plugin_enabled(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- The function of 20261129100000 with 'notifying' added to the NOT IN list:
-- Notifying makes MGM send mail in an organization's name on a schedule, so
-- a missing row must not do that for every organization (RFC § 3.3). The
-- names in that list must be exactly the catalog's plugins with
-- `defaultEnabled: false` in src/lib/plugins/bundled.ts, today tenant-app,
-- operations, assistant and notifying. The newest migration that re-issues
-- this function wins, so a later one that adds a default-off plugin (MON 4
-- adds monitoring) must carry these four names too. It still answers any
-- signed-in caller about any organization, with no access check, as
-- 20261118140000 § 2 sets out; CREATE OR REPLACE keeps the EXECUTE
-- 20261126160000 gives mgm_agent.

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
    _plugin_name NOT IN ('tenant-app', 'operations', 'assistant', 'notifying')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) TO authenticated, service_role;

COMMENT ON FUNCTION public.mgm_plugin_enabled_for_org(UUID, TEXT) IS
  'Whether a plugin is on for an organization; a missing row answers the plugin''s default (tenant-app, operations, assistant and notifying off, every other plugin on). Answers any signed-in caller about any organization id, with no access check: tenant-only accounts, which hold no organization access, are among its callers (composeTenantApp asks it with a tenant''s own token). It discloses only that organization''s plugin on/off state, for an id the caller already has, and is not an access check. If an access check is added, let a tenant through for their own unit''s organization first, or every tenant is refused.';

-- ── 2. public.notifying_subscriptions ───────────────────────────────────
-- RFC § 4.5: per person, per organization, per topic and channel, with a
-- minimum severity on the one ladder signals and mail share (info < warn <
-- critical). A person subscribes themself (fn_notifying_subscribe). The
-- (id, org_id, channel) key is the target of the deliveries' foreign key
-- (header item 10).

CREATE TABLE IF NOT EXISTS public.notifying_subscriptions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id            UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  topic             TEXT NOT NULL,
  channel           TEXT NOT NULL,
  minimum_severity  TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT notifying_subscriptions_person_topic_key UNIQUE (user_id, org_id, topic, channel),
  CONSTRAINT notifying_subscriptions_id_org_channel_key UNIQUE (id, org_id, channel),
  -- Header item 2: the topics noticeTopics registers. None yet.
  CONSTRAINT notifying_subscriptions_topic_known CHECK (topic = ANY (ARRAY[]::TEXT[])),
  -- Header item 2: the channels noticeChannels registers.
  CONSTRAINT notifying_subscriptions_channel_known CHECK (channel = ANY (ARRAY['email']::TEXT[])),
  CONSTRAINT notifying_subscriptions_minimum_severity_known CHECK (minimum_severity IN ('info', 'warn', 'critical')),
  CONSTRAINT notifying_subscriptions_updated_after_created CHECK (updated_at >= created_at)
);

-- Fan-out at hand-over reads an organization's subscriptions to one topic.
CREATE INDEX IF NOT EXISTS notifying_subscriptions_org_topic_idx ON public.notifying_subscriptions (org_id, topic);

-- ── 3. public.notifying_notices ─────────────────────────────────────────
-- RFC § 4.7: one row per event a producer hands over. source_id is the
-- producer's record (an incident, MON 5), not a foreign key, since Notifying
-- knows no producer's tables (RFC § 3.3). facts are numbers and codes and
-- labels the few display names a topic declares (RFC § 4.6); their shapes
-- are the topic's, parsed by the producer's route before the hand-over and
-- by Notifying at send time, so the database holds them to an object and a
-- size only. The (id, org_id) key is the target of the deliveries' foreign
-- key (header item 10).

CREATE TABLE IF NOT EXISTS public.notifying_notices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  topic       TEXT NOT NULL,
  event       TEXT NOT NULL,
  severity    TEXT NOT NULL,
  source_id   UUID NOT NULL,
  dedupe_key  TEXT NOT NULL,
  facts       JSONB NOT NULL,
  labels      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT notifying_notices_dedupe_key UNIQUE (org_id, topic, dedupe_key),
  CONSTRAINT notifying_notices_id_org_key UNIQUE (id, org_id),
  -- Header item 2: the topics noticeTopics registers. None yet.
  CONSTRAINT notifying_notices_topic_known CHECK (topic = ANY (ARRAY[]::TEXT[])),
  CONSTRAINT notifying_notices_event_shape CHECK (event ~ '^[a-z][a-z_]{0,31}$'),
  CONSTRAINT notifying_notices_severity_known CHECK (severity IN ('info', 'warn', 'critical')),
  CONSTRAINT notifying_notices_dedupe_key_shape CHECK (dedupe_key ~ '^[A-Za-z0-9:._-]{1,128}$'),
  CONSTRAINT notifying_notices_facts_is_object CHECK (jsonb_typeof(facts) = 'object'),
  CONSTRAINT notifying_notices_labels_is_object CHECK (jsonb_typeof(labels) = 'object'),
  -- fn_notifying_enqueue refuses past these first, with its own code.
  CONSTRAINT notifying_notices_facts_small CHECK (octet_length(facts::text) <= 2048),
  CONSTRAINT notifying_notices_labels_small CHECK (octet_length(labels::text) <= 2048)
);

-- fn_notifying_source_counts reads one source's notices.
CREATE INDEX IF NOT EXISTS notifying_notices_source_idx ON public.notifying_notices (org_id, topic, source_id);
-- NTF 2's retention pass reads notices oldest first.
CREATE INDEX IF NOT EXISTS notifying_notices_created_idx ON public.notifying_notices (created_at);

-- ── 4. public.notifying_deliveries ──────────────────────────────────────
-- RFC § 4.7: one row per notice and subscription. A delivery is 'pending'
-- until it is settled 'sent', 'failed' (for good, after its attempts) or
-- 'dropped' (its subscription gone, its recipient refused by the re-check,
-- or Notifying off), and settled_at records when. next_retry_at is when a
-- pending delivery is next due; lease_expires_at is the lease of a claim
-- (NTF 2) and only a pending delivery has one. last_error_code is a short
-- code (a channel's, or the reason a delivery was dropped), and a failed
-- delivery has one.

CREATE TABLE IF NOT EXISTS public.notifying_deliveries (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id         UUID NOT NULL,
  org_id            UUID NOT NULL,
  subscription_id   UUID NULL,
  channel           TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending',
  attempt_count     INTEGER NOT NULL DEFAULT 0,
  next_retry_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at  TIMESTAMPTZ NULL,
  last_error_code   TEXT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at        TIMESTAMPTZ NULL,

  -- Header item 10.
  CONSTRAINT notifying_deliveries_notice_fk
    FOREIGN KEY (notice_id, org_id)
    REFERENCES public.notifying_notices (id, org_id) ON DELETE CASCADE,
  CONSTRAINT notifying_deliveries_subscription_fk
    FOREIGN KEY (subscription_id, org_id, channel)
    REFERENCES public.notifying_subscriptions (id, org_id, channel) ON DELETE SET NULL (subscription_id),
  -- Its leading notice_id also serves the cascade from notices.
  CONSTRAINT notifying_deliveries_notice_subscription_key UNIQUE (notice_id, subscription_id),
  -- Header item 2: the channels noticeChannels registers.
  CONSTRAINT notifying_deliveries_channel_known CHECK (channel = ANY (ARRAY['email']::TEXT[])),
  CONSTRAINT notifying_deliveries_status_known CHECK (status IN ('pending', 'sent', 'failed', 'dropped')),
  CONSTRAINT notifying_deliveries_settled_when_not_pending CHECK ((status = 'pending') = (settled_at IS NULL)),
  CONSTRAINT notifying_deliveries_settled_after_created CHECK (settled_at IS NULL OR settled_at >= created_at),
  CONSTRAINT notifying_deliveries_lease_while_pending CHECK (status = 'pending' OR lease_expires_at IS NULL),
  CONSTRAINT notifying_deliveries_attempts_not_negative CHECK (attempt_count >= 0),
  CONSTRAINT notifying_deliveries_error_code_shape CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT notifying_deliveries_error_when_failed CHECK (status <> 'failed' OR last_error_code IS NOT NULL)
);

-- The ON DELETE SET NULL from subscriptions finds a subscription's deliveries.
CREATE INDEX IF NOT EXISTS notifying_deliveries_subscription_idx
  ON public.notifying_deliveries (subscription_id) WHERE subscription_id IS NOT NULL;
-- NTF 2's claim takes an organization's due deliveries.
CREATE INDEX IF NOT EXISTS notifying_deliveries_due_idx
  ON public.notifying_deliveries (org_id, next_retry_at) WHERE status = 'pending';
-- fn_notifying_health counts an organization's deliveries by status.
CREATE INDEX IF NOT EXISTS notifying_deliveries_org_status_idx
  ON public.notifying_deliveries (org_id, status, settled_at);

-- ── Privileges, row security, policies ──────────────────────────────────

ALTER TABLE public.notifying_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifying_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifying_deliveries ENABLE ROW LEVEL SECURITY;

-- Header item 4.
REVOKE ALL ON public.notifying_subscriptions, public.notifying_notices, public.notifying_deliveries
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.notifying_subscriptions TO authenticated;

-- Header item 3. A person's own rows, whatever their roles now: a manager
-- removed from the organization still reads the subscriptions they made,
-- which are never delivered (the re-check), and can no longer change them.
DROP POLICY IF EXISTS "People can read their own notice subscriptions" ON public.notifying_subscriptions;
CREATE POLICY "People can read their own notice subscriptions"
  ON public.notifying_subscriptions FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- ── Guard triggers ──────────────────────────────────────────────────────
-- Header item 9. Each refuses with SQLSTATE 55000, a message starting with
-- its code, and DETAIL the code. The columns are enumerated literally; a new
-- column on one of these tables goes into its guard in a new migration, and
-- into the column pin in notifying_records.test.ts, which fails until both
-- do.

CREATE OR REPLACE FUNCTION public.fn_notifying_subscriptions_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.topic IS DISTINCT FROM OLD.topic
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'notifying_subscription_immutable: a subscription''s person, organization, topic, channel and creation are fixed'
      USING ERRCODE = '55000', DETAIL = 'notifying_subscription_immutable';
  END IF;
  -- minimum_severity and updated_at may change.
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_notifying_notices_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.topic IS DISTINCT FROM OLD.topic
     OR NEW.event IS DISTINCT FROM OLD.event
     OR NEW.severity IS DISTINCT FROM OLD.severity
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.facts IS DISTINCT FROM OLD.facts
     OR NEW.labels IS DISTINCT FROM OLD.labels
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'notifying_notice_immutable: a notice never changes'
      USING ERRCODE = '55000', DETAIL = 'notifying_notice_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_notifying_deliveries_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Fixed at creation. subscription_id may only become NULL (ON DELETE SET
  -- NULL when its subscription goes).
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.notice_id IS DISTINCT FROM OLD.notice_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.subscription_id IS DISTINCT FROM OLD.subscription_id AND NEW.subscription_id IS NOT NULL) THEN
    RAISE EXCEPTION 'notifying_delivery_immutable: a delivery''s notice, organization, channel, subscription and creation are fixed'
      USING ERRCODE = '55000', DETAIL = 'notifying_delivery_immutable';
  END IF;

  -- A settled delivery changes no further, except to lose its subscription.
  IF OLD.status <> 'pending'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.attempt_count IS DISTINCT FROM OLD.attempt_count
          OR NEW.next_retry_at IS DISTINCT FROM OLD.next_retry_at
          OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at
          OR NEW.last_error_code IS DISTINCT FROM OLD.last_error_code
          OR NEW.settled_at IS DISTINCT FROM OLD.settled_at) THEN
    RAISE EXCEPTION 'notifying_delivery_settled: a settled delivery does not change'
      USING ERRCODE = '55000', DETAIL = 'notifying_delivery_settled';
  END IF;

  -- Attempts are only ever counted up.
  IF NEW.attempt_count < OLD.attempt_count THEN
    RAISE EXCEPTION 'notifying_delivery_attempts: a delivery''s attempts are only counted up'
      USING ERRCODE = '55000', DETAIL = 'notifying_delivery_attempts';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_notifying_subscriptions_guard_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_notifying_notices_guard_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_notifying_deliveries_guard_update() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_notifying_subscriptions_guard_update ON public.notifying_subscriptions;
CREATE TRIGGER trg_notifying_subscriptions_guard_update
  BEFORE UPDATE ON public.notifying_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.fn_notifying_subscriptions_guard_update();

DROP TRIGGER IF EXISTS trg_notifying_notices_guard_update ON public.notifying_notices;
CREATE TRIGGER trg_notifying_notices_guard_update
  BEFORE UPDATE ON public.notifying_notices
  FOR EACH ROW EXECUTE FUNCTION public.fn_notifying_notices_guard_update();

DROP TRIGGER IF EXISTS trg_notifying_deliveries_guard_update ON public.notifying_deliveries;
CREATE TRIGGER trg_notifying_deliveries_guard_update
  BEFORE UPDATE ON public.notifying_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.fn_notifying_deliveries_guard_update();

-- ── fn_notifying_recipient_is_staff ─────────────────────────────────────
-- Header item 8: user_can_access_org's test, for another person. NTF 2's
-- claim calls it for each recipient of a staff topic; fn_notifying_health
-- calls it to count subscribers who would still receive a notice.

CREATE OR REPLACE FUNCTION public.fn_notifying_recipient_is_staff(_user_id UUID, _org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id
       AND role = 'super_admin'
  ) OR EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id
       AND role = 'org_manager'
       AND scope_type = 'org'
       AND scope_id = _org_id
  );
$$;

-- No GRANT, on purpose (header item 8): its callers are definer functions.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_recipient_is_staff(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── fn_notifying_subscribe ──────────────────────────────────────────────
-- RFC § 4.5. The caller subscribes themself to one topic of an organization
-- they are staff of, on one channel, from a minimum severity on. A repeated
-- call keeps the one row and sets its minimum severity, so it is safe to
-- repeat. Returns the row. Refusals in order (header item 5):
--   notifying_unauthenticated (42501), notifying_arguments (22023),
--   notifying_forbidden (42501), notifying_disabled (55000),
--   notifying_topic_unknown (22023), notifying_channel_unknown (22023).
-- The last two are the tables' CHECKs (header item 2), so the topic and
-- channel lists are written once.
CREATE OR REPLACE FUNCTION public.fn_notifying_subscribe(
  _org_id UUID,
  _topic TEXT,
  _channel TEXT,
  _minimum_severity TEXT
)
RETURNS public.notifying_subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.notifying_subscriptions%ROWTYPE;
  v_constraint TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to subscribe'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL OR _topic IS NULL OR _channel IS NULL
     OR _minimum_severity IS NULL OR _minimum_severity NOT IN ('info', 'warn', 'critical') THEN
    RAISE EXCEPTION 'notifying_arguments: an organization, a topic, a channel and a minimum severity of info, warn or critical'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(_org_id, 'notifying') THEN
    RAISE EXCEPTION 'notifying_disabled: Notifying is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'notifying_disabled';
  END IF;

  BEGIN
    INSERT INTO public.notifying_subscriptions (user_id, org_id, topic, channel, minimum_severity)
    VALUES (v_uid, _org_id, _topic, _channel, _minimum_severity)
    ON CONFLICT (user_id, org_id, topic, channel)
    DO UPDATE SET
      minimum_severity = EXCLUDED.minimum_severity,
      updated_at = GREATEST(now(), public.notifying_subscriptions.created_at)
    RETURNING * INTO v_row;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'notifying_subscriptions_topic_known' THEN
      RAISE EXCEPTION 'notifying_topic_unknown: no such topic'
        USING ERRCODE = '22023', DETAIL = 'notifying_topic_unknown';
    ELSIF v_constraint = 'notifying_subscriptions_channel_known' THEN
      RAISE EXCEPTION 'notifying_channel_unknown: no such channel'
        USING ERRCODE = '22023', DETAIL = 'notifying_channel_unknown';
    END IF;
    RAISE;
  END;

  RETURN v_row;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_subscribe(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_subscribe(UUID, TEXT, TEXT, TEXT) TO authenticated;

-- ── fn_notifying_unsubscribe ────────────────────────────────────────────
-- RFC § 4.5. Removes the caller's own subscription to one topic of an
-- organization on one channel; answers whether a row was removed, so a
-- repeated call answers false and changes nothing. Its deliveries keep their
-- record with no subscription (header item 10). Refusals in order, as
-- fn_notifying_subscribe's: notifying_unauthenticated, notifying_arguments,
-- notifying_forbidden, notifying_disabled.
CREATE OR REPLACE FUNCTION public.fn_notifying_unsubscribe(
  _org_id UUID,
  _topic TEXT,
  _channel TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_removed UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to unsubscribe'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL OR _topic IS NULL OR _channel IS NULL THEN
    RAISE EXCEPTION 'notifying_arguments: an organization, a topic and a channel'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(_org_id, 'notifying') THEN
    RAISE EXCEPTION 'notifying_disabled: Notifying is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'notifying_disabled';
  END IF;

  DELETE FROM public.notifying_subscriptions
   WHERE user_id = v_uid AND org_id = _org_id AND topic = _topic AND channel = _channel
  RETURNING id INTO v_removed;

  RETURN v_removed IS NOT NULL;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_unsubscribe(UUID, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_unsubscribe(UUID, TEXT, TEXT) TO authenticated;

-- ── fn_notifying_health ─────────────────────────────────────────────────
-- RFC § 6: what the notifying.delivery watcher (NTF 3) reads, counts and
-- times only, one row per topic that has a subscription or a delivery in
-- the organization:
--   subscribers         the people subscribed who would still receive a
--                       notice (the re-check, header item 8), so a removed
--                       manager does not hide a topic nobody receives;
--   pending             deliveries not yet settled;
--   oldest_pending_at   the creation of the oldest of them;
--   failed_last_7_days  deliveries settled 'failed' in the last seven days;
--   last_sent_at        the last delivery settled 'sent'.
-- A topic with neither is absent, which the watcher reads as no subscriber.
-- Refusals: notifying_unauthenticated, notifying_arguments,
-- notifying_forbidden. It asks no plugin (header item 5).
CREATE OR REPLACE FUNCTION public.fn_notifying_health(_org_id UUID)
RETURNS TABLE (
  topic TEXT,
  subscribers INTEGER,
  pending INTEGER,
  oldest_pending_at TIMESTAMPTZ,
  failed_last_7_days INTEGER,
  last_sent_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to read notice health'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL THEN
    RAISE EXCEPTION 'notifying_arguments: an organization'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  RETURN QUERY
  WITH subs AS (
    SELECT s.topic, count(DISTINCT s.user_id)::INTEGER AS n
      FROM public.notifying_subscriptions s
     WHERE s.org_id = _org_id
       AND public.fn_notifying_recipient_is_staff(s.user_id, _org_id)
     GROUP BY s.topic
  ),
  dels AS (
    SELECT n.topic,
           count(*) FILTER (WHERE d.status = 'pending')::INTEGER AS pending,
           min(d.created_at) FILTER (WHERE d.status = 'pending') AS oldest_pending_at,
           count(*) FILTER (WHERE d.status = 'failed' AND d.settled_at > now() - interval '7 days')::INTEGER AS failed_7d,
           max(d.settled_at) FILTER (WHERE d.status = 'sent') AS last_sent_at
      FROM public.notifying_deliveries d
      JOIN public.notifying_notices n ON n.id = d.notice_id AND n.org_id = d.org_id
     WHERE d.org_id = _org_id
     GROUP BY n.topic
  ),
  topics AS (
    SELECT s2.topic FROM public.notifying_subscriptions s2 WHERE s2.org_id = _org_id
    UNION
    SELECT d2.topic FROM dels d2
  )
  SELECT t.topic,
         COALESCE(subs.n, 0),
         COALESCE(dels.pending, 0),
         dels.oldest_pending_at,
         COALESCE(dels.failed_7d, 0),
         dels.last_sent_at
    FROM topics t
    LEFT JOIN subs ON subs.topic = t.topic
    LEFT JOIN dels ON dels.topic = t.topic
   ORDER BY t.topic;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_health(UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_health(UUID) TO authenticated;

-- ── fn_notifying_source_counts ──────────────────────────────────────────
-- RFC § 4.7: for the notices of one organization, topic and source (an
-- incident's, on Monitoring's incident page, MON 6), counts per event: the
-- notices and their deliveries by status, counts only. It filters on the
-- organization passed, so naming another organization's source returns
-- nothing. Refusals: notifying_unauthenticated, notifying_arguments,
-- notifying_forbidden. It asks no plugin (header item 5).
CREATE OR REPLACE FUNCTION public.fn_notifying_source_counts(_org_id UUID, _topic TEXT, _source_id UUID)
RETURNS TABLE (
  event TEXT,
  notices INTEGER,
  pending INTEGER,
  sent INTEGER,
  failed INTEGER,
  dropped INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'notifying_unauthenticated: sign in to read notice counts'
      USING ERRCODE = '42501', DETAIL = 'notifying_unauthenticated';
  END IF;

  IF _org_id IS NULL OR _topic IS NULL OR _source_id IS NULL THEN
    RAISE EXCEPTION 'notifying_arguments: an organization, a topic and a source'
      USING ERRCODE = '22023', DETAIL = 'notifying_arguments';
  END IF;

  IF NOT user_can_access_org(_org_id) THEN
    RAISE EXCEPTION 'notifying_forbidden: not staff of this organization'
      USING ERRCODE = '42501', DETAIL = 'notifying_forbidden';
  END IF;

  RETURN QUERY
  SELECT n.event,
         count(DISTINCT n.id)::INTEGER,
         count(d.id) FILTER (WHERE d.status = 'pending')::INTEGER,
         count(d.id) FILTER (WHERE d.status = 'sent')::INTEGER,
         count(d.id) FILTER (WHERE d.status = 'failed')::INTEGER,
         count(d.id) FILTER (WHERE d.status = 'dropped')::INTEGER
    FROM public.notifying_notices n
    LEFT JOIN public.notifying_deliveries d ON d.notice_id = n.id AND d.org_id = n.org_id
   WHERE n.org_id = _org_id AND n.topic = _topic AND n.source_id = _source_id
   GROUP BY n.event
   ORDER BY n.event;
END;
$$;

-- Header item 5: decided by auth.uid(), which the service role does not
-- carry, so authenticated alone (the operations functions' exception to the
-- definer convention).
REVOKE EXECUTE ON FUNCTION public.fn_notifying_source_counts(UUID, TEXT, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_notifying_source_counts(UUID, TEXT, UUID) TO authenticated;

-- ── fn_notifying_enqueue ────────────────────────────────────────────────
-- RFC § 5.3, header items 6 and 7. A producer's hand-over of one notice,
-- in the producer's own transaction. Answers:
--   disposition 'stored'    the notice and its deliveries were inserted;
--               'existing'  a notice with this dedupe key was stored before,
--                           and nothing was written;
--               'skipped'   Notifying is off for the organization, and
--                           nothing was written;
--   notice_id   the stored notice (NULL when skipped);
--   deliveries  the deliveries inserted (0 unless stored).
-- Refusals in order, each raised with its code as DETAIL, which roll the
-- caller's transaction back with it:
--   notifying_enqueue_arguments (22023)   a value missing, or a severity,
--                                         event, dedupe key, facts or labels
--                                         of the wrong shape;
--   notifying_no_live_lease (55000)       the worker holds no live lease;
--   notifying_not_producer (42501)        the worker's plugin is not the
--                                         topic's producer;
--   notifying_worker_org_mismatch (42501) an organization worker naming
--                                         another organization;
--   notifying_notice_too_large (54000)    facts or labels over 2 KiB;
--   notifying_topic_unknown (22023)       a topic the CHECK does not list
--                                         (only while Notifying is on).
-- Executable by no role (header item 6).
CREATE OR REPLACE FUNCTION public.fn_notifying_enqueue(
  _worker UUID,
  _org UUID,
  _topic TEXT,
  _event TEXT,
  _severity TEXT,
  _source_id UUID,
  _dedupe_key TEXT,
  _facts JSONB,
  _labels JSONB,
  OUT disposition TEXT,
  OUT notice_id UUID,
  OUT deliveries INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_worker public.mgm_workers%ROWTYPE;
  v_plugin TEXT;
  v_constraint TEXT;
BEGIN
  deliveries := 0;

  IF _worker IS NULL OR _org IS NULL OR _topic IS NULL OR _event IS NULL OR _severity IS NULL
     OR _source_id IS NULL OR _dedupe_key IS NULL OR _facts IS NULL OR _labels IS NULL
     OR _severity NOT IN ('info', 'warn', 'critical')
     OR _event !~ '^[a-z][a-z_]{0,31}$'
     OR _dedupe_key !~ '^[A-Za-z0-9:._-]{1,128}$'
     OR jsonb_typeof(_facts) <> 'object' OR jsonb_typeof(_labels) <> 'object' THEN
    RAISE EXCEPTION 'notifying_enqueue_arguments: a worker, an organization, a topic, an event, a severity, a source, a dedupe key, and facts and labels objects'
      USING ERRCODE = '22023', DETAIL = 'notifying_enqueue_arguments';
  END IF;

  -- A live lease (20261208120000 item 10): an open run of this worker whose
  -- lease has not expired. Read, not locked: fn_worker_run_settle locks the
  -- worker row and then the run, and this takes neither.
  SELECT w.* INTO v_worker
    FROM public.mgm_workers w
   WHERE w.id = _worker
     AND EXISTS (SELECT 1 FROM public.mgm_worker_runs r
                  WHERE r.worker_id = w.id
                    AND r.outcome IS NULL
                    AND r.lease_expires_at > now());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'notifying_no_live_lease: worker % holds no live lease', _worker
      USING ERRCODE = '55000', DETAIL = 'notifying_no_live_lease';
  END IF;

  -- The topic's producer (header item 6): its namespace is the producer's
  -- alias, compared with the job's plugin's name.
  v_plugin := (public.fn_worker_job_spec(v_worker.job)).plugin;
  IF v_plugin IS NULL OR split_part(_topic, '.', 1) IS DISTINCT FROM v_plugin THEN
    RAISE EXCEPTION 'notifying_not_producer: the worker''s plugin does not produce topic %', _topic
      USING ERRCODE = '42501', DETAIL = 'notifying_not_producer';
  END IF;

  IF v_worker.scope_type = 'org' AND v_worker.org_id IS DISTINCT FROM _org THEN
    RAISE EXCEPTION 'notifying_worker_org_mismatch: an organization worker hands over notices of its own organization only'
      USING ERRCODE = '42501', DETAIL = 'notifying_worker_org_mismatch';
  END IF;

  IF octet_length(_facts::text) > 2048 OR octet_length(_labels::text) > 2048 THEN
    RAISE EXCEPTION 'notifying_notice_too_large: facts and labels are at most 2 KiB each'
      USING ERRCODE = '54000', DETAIL = 'notifying_notice_too_large';
  END IF;

  IF NOT mgm_plugin_enabled_for_org(_org, 'notifying') THEN
    disposition := 'skipped';
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.notifying_notices (org_id, topic, event, severity, source_id, dedupe_key, facts, labels)
    VALUES (_org, _topic, _event, _severity, _source_id, _dedupe_key, _facts, _labels)
    ON CONFLICT ON CONSTRAINT notifying_notices_dedupe_key DO NOTHING
    RETURNING id INTO notice_id;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'notifying_notices_topic_known' THEN
      RAISE EXCEPTION 'notifying_topic_unknown: no such topic %', _topic
        USING ERRCODE = '22023', DETAIL = 'notifying_topic_unknown';
    END IF;
    RAISE;
  END;

  IF notice_id IS NULL THEN
    SELECT n.id INTO notice_id
      FROM public.notifying_notices n
     WHERE n.org_id = _org AND n.topic = _topic AND n.dedupe_key = _dedupe_key;
    disposition := 'existing';
    RETURN;
  END IF;

  -- Header item 7: each subscription whose minimum severity the notice meets.
  -- FOR KEY SHARE: a subscription being deleted at this moment (by
  -- fn_notifying_unsubscribe, or by the cascade from auth.users) is waited
  -- for and then skipped, instead of being read unlocked and failing the
  -- delivery's foreign key with 23503, which would roll the producer's
  -- transaction back (header item 6). That holds while the producer's
  -- transaction runs at READ COMMITTED, Postgres's default; at REPEATABLE
  -- READ the wait ends in a serialization failure instead, so revisit this
  -- if a producer ever runs at a higher isolation level.
  INSERT INTO public.notifying_deliveries (notice_id, org_id, subscription_id, channel)
  SELECT notice_id, _org, s.id, s.channel
    FROM public.notifying_subscriptions s
   WHERE s.org_id = _org
     AND s.topic = _topic
     AND (CASE s.minimum_severity WHEN 'info' THEN 1 WHEN 'warn' THEN 2 WHEN 'critical' THEN 3 END)
         <= (CASE _severity WHEN 'info' THEN 1 WHEN 'warn' THEN 2 WHEN 'critical' THEN 3 END)
     FOR KEY SHARE OF s;
  GET DIAGNOSTICS deliveries = ROW_COUNT;

  disposition := 'stored';
END;
$$;

-- No GRANT, on purpose (header item 6): executable by its owner alone.
REVOKE EXECUTE ON FUNCTION public.fn_notifying_enqueue(UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
