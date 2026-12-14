-- The ERPNext plugin's account mapping (RFC #494 § 7, § 14 amendment 3; the
-- decisions of 14 December 2026 on #494, item 3).
--
-- An organization that records its invoices in ERPNext names, once, the
-- records of its own books each part of a bill goes to: the receivable
-- account, the income account, the tax account, the item a tier's energy is
-- sold as, the item of the service charge, the cost centre of each
-- microgrid, and, for the customers MGM creates, their group and territory
-- and whether their contact details go too. This migration stores that
-- mapping and the function that saves it. Nothing here calls the books: an
-- organization manager picks each name from lists read live from them (the
-- setup page, a later pull request), and the connection test checks the
-- saved names against the books (src/lib/erpnext/mapping-check.ts).
--
--  1. erpnext_mappings: one row per organization with a connection, the
--     names of the accounts and items, how a tier's line is written
--     (line_shape, RFC § 7.1 decision 6), whether a customer's email and
--     phone go to the books (customer_contact, § 14 amendment 3; off unless
--     the organization turns it on), and a version that counts changes.
--     The tax account and the service charge item may be left out: an
--     organization not registered for VAT has no tax account. A bill that
--     needs one the mapping leaves out is held with a reason
--     (src/lib/erpnext/mapping.ts), never posted without it.
--
--  2. erpnext_mapping_cost_centers: the cost centre of each microgrid, one
--     per microgrid (decision 3). A bill on a microgrid with none is held
--     with a reason (cost_center_unmapped). A microgrid must be one of the
--     organization's, checked by fn_erpnext_save_mapping and again by a
--     trigger on every insert and update.
--
--  3. erpnext_mapping_tier_items: the item of a tier by its position in the
--     tariff, 1 to 20, overriding the mapping's energy item for that tier.
--     A tier is keyed by position, not by label: a tier has no id, a label
--     is optional and not unique, a tariff's tiers differ between
--     microgrids while the mapping is the organization's, and a bill's
--     tier_breakdown is written in tier order from the first tier with no
--     gap (calculateTieredCost, src/lib/billing/calculations.ts), so its
--     line i is tier i + 1 whatever the tier is called. Renaming a tier
--     changes nothing; adding or removing one moves which item a later tier
--     takes, which moves the item, never the amount, account or cost centre.
--     A tier with no override, or past the twentieth, takes the energy item.
--
--  4. fn_erpnext_save_mapping saves the whole mapping, as a replacement: a
--     list sent empty removes every row of its kind. It checks, in this
--     order, a signed-in caller, user_can_access_org, the plugin
--     (fn_erpnext_require_staff, 20261214100000), then its arguments, then
--     that a connection is saved, and raises each refusal with its code as
--     DETAIL. The same mapping sent again changes nothing, not its version,
--     its time or who changed it, so the save action is repeat-safe.
--
--  5. fn_erpnext_save_selection, re-issued: recording invoices needs a
--     saved mapping too (erpnext_mapping_required). Its body is otherwise
--     that of 20261214100000, its grants unchanged.
--
-- Rules a later migration must keep, or revisit here:
--   * A cost centre row names a microgrid of its own organization. The
--     trigger checks it through microgrids → communities → org_id when the
--     row is written; nothing re-checks it when a microgrid or a community
--     changes. Today neither moves to another organization; if one can,
--     revisit this trigger and the rows it guards.
--   * A save that changes nothing writes nothing. A later column joins the
--     comparison in fn_erpnext_save_mapping, or the action stops being
--     repeat-safe the other way round: a changed mapping left at its old
--     version.
--   * The mapping's version is what a posting will record as the mapping it
--     was made with. erpnext_postings has no such column yet: the posting
--     job's pull request adds it (mapping_version), beside
--     connection_version.
--   * Saving needs a saved connection, not a verified one: the lists a
--     person picks from need the stored secret, not a passed test, and the
--     job takes no organization whose connection is unverified anyway.
--   * No table here is granted to mgm_agent or has a tenant policy, and none
--     joins the supabase_realtime publication. No API role writes them:
--     fn_erpnext_save_mapping is their only writer.
--   * No history of changes is kept beyond updated_at and updated_by, as on
--     the connection. If the books' accountant needs who mapped what and
--     when, a history table comes with its own migration.

