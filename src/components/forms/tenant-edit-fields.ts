import type { Tenant } from "@/lib/types/domain";

/** The tenant columns the dialog reads, and the only ones a page need send to the browser for it. */
export const TENANT_EDIT_FIELDS = [
  "id",
  "display_name",
  "primary_email",
  "primary_phone",
  "address_line1",
  "address_line2",
  "unit_label",
  "address_city",
  "address_region",
  "address_country",
  "address_postal_code",
  "geography_notes",
  "account_number",
  "tax_id",
  "meter_serial",
  "meter_type",
  "customer_type",
] as const satisfies readonly (keyof Tenant)[];

export type TenantEditFields = Pick<Tenant, (typeof TENANT_EDIT_FIELDS)[number]>;

/** The dialog's fields of a tenant row, so a new column is not sent to the browser by default. */
export function pickTenantEditFields(tenant: TenantEditFields): TenantEditFields {
  return Object.fromEntries(TENANT_EDIT_FIELDS.map((key) => [key, tenant[key]])) as TenantEditFields;
}
