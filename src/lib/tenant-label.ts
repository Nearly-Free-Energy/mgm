/**
 * The label a staff table gives a tenant's row: the tenant's name, and the
 * unit label beside it when the tenant has one, so that two tenants with the
 * same name (one company renting several units) can be told apart (#238 § 7).
 * A blank unit label leaves the name alone.
 */
export function tenantRowLabel(displayName: string, unitLabel: string | null | undefined): string {
  const unit = unitLabel?.trim();
  return unit ? `${displayName} · ${unit}` : displayName;
}
