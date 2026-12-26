/**
 * Where a document MGM recorded opens in the books (RFC #494 § 6.3): the
 * desk's page for it, `<address>/app/customer/<name>` or
 * `<address>/app/sales-invoice/<name>`. The address has passed the same
 * validator every call to the books does (validateBackendUrl, amendment 9)
 * and is https, or there is no link. Pure.
 */
import { validateBackendUrl } from "@/lib/openems/backend-url";

const DESK_PATHS: Readonly<Record<string, string>> = {
  Customer: "customer",
  "Sales Invoice": "sales-invoice",
};

export function documentUrl(baseUrl: string, doctype: string, name: string): string | null {
  const path = DESK_PATHS[doctype];
  if (!path || name.length === 0) return null;
  const checked = validateBackendUrl(`${baseUrl.replace(/\/+$/, "")}/app/${path}/${encodeURIComponent(name)}`);
  if (!checked.ok || !checked.url.startsWith("https://")) return null;
  return checked.url;
}
