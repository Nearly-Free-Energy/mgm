/**
 * The ids the ERPNext plugin's surface goes by (RFC #494 § 6.3), and the
 * pages and links it builds. Pure, so the models, the loaders, the examples
 * and the contribution (../surface.ts) spell them one way.
 */
import type { Href } from "@/lib/gui/contract";

export const SETUP_VIEW = "erpnext.setup";
export const MAPPING_VIEW = "erpnext.mapping";
export const POSTINGS_VIEW = "erpnext.postings";
export const ATTENTION_SIGNAL = "erpnext.attention";

/**
 * The plugin's own entity kind: one posting, by its id. The retry action
 * binds it, and the host resolves it to its organization through
 * postingOrganization (./entities.ts). No page names it.
 */
export const POSTING_ENTITY_KIND = "erpnext.posting" as const;

/** The actions' ids and titles; ERPNEXT_SURFACE (../surface.ts) defines them. */
export const SAVE_CONNECTION_ACTION = { id: "erpnext.save-connection", title: "Save the ERPNext connection" } as const;
export const TEST_CONNECTION_ACTION = { id: "erpnext.test-connection", title: "Test the ERPNext connection" } as const;
export const SAVE_MAPPING_ACTION = { id: "erpnext.save-mapping", title: "Save the ERPNext account mapping" } as const;
export const SAVE_SELECTION_ACTION = { id: "erpnext.save-selection", title: "Choose what MGM records in ERPNext" } as const;
export const RETRY_POSTING_ACTION = { id: "erpnext.retry-posting", title: "Retry now" } as const;

/** The link ids. */
export const DOCUMENT_LINK = "erpnext.document" as const;
export const SETUP_LINK = "erpnext.back" as const;

export const setupHref = (organizationId: string): Href => `/organizations/${organizationId}/erpnext`;
export const mappingHref = (organizationId: string): Href => `/organizations/${organizationId}/erpnext/mapping`;

export function postingsHref(organizationId: string, query: { show?: string; after?: string } = {}): Href {
  const search = new URLSearchParams();
  if (query.show) search.set("show", query.show);
  if (query.after) search.set("after", query.after);
  const text = search.toString();
  return `/organizations/${organizationId}/erpnext/postings${text ? `?${text}` : ""}`;
}

/** The posting's "Open in ERPNext": a route that answers with a redirect to the books. */
export const documentHref = (organizationId: string, postingId: string): Href =>
  `/api/organizations/${organizationId}/erpnext/postings/${postingId}/document`;

/** The way back to the setup page from the pages that hang off it, which a GUI's tabs do not show from there. */
export const setupLink = (organizationId: string) =>
  ({ id: SETUP_LINK, label: "ERPNext setup", href: setupHref(organizationId) }) as const;