-- ── 1. The mapping ──────────────────────────────────────────────────────
--
-- A name is a record's name in the books: trimmed, 1 to 140 characters
-- (Frappe's name column), with no control character. Whether the books hold
-- it is the connection test's to say, not the database's.

CREATE TABLE public.erpnext_mappings (
  org_id UUID PRIMARY KEY REFERENCES public.erpnext_connections(org_id) ON DELETE CASCADE,
  receivable_account TEXT NOT NULL,
  income_account TEXT NOT NULL,
  tax_account TEXT NULL,
  energy_item TEXT NOT NULL,
  service_charge_item TEXT NULL,
  line_shape TEXT NOT NULL,
  customer_group TEXT NULL,
  territory TEXT NULL,
  customer_contact BOOLEAN NOT NULL DEFAULT false,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT erpnext_mappings_receivable_account_shape CHECK (
    receivable_account = btrim(receivable_account) AND char_length(receivable_account) BETWEEN 1 AND 140
    AND receivable_account !~ '[[:cntrl:]]'
  ),
  CONSTRAINT erpnext_mappings_income_account_shape CHECK (
    income_account = btrim(income_account) AND char_length(income_account) BETWEEN 1 AND 140
    AND income_account !~ '[[:cntrl:]]'
  ),
  CONSTRAINT erpnext_mappings_tax_account_shape CHECK (
    tax_account IS NULL OR (tax_account = btrim(tax_account) AND char_length(tax_account) BETWEEN 1 AND 140
    AND tax_account !~ '[[:cntrl:]]')
  ),
  CONSTRAINT erpnext_mappings_energy_item_shape CHECK (
    energy_item = btrim(energy_item) AND char_length(energy_item) BETWEEN 1 AND 140
    AND energy_item !~ '[[:cntrl:]]'
  ),
  CONSTRAINT erpnext_mappings_service_charge_item_shape CHECK (
    service_charge_item IS NULL OR (service_charge_item = btrim(service_charge_item)
    AND char_length(service_charge_item) BETWEEN 1 AND 140 AND service_charge_item !~ '[[:cntrl:]]')
  ),
  CONSTRAINT erpnext_mappings_customer_group_shape CHECK (
    customer_group IS NULL OR (customer_group = btrim(customer_group) AND char_length(customer_group) BETWEEN 1 AND 140
    AND customer_group !~ '[[:cntrl:]]')
  ),
  CONSTRAINT erpnext_mappings_territory_shape CHECK (
    territory IS NULL OR (territory = btrim(territory) AND char_length(territory) BETWEEN 1 AND 140
    AND territory !~ '[[:cntrl:]]')
  ),
  CONSTRAINT erpnext_mappings_line_shape_known CHECK (line_shape IN ('quantity', 'amount')),
  CONSTRAINT erpnext_mappings_version_positive CHECK (version >= 1),
  CONSTRAINT erpnext_mappings_updated_after_created CHECK (updated_at >= created_at)
);

COMMENT ON TABLE public.erpnext_mappings IS
  'An organization''s ERPNext account mapping: the names, in its own books, of the accounts and items each part of a bill goes to, how a tier''s line is written and whether a customer''s contact details go to the books. Read by staff of the organization; written only by fn_erpnext_save_mapping.';

-- ── 2. A cost centre per microgrid ──────────────────────────────────────

CREATE TABLE public.erpnext_mapping_cost_centers (
  org_id UUID NOT NULL REFERENCES public.erpnext_mappings(org_id) ON DELETE CASCADE,
  microgrid_id UUID NOT NULL REFERENCES public.microgrids(id) ON DELETE CASCADE,
  cost_center TEXT NOT NULL,
  PRIMARY KEY (org_id, microgrid_id),
  CONSTRAINT erpnext_mapping_cost_centers_cost_center_shape CHECK (
    cost_center = btrim(cost_center) AND char_length(cost_center) BETWEEN 1 AND 140
    AND cost_center !~ '[[:cntrl:]]'
  )
);

COMMENT ON TABLE public.erpnext_mapping_cost_centers IS
  'The cost centre, in an organization''s books, of each of its microgrids. Read by staff of the organization; written only by fn_erpnext_save_mapping.';

-- A microgrid's deletion removes its row (ON DELETE CASCADE).
CREATE INDEX erpnext_mapping_cost_centers_microgrid_idx
  ON public.erpnext_mapping_cost_centers (microgrid_id);

-- The microgrid is the row's organization's, through its community: header
-- item 2 and the first rule above. SECURITY INVOKER, executable by no API
-- role; it runs as whoever writes the row, which is the owner, in
-- fn_erpnext_save_mapping.
CREATE FUNCTION public.fn_erpnext_cost_center_org_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.microgrids m JOIN public.communities c ON c.id = m.community_id
     WHERE m.id = NEW.microgrid_id AND c.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'erpnext_microgrid_not_in_org: the microgrid is not one of the organization''s'
      USING ERRCODE = '23514', DETAIL = 'erpnext_microgrid_not_in_org';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_erpnext_cost_center_org_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_erpnext_cost_center_org_guard
  BEFORE INSERT OR UPDATE ON public.erpnext_mapping_cost_centers
  FOR EACH ROW EXECUTE FUNCTION public.fn_erpnext_cost_center_org_guard();

-- ── 3. An item per tier, by position ────────────────────────────────────

CREATE TABLE public.erpnext_mapping_tier_items (
  org_id UUID NOT NULL REFERENCES public.erpnext_mappings(org_id) ON DELETE CASCADE,
  tier SMALLINT NOT NULL,
  item TEXT NOT NULL,
  PRIMARY KEY (org_id, tier),
  CONSTRAINT erpnext_mapping_tier_items_tier_range CHECK (tier BETWEEN 1 AND 20),
  CONSTRAINT erpnext_mapping_tier_items_item_shape CHECK (
    item = btrim(item) AND char_length(item) BETWEEN 1 AND 140 AND item !~ '[[:cntrl:]]'
  )
);

COMMENT ON TABLE public.erpnext_mapping_tier_items IS
  'The item, in an organization''s books, a tariff''s tier is sold as, by the tier''s position (1 is the first tier), where it differs from the mapping''s energy item. Read by staff of the organization; written only by fn_erpnext_save_mapping.';

-- ── Row-level security and privileges ───────────────────────────────────
--
-- As on the connection (20261214100000): one FOR SELECT policy each, for
-- staff of the organization; SELECT to authenticated and service_role (the
-- posting job reads the mapping on the service role); no write for any API
-- role, so "written only by fn_erpnext_save_mapping" is a privilege. A later
-- GRANT ... ON ALL TABLES must revoke the writes again in the same migration
-- (erpnext_mapping.test.ts pins the privileges).

ALTER TABLE public.erpnext_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erpnext_mapping_cost_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erpnext_mapping_tier_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can read their organization's ERPNext mapping"
  ON public.erpnext_mappings FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's ERPNext cost centres"
  ON public.erpnext_mapping_cost_centers FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

CREATE POLICY "Staff can read their organization's ERPNext tier items"
  ON public.erpnext_mapping_tier_items FOR SELECT TO authenticated
  USING (user_can_access_org(org_id));

REVOKE ALL ON public.erpnext_mappings FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.erpnext_mapping_cost_centers FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.erpnext_mapping_tier_items FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.erpnext_mappings TO authenticated, service_role;
GRANT SELECT ON public.erpnext_mapping_cost_centers TO authenticated, service_role;
GRANT SELECT ON public.erpnext_mapping_tier_items TO authenticated, service_role;

-- ── 4. Saving the mapping ───────────────────────────────────────────────

-- A name argument, trimmed, or NULL for an optional one left empty; raises
-- _code (22023) for one that is not a name. SECURITY INVOKER and executable
-- by no API role, like fn_erpnext_require_staff: it runs inside
-- fn_erpnext_save_mapping, as its owner.
CREATE FUNCTION public.fn_erpnext_mapping_name(_value TEXT, _required BOOLEAN, _code TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name TEXT := btrim(COALESCE(_value, ''));
BEGIN
  IF v_name = '' AND NOT _required THEN
    RETURN NULL;
  END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 140 OR v_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION '%: a name in the books is 1 to 140 characters, with no control character', _code
      USING ERRCODE = '22023', DETAIL = _code;
  END IF;
  RETURN v_name;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_erpnext_mapping_name(TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- Saves the organization's mapping, whole: _cost_centers is a JSON array of
-- {"microgrid_id": <uuid>, "cost_center": <name>} and _tier_items of
-- {"tier": <1 to 20>, "item": <name>}, each with exactly those keys; an
-- empty array removes every row of its kind.
--
-- Refusals after the three common checks, each with its code as DETAIL, in
-- this order (the DETAIL codes erpnext_invalid_receivable_account to
-- erpnext_invalid_territory are raised by fn_erpnext_mapping_name):
--   erpnext_invalid_receivable_account  22023  not a name
--   erpnext_invalid_income_account      22023  not a name
--   erpnext_invalid_tax_account         22023  given and not a name
--   erpnext_invalid_energy_item         22023  not a name
--   erpnext_invalid_service_charge_item 22023  given and not a name
--   erpnext_invalid_customer_group      22023  given and not a name
--   erpnext_invalid_territory           22023  given and not a name
--   erpnext_invalid_line_shape          22023  not quantity or amount
--   erpnext_invalid_cost_centers        22023  not an array, more than 500
--                                              entries, an entry of another
--                                              shape, or a microgrid twice
--   erpnext_microgrid_not_in_org        22023  a microgrid that is not the
--                                              organization's, or none at
--                                              all: one code for both, so the
--                                              answer says nothing about
--                                              another organization's ids
--   erpnext_invalid_tier_items          22023  not an array, more than 20
--                                              entries, an entry of another
--                                              shape, or a tier twice
--   erpnext_not_connected               55000  no connection is saved
--
-- 500 cost centres is a bound on one request, far above any organization
-- MGM runs today; if an organization can have more microgrids than that,
-- revisit it with SaveMappingBody (src/lib/erpnext/schemas.ts).
CREATE FUNCTION public.fn_erpnext_save_mapping(
  _org_id UUID,
  _receivable_account TEXT,
  _income_account TEXT,
  _tax_account TEXT,
  _energy_item TEXT,
  _service_charge_item TEXT,
  _line_shape TEXT,
  _customer_group TEXT,
  _territory TEXT,
  _customer_contact BOOLEAN,
  _cost_centers JSONB,
  _tier_items JSONB
)
RETURNS public.erpnext_mappings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_receivable TEXT;
  v_income     TEXT;
  v_tax        TEXT;
  v_energy     TEXT;
  v_service    TEXT;
  v_group      TEXT;
  v_territory  TEXT;
  v_contact    BOOLEAN := COALESCE(_customer_contact, false);
  v_entry      JSONB;
  v_keys       TEXT[];
  v_cc_mg      UUID[] := '{}';
  v_cc_name    TEXT[] := '{}';
  v_tier       INTEGER;
  v_tier_no    SMALLINT[] := '{}';
  v_tier_item  TEXT[] := '{}';
  v_old        public.erpnext_mappings%ROWTYPE;
  v_row        public.erpnext_mappings%ROWTYPE;
  v_found      BOOLEAN;
BEGIN
  PERFORM fn_erpnext_require_staff(_org_id);

  v_receivable := fn_erpnext_mapping_name(_receivable_account, true, 'erpnext_invalid_receivable_account');
  v_income     := fn_erpnext_mapping_name(_income_account, true, 'erpnext_invalid_income_account');
  v_tax        := fn_erpnext_mapping_name(_tax_account, false, 'erpnext_invalid_tax_account');
  v_energy     := fn_erpnext_mapping_name(_energy_item, true, 'erpnext_invalid_energy_item');
  v_service    := fn_erpnext_mapping_name(_service_charge_item, false, 'erpnext_invalid_service_charge_item');
  v_group      := fn_erpnext_mapping_name(_customer_group, false, 'erpnext_invalid_customer_group');
  v_territory  := fn_erpnext_mapping_name(_territory, false, 'erpnext_invalid_territory');

  IF _line_shape IS NULL OR _line_shape NOT IN ('quantity', 'amount') THEN
    RAISE EXCEPTION 'erpnext_invalid_line_shape: a tier''s line is written by quantity or by amount'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_line_shape';
  END IF;

  -- The cost centres: an array of exact {microgrid_id, cost_center} pairs.
  IF _cost_centers IS NULL OR jsonb_typeof(_cost_centers) <> 'array' OR jsonb_array_length(_cost_centers) > 500 THEN
    RAISE EXCEPTION 'erpnext_invalid_cost_centers: a list of at most 500 microgrids and their cost centres'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_cost_centers';
  END IF;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(_cost_centers) LOOP
    IF jsonb_typeof(v_entry) = 'object' THEN
      SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v_entry) AS k;
    ELSE
      v_keys := NULL;
    END IF;
    IF v_keys IS DISTINCT FROM ARRAY['cost_center', 'microgrid_id']
       OR jsonb_typeof(v_entry -> 'microgrid_id') <> 'string'
       OR (v_entry ->> 'microgrid_id') !~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
       OR jsonb_typeof(v_entry -> 'cost_center') <> 'string' THEN
      RAISE EXCEPTION 'erpnext_invalid_cost_centers: each entry is a microgrid_id and a cost_center'
        USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_cost_centers';
    END IF;
    v_cc_mg := v_cc_mg || (v_entry ->> 'microgrid_id')::UUID;
    v_cc_name := v_cc_name || fn_erpnext_mapping_name(v_entry ->> 'cost_center', true, 'erpnext_invalid_cost_centers');
  END LOOP;
  IF (SELECT count(DISTINCT m) FROM unnest(v_cc_mg) AS m) <> cardinality(v_cc_mg) THEN
    RAISE EXCEPTION 'erpnext_invalid_cost_centers: a microgrid has one cost centre'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_cost_centers';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_cc_mg) AS m(id)
     WHERE NOT EXISTS (
       SELECT 1 FROM microgrids mg JOIN communities c ON c.id = mg.community_id
        WHERE mg.id = m.id AND c.org_id = _org_id
     )
  ) THEN
    RAISE EXCEPTION 'erpnext_microgrid_not_in_org: a microgrid is not one of the organization''s'
      USING ERRCODE = '22023', DETAIL = 'erpnext_microgrid_not_in_org';
  END IF;

  -- The tier items: an array of exact {tier, item} pairs, a tier 1 to 20.
  IF _tier_items IS NULL OR jsonb_typeof(_tier_items) <> 'array' OR jsonb_array_length(_tier_items) > 20 THEN
    RAISE EXCEPTION 'erpnext_invalid_tier_items: a list of at most 20 tiers and their items'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_tier_items';
  END IF;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(_tier_items) LOOP
    IF jsonb_typeof(v_entry) = 'object' THEN
      SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v_entry) AS k;
    ELSE
      v_keys := NULL;
    END IF;
    IF v_keys IS DISTINCT FROM ARRAY['item', 'tier']
       OR jsonb_typeof(v_entry -> 'tier') <> 'number'
       OR (v_entry ->> 'tier') !~ '^[0-9]{1,2}$'
       OR jsonb_typeof(v_entry -> 'item') <> 'string' THEN
      RAISE EXCEPTION 'erpnext_invalid_tier_items: each entry is a tier from 1 to 20 and an item'
        USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_tier_items';
    END IF;
    v_tier := (v_entry ->> 'tier')::INTEGER;
    IF v_tier NOT BETWEEN 1 AND 20 THEN
      RAISE EXCEPTION 'erpnext_invalid_tier_items: each entry is a tier from 1 to 20 and an item'
        USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_tier_items';
    END IF;
    v_tier_no := v_tier_no || v_tier::SMALLINT;
    v_tier_item := v_tier_item || fn_erpnext_mapping_name(v_entry ->> 'item', true, 'erpnext_invalid_tier_items');
  END LOOP;
  IF (SELECT count(DISTINCT t) FROM unnest(v_tier_no) AS t) <> cardinality(v_tier_no) THEN
    RAISE EXCEPTION 'erpnext_invalid_tier_items: a tier has one item'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_tier_items';
  END IF;

  -- The connection's row first, then the mapping's: every function that
  -- writes either takes them in this order (fn_erpnext_save_selection
  -- reads the mapping under the connection's lock).
  PERFORM 1 FROM erpnext_connections WHERE org_id = _org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_not_connected: save the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_connected';
  END IF;

  SELECT * INTO v_old FROM erpnext_mappings WHERE org_id = _org_id FOR UPDATE;
  v_found := FOUND;

  -- The same mapping again: nothing changes, not even who changed it last
  -- or when (header item 4, and the second rule above).
  IF v_found
     AND v_old.receivable_account = v_receivable
     AND v_old.income_account = v_income
     AND v_old.tax_account IS NOT DISTINCT FROM v_tax
     AND v_old.energy_item = v_energy
     AND v_old.service_charge_item IS NOT DISTINCT FROM v_service
     AND v_old.line_shape = _line_shape
     AND v_old.customer_group IS NOT DISTINCT FROM v_group
     AND v_old.territory IS NOT DISTINCT FROM v_territory
     AND v_old.customer_contact = v_contact
     AND NOT EXISTS (
       (SELECT microgrid_id, cost_center FROM erpnext_mapping_cost_centers WHERE org_id = _org_id
        EXCEPT SELECT * FROM unnest(v_cc_mg, v_cc_name))
       UNION ALL
       (SELECT * FROM unnest(v_cc_mg, v_cc_name)
        EXCEPT SELECT microgrid_id, cost_center FROM erpnext_mapping_cost_centers WHERE org_id = _org_id)
     )
     AND NOT EXISTS (
       (SELECT tier, item FROM erpnext_mapping_tier_items WHERE org_id = _org_id
        EXCEPT SELECT * FROM unnest(v_tier_no, v_tier_item))
       UNION ALL
       (SELECT * FROM unnest(v_tier_no, v_tier_item)
        EXCEPT SELECT tier, item FROM erpnext_mapping_tier_items WHERE org_id = _org_id)
     )
  THEN
    RETURN v_old;
  END IF;

  IF NOT v_found THEN
    INSERT INTO erpnext_mappings (
      org_id, receivable_account, income_account, tax_account, energy_item, service_charge_item,
      line_shape, customer_group, territory, customer_contact, updated_by
    )
    VALUES (
      _org_id, v_receivable, v_income, v_tax, v_energy, v_service,
      _line_shape, v_group, v_territory, v_contact, auth.uid()
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE erpnext_mappings
    SET receivable_account = v_receivable,
        income_account = v_income,
        tax_account = v_tax,
        energy_item = v_energy,
        service_charge_item = v_service,
        line_shape = _line_shape,
        customer_group = v_group,
        territory = v_territory,
        customer_contact = v_contact,
        version = version + 1,
        updated_at = now(),
        updated_by = auth.uid()
    WHERE org_id = _org_id
    RETURNING * INTO v_row;
  END IF;

  DELETE FROM erpnext_mapping_cost_centers
   WHERE org_id = _org_id AND microgrid_id <> ALL (v_cc_mg);
  INSERT INTO erpnext_mapping_cost_centers (org_id, microgrid_id, cost_center)
  SELECT _org_id, m, n FROM unnest(v_cc_mg, v_cc_name) AS u(m, n)
  ON CONFLICT (org_id, microgrid_id) DO UPDATE
    SET cost_center = EXCLUDED.cost_center
    WHERE erpnext_mapping_cost_centers.cost_center IS DISTINCT FROM EXCLUDED.cost_center;

  DELETE FROM erpnext_mapping_tier_items
   WHERE org_id = _org_id AND tier <> ALL (v_tier_no);
  INSERT INTO erpnext_mapping_tier_items (org_id, tier, item)
  SELECT _org_id, t, i FROM unnest(v_tier_no, v_tier_item) AS u(t, i)
  ON CONFLICT (org_id, tier) DO UPDATE
    SET item = EXCLUDED.item
    WHERE erpnext_mapping_tier_items.item IS DISTINCT FROM EXCLUDED.item;

  RETURN v_row;
END;
$$;

-- Decides its caller by auth.uid(), which the service role does not carry,
-- so it is granted to authenticated alone (CLAUDE.md, "Migration conventions
-- — SECURITY DEFINER grants").
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_save_mapping(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_save_mapping(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, JSONB) TO authenticated;

-- ── 5. The selection needs a mapping for invoices ───────────────────────
--
-- fn_erpnext_save_selection of 20261214100000, with one check added after
-- the cut-over date's: recording invoices needs a saved mapping
-- (erpnext_mapping_required, 55000). It reads the mapping under the
-- connection's lock, which fn_erpnext_save_mapping also takes first, so the
-- two never wait on each other the other way round. Nothing deletes a
-- mapping, so invoices once on keep theirs.
--
-- Refusals after the three common checks, each with its code as DETAIL:
--   erpnext_invalid_selection       22023  a mode that is not one of its list
--   erpnext_not_connected           55000  no connection is saved
--   erpnext_not_verified            55000  a feature is asked for and the
--                                          connection, as it stands, has not
--                                          passed its test
--   erpnext_invoices_need_customers 22023  invoices without customers
--   erpnext_cutover_required        22023  invoices without a cut-over date
--   erpnext_mapping_required        55000  invoices without a saved mapping
CREATE OR REPLACE FUNCTION public.fn_erpnext_save_selection(
  _org_id UUID,
  _customers_mode TEXT,
  _invoices_mode TEXT,
  _cutover_date DATE DEFAULT NULL
)
RETURNS public.erpnext_connections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.erpnext_connections%ROWTYPE;
  v_row public.erpnext_connections%ROWTYPE;
BEGIN
  PERFORM fn_erpnext_require_staff(_org_id);

  IF _customers_mode IS NULL OR _customers_mode NOT IN ('off', 'on')
     OR _invoices_mode IS NULL OR _invoices_mode NOT IN ('off', 'draft') THEN
    RAISE EXCEPTION 'erpnext_invalid_selection: customers are off or on, invoices off or draft'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invalid_selection';
  END IF;

  SELECT * INTO v_old FROM erpnext_connections WHERE org_id = _org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erpnext_not_connected: save the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_connected';
  END IF;

  -- Turning everything off needs nothing; turning anything on needs the
  -- connection, as it stands now, to have passed its test.
  IF (_customers_mode <> 'off' OR _invoices_mode <> 'off')
     AND v_old.verified_version IS DISTINCT FROM v_old.version THEN
    RAISE EXCEPTION 'erpnext_not_verified: test the connection first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_not_verified';
  END IF;
  IF _invoices_mode <> 'off' AND _customers_mode <> 'on' THEN
    RAISE EXCEPTION 'erpnext_invoices_need_customers: invoices need customers on'
      USING ERRCODE = '22023', DETAIL = 'erpnext_invoices_need_customers';
  END IF;
  IF _invoices_mode <> 'off' AND _cutover_date IS NULL THEN
    RAISE EXCEPTION 'erpnext_cutover_required: invoices need the day posting starts from'
      USING ERRCODE = '22023', DETAIL = 'erpnext_cutover_required';
  END IF;
  IF _invoices_mode <> 'off' AND NOT EXISTS (SELECT 1 FROM erpnext_mappings WHERE org_id = _org_id) THEN
    RAISE EXCEPTION 'erpnext_mapping_required: invoices need the account mapping saved first'
      USING ERRCODE = '55000', DETAIL = 'erpnext_mapping_required';
  END IF;

  IF v_old.customers_mode = _customers_mode
     AND v_old.invoices_mode = _invoices_mode
     AND v_old.cutover_date IS NOT DISTINCT FROM _cutover_date THEN
    RETURN v_old;
  END IF;

  UPDATE erpnext_connections
  SET customers_mode = _customers_mode,
      invoices_mode = _invoices_mode,
      cutover_date = _cutover_date,
      updated_at = now(),
      updated_by = auth.uid()
  WHERE org_id = _org_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- Granted to authenticated alone, as in 20261214100000: it decides its
-- caller by auth.uid().
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_save_selection(UUID, TEXT, TEXT, DATE) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_save_selection(UUID, TEXT, TEXT, DATE) TO authenticated;
