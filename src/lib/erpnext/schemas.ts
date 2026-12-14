/**
 * Body schemas for the ERPNext plugin's write actions (RFC #494 § 4.3, § 14
 * amendment 10). The routes under /api/organizations/[id]/erpnext parse with
 * these (parseJsonBody), and ERPNEXT_SURFACE's actions (./surface.ts) take
 * their input from them, so the catalog's schema and the route's parse are
 * one definition: gui-surface.test.ts check 2 holds the two together. A
 * change to a schema's JSON Schema is a new input version: bump its
 * constant (__tests__/schemas.test.ts pins each version's shape).
 *
 * Shape and size only. Whether an address, company, key or secret is one
 * the books can be called with is the database's to decide
 * (fn_erpnext_save_connection, 20261214100000), answered by its own codes
 * with a field (`erpnext_invalid_base_url` and the rest, ./refusals.ts).
 *
 * Client-safe: its only runtime import is zod.
 */
import { z } from "zod";

const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : "Request body must be an object";

const text = (field: string, max: number) =>
  z
    .string({ error: `${field} must be text.` })
    .max(max, { error: `${field} is longer than ${max} characters.` });

/**
 * PUT /api/organizations/[id]/erpnext/connection: save the organization's
 * connection to its books. The organization comes from the path.
 *
 * `api_secret` is write-only: the catalog and the form describe it, and
 * nothing ever shows or prefills it. Left out, or blank, keeps the saved
 * secret, which the database allows only while the address is unchanged
 * (erpnext_secret_required). Any save that passes a secret makes the
 * connection unverified, the same secret included, so a form sends one
 * only when the person typed it.
 */
export const SaveConnectionBody = z.strictObject(
  {
    base_url: text("base_url", 2048).meta({
      title: "Address of the books",
      description: "The https address you sign in to ERPNext at, such as https://books.example.com",
    }),
    company: text("company", 200).meta({
      title: "Company",
      description: "The company in ERPNext the records go to, exactly as ERPNext names it",
    }),
    api_key: text("api_key", 200).meta({
      title: "API key",
      description: "The API key of ERPNext's integration user for MGM",
    }),
    api_secret: text("api_secret", 200)
      .optional()
      .meta({ title: "API secret", description: "Leave blank to keep the saved one.", writeOnly: true }),
  },
  { error: bodyError }
);
export const SAVE_CONNECTION_BODY_VERSION = 1;

/**
 * POST /api/organizations/[id]/erpnext/test: test the saved connection. The
 * organization comes from the path; the body is empty.
 */
export const TestConnectionBody = z.strictObject({}, { error: bodyError });
export const TEST_CONNECTION_BODY_VERSION = 1;

export type SaveConnectionInput = z.infer<typeof SaveConnectionBody>;
