/**
 * The compare-and-set filters POST /api/communities/[id]/invoice-logo puts on
 * its update of `communities.invoice_config` (#310).
 *
 * The route reads invoice_config, writes it back with the new logo path, and
 * must not overwrite a settings save that landed in between. Comparing the
 * whole document in one filter put it into the PATCH request's URL, and the
 * API gateway refuses a URL of about 8 KB (414), which a configuration
 * within InvoiceConfigSchema's limits reaches once its notices and seller
 * are filled in. So the comparison is made one top-level section at a time
 * (`invoice_config->branding` and so on, each compared as JSON, an absent
 * one with `is.null`), and only as many sections as fit in GUARD_BUDGET
 * characters of the encoded URL:
 *
 * - `branding`, the section the route changes, always comes first. Its logo
 *   path is one this route wrote (about 110 ASCII characters), and its text
 *   fields are short (200 + 40 + 40 characters), so it fits the budget even
 *   when that text is percent-encoded multibyte. If a stored branding
 *   section is still too long, only its logo_storage_path is compared.
 * - The other sections follow, shortest first, while they fit. Every
 *   configuration the settings save can store today has all of them
 *   compared unless its notices and seller together pass the budget.
 *
 * A section left out is not compared, so a settings save that changes only
 * that section between the route's read and its write is overwritten by the
 * route's copy; `complete` says when that can happen. Closing it needs the
 * comparison or the write to happen in the database (a function that sets
 * only the logo key, or a version column), which takes a migration.
 *
 * Wrong once the gateway's URL limit drops below GUARD_BUDGET plus the rest
 * of the URL, or InvoiceConfigSchema's branding limits grow past it: revisit
 * the budget then.
 */

/** The top-level sections of invoice_config (InvoiceConfigSchema's keys). */
export const INVOICE_CONFIG_SECTIONS = ["branding", "seller", "payment", "tax", "notices"] as const;

/**
 * Most characters the encoded filters may take, leaving room under the
 * gateway's ~8 KB URL limit for the path, `id=eq.<uuid>` and `select=id`.
 */
export const GUARD_BUDGET = 5000;

export type ConfigGuard =
  | { column: string; op: "eq"; value: string }
  | { column: string; op: "is"; value: null };

const COLUMN = "invoice_config";
/** A key PostgREST takes in a JSON path unquoted. */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The characters a guard adds to the URL, as supabase-js encodes it. */
export function guardLength(guard: ConfigGuard): number {
  const value = guard.op === "eq" ? `eq.${guard.value}` : "is.null";
  return new URLSearchParams([[guard.column, value]]).toString().length + 1;
}

function sectionGuard(config: Record<string, unknown>, key: string): ConfigGuard {
  const column = `${COLUMN}->${key}`;
  return key in config && config[key] !== undefined
    ? { column, op: "eq", value: JSON.stringify(config[key]) }
    : { column, op: "is", value: null };
}

/**
 * The filters that compare the stored invoice_config with `config`, the
 * value the route read, and whether they compare all of it.
 */
export function invoiceConfigGuards(config: unknown): { guards: ConfigGuard[]; complete: boolean } {
  if (!isRecord(config)) {
    // Not an object (written outside the schema): compare it whole if it fits.
    const whole: ConfigGuard = { column: COLUMN, op: "eq", value: JSON.stringify(config) };
    return guardLength(whole) <= GUARD_BUDGET ? { guards: [whole], complete: true } : { guards: [], complete: false };
  }

  const guards: ConfigGuard[] = [];
  let used = 0;
  let complete = true;

  const branding = sectionGuard(config, "branding");
  if (guardLength(branding) <= GUARD_BUDGET) {
    guards.push(branding);
    used += guardLength(branding);
  } else {
    const path = isRecord(config.branding) ? config.branding.logo_storage_path : undefined;
    const column = `${COLUMN}->branding->>logo_storage_path`;
    const logo: ConfigGuard = typeof path === "string" ? { column, op: "eq", value: path } : { column, op: "is", value: null };
    guards.push(logo);
    used += guardLength(logo);
    complete = false;
  }

  const keys = new Set<string>(INVOICE_CONFIG_SECTIONS);
  for (const key of Object.keys(config)) keys.add(key);
  keys.delete("branding");
  const others: ConfigGuard[] = [];
  for (const key of keys) {
    if (!PLAIN_KEY.test(key)) {
      complete = false;
      continue;
    }
    others.push(sectionGuard(config, key));
  }
  others.sort((a, b) => guardLength(a) - guardLength(b));
  for (const guard of others) {
    const length = guardLength(guard);
    if (used + length > GUARD_BUDGET) {
      complete = false;
      continue;
    }
    guards.push(guard);
    used += length;
  }
  return { guards, complete };
}
