-- A tenant can hold a tax number (RFC #494 § 10 item 4).
--
-- A business customer's invoice carries the buyer's tax identification
-- number where a tax authority requires it, and an organization's books
-- record it on the customer. MGM had nowhere to keep it: a tenant held a
-- name, contact details and an operator's account number.
--
-- tenants.tax_id is optional free text, as the organization writes it (the
-- format differs by country, so only its length is held: 1 to 40 characters,
-- with no space before or after).
--
-- Who reads it. Every column of tenants is readable by the tenant the row
-- belongs to (CLAUDE.md, "Every column of tenants, tenant_devices and
-- devices …"), and a tenant may read their own tax number, so the column
-- goes here and not in a table of its own;
-- src/lib/supabase/__tests__/tenant_access.test.ts lists it. The assistant's
-- role, mgm_agent, reads tenants by column and is granted only id and
-- microgrid_id (20261130110000); this migration grants it nothing, so no
-- assistant reads a tax number. If that role is ever granted tenants whole,
-- revisit.
--
-- It is written through the tenant edit route. fn_create_tenant and
-- fn_create_tenant_with_meter are not re-issued: a tax number is added to a
-- tenant after it is created.

ALTER TABLE tenants
  ADD COLUMN tax_id TEXT NULL;

COMMENT ON COLUMN tenants.tax_id IS
  'The tenant''s tax identification number as the organization writes it, for a customer whose invoice must carry one. Optional.';

ALTER TABLE tenants
  ADD CONSTRAINT tenants_tax_id_shape
  CHECK (tax_id IS NULL OR (tax_id = btrim(tax_id) AND char_length(tax_id) BETWEEN 1 AND 40));
