/**
 * connection-test.ts — what the ERPNext connection test checks (RFC #494
 * § 5.1, § 5.3, § 14 amendments 5 and 10; the decisions of 14 December
 * 2026 on #494).
 *
 * It signs in, then reads whether the books are set up for MGM: the
 * company, the custom fields MGM keys its documents by and the naming
 * series reserved for MGM's invoices. It reports what is missing and stops;
 * MGM never changes the books' setup itself. Every call is a read.
 *
 * Pure apart from the client it is handed: no database, no clock, no
 * server-only import. What it answers is closed codes only; nothing the
 * books said in words, not even the user name the key signs in as, leaves
 * it.
 */
import type { CallOptions, ErpnextClient, ErpnextDoctypeMeta } from "./client";
import { ErpnextError, type ErpnextErrorCode } from "./errors";
import { INVOICE_NUMBER_FIELD, SOURCE_ID_FIELD } from "./source-id";

/**
 * Each way the books can be set up short of what MGM needs, in the words a
 * test's answer is built from (describeFindings). A finding about one
 * doctype says what that doctype still needs, so an answer names the
 * doctype once for all of its findings; the other two are sentences of
 * their own. They are short on purpose: a failed test's `error` must reach
 * a person whole, and the GUI host keeps only its first 300 characters
 * (failureOf in src/lib/gui/host/client/invoke.ts), so
 * __tests__/responses.test.ts checks every combination a test can report
 * against that limit; if the host keeps more or fewer, revisit both. The
 * plugin page (docs/plugins/erpnext.md) says what to do about each.
 */
export const CONNECTION_FINDINGS = {
  integration_user_is_administrator: { of: null, words: "Use an integration user's key, not Administrator's." },
  company_missing: { of: null, words: "That user reads no company of exactly this name." },
  customer_source_id_missing: { of: "Customer", words: "a Data field mgm_source_id" },
  customer_source_id_not_unique: { of: "Customer", words: "mgm_source_id marked unique" },
  invoice_source_id_missing: { of: "Sales Invoice", words: "a Data field mgm_source_id" },
  invoice_source_id_not_unique: { of: "Sales Invoice", words: "mgm_source_id marked unique" },
  invoice_number_missing: { of: "Sales Invoice", words: "a field mgm_invoice_number" },
  invoice_naming_series_missing: { of: "Sales Invoice", words: "MGM's naming series" },
} as const satisfies Record<string, { of: string | null; words: string }>;

export type ConnectionFinding = keyof typeof CONNECTION_FINDINGS;

/** "a", "a and b", "a, b and c". */
function listed(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The findings as sentences, in the order given: each finding of its own
 * as written, and each doctype's findings as one sentence of what it needs
 * ("Sales Invoice needs a field mgm_invoice_number and MGM's naming
 * series."), where its first finding falls. Empty for no findings.
 */
export function describeFindings(findings: readonly ConnectionFinding[]): string {
  const parts: ({ sentence: string } | { of: string; needs: string[] })[] = [];
  for (const finding of findings) {
    const { of, words } = CONNECTION_FINDINGS[finding];
    if (of === null) {
      parts.push({ sentence: words });
      continue;
    }
    const part = parts.find((p) => "of" in p && p.of === of);
    if (part && "needs" in part) part.needs.push(words);
    else parts.push({ of, needs: [words] });
  }
  return parts.map((p) => ("sentence" in p ? p.sentence : `${p.of} needs ${listed(p.needs)}.`)).join(" ");
}

/** Where a test stopped on an error: signing in, or reading the setup after it. */
export type ConnectionTestStep = "login" | "setup";

export type ConnectionTestResult = {
  /** Setup gaps found before any error; empty when the books are set up. */
  findings: ConnectionFinding[];
  /**
   * The call that failed, if one did. The test stops at the first.
   * `frappeException` is ErpnextError's flag: Frappe itself named the
   * exception, so the refusal is the books' and not something in front of
   * them.
   */
  error?: { code: ErpnextErrorCode; step: ConnectionTestStep; frappeException: boolean };
};

/** The calls the test makes; an ErpnextClient has them. */
export type ConnectionTestClient = Pick<ErpnextClient, "loggedUser" | "list" | "doctypeMeta">;

export type ConnectionTestInput = {
  /** The company named on the connection. */
  company: string;
  /** The naming series MGM's invoices take (MGM_INVOICE_SERIES). */
  invoiceSeries: string;
  /** Ends every call at the test's overall deadline. */
  signal?: AbortSignal;
};

/** Frappe's name for the user an API key may sign in as but MGM's must not (§ 5.2). */
const ADMINISTRATOR = "Administrator";

/** Frappe's standard naming of a Sales Invoice: by the series chosen on it. */
const NAMED_BY_SERIES = "naming_series:";

function fieldOf(meta: ErpnextDoctypeMeta, fieldname: string) {
  return meta.fields.find((f) => f.fieldname === fieldname);
}

/** The source id field's two findings for one doctype, at most one of them. */
function sourceIdFindings(
  meta: ErpnextDoctypeMeta,
  missing: ConnectionFinding,
  notUnique: ConnectionFinding
): ConnectionFinding[] {
  const field = fieldOf(meta, SOURCE_ID_FIELD);
  if (!field || field.fieldtype !== "Data") return [missing];
  return field.unique ? [] : [notUnique];
}

/**
 * Whether Customer and Sales Invoice still carry `mgm_source_id` as a
 * unique Data field: at most one finding for each, by the test's own rule
 * (sourceIdFindings). Nothing being created twice rests on that field being
 * unique in the books (RFC § 5.3), so the erpnext-sync job checks it on
 * every run before it claims anything (./sync-org.ts, D35), not only when
 * a person presses Test.
 */
export async function checkSourceIdFields(
  client: Pick<ErpnextClient, "doctypeMeta">,
  options: CallOptions = {}
): Promise<ConnectionFinding[]> {
  const customer = await client.doctypeMeta("Customer", options);
  const invoice = await client.doctypeMeta("Sales Invoice", options);
  return [
    ...sourceIdFindings(customer, "customer_source_id_missing", "customer_source_id_not_unique"),
    ...sourceIdFindings(invoice, "invoice_source_id_missing", "invoice_source_id_not_unique"),
  ];
}

function seriesSetUp(meta: ErpnextDoctypeMeta, series: string): boolean {
  const field = fieldOf(meta, "naming_series");
  if (!field || meta.autoname !== NAMED_BY_SERIES) return false;
  const options = (field.options ?? "").split("\n").map((s) => s.trim());
  return options.includes(series);
}

/**
 * Runs the test. A failed call stops it, since a list of gaps read only in
 * part would mislead; the findings read before it are kept.
 */
export async function runConnectionTest(
  client: ConnectionTestClient,
  input: ConnectionTestInput
): Promise<ConnectionTestResult> {
  const findings: ConnectionFinding[] = [];
  const options: CallOptions = input.signal ? { signal: input.signal } : {};
  let step: ConnectionTestStep = "login";
  try {
    const user = await client.loggedUser(options);
    if (user === ADMINISTRATOR) findings.push("integration_user_is_administrator");
    step = "setup";

    // The filter is matched by the books' database, which ignores case, so
    // the name is compared again here.
    const companies = await client.list(
      "Company",
      { fields: ["name"], filters: { name: input.company }, limit: 2 },
      options
    );
    if (!(companies.length === 1 && companies[0].name === input.company)) findings.push("company_missing");

    const customer = await client.doctypeMeta("Customer", options);
    findings.push(...sourceIdFindings(customer, "customer_source_id_missing", "customer_source_id_not_unique"));

    const invoice = await client.doctypeMeta("Sales Invoice", options);
    findings.push(...sourceIdFindings(invoice, "invoice_source_id_missing", "invoice_source_id_not_unique"));
    if (!fieldOf(invoice, INVOICE_NUMBER_FIELD)) findings.push("invoice_number_missing");
    if (!seriesSetUp(invoice, input.invoiceSeries)) findings.push("invoice_naming_series_missing");
  } catch (error) {
    if (error instanceof ErpnextError) {
      return { findings, error: { code: error.code, step, frappeException: error.frappeException } };
    }
    throw error;
  }
  return { findings };
}

/**
 * The codes that, answered when signing in, say for certain that the saved
 * connection cannot work as it is: the books refused the key, or the
 * address is one MGM will not call.
 */
const DEFINITE_AT_LOGIN: ReadonlySet<ErpnextErrorCode> = new Set(["erpnext_unauthorized", "erpnext_url_refused"]);

/**
 * The codes that, answered when signing in, are as certain only when
 * Frappe itself named the exception (ErpnextError.frappeException): the
 * books refused the key's user, or have nothing at the saved address. A web
 * firewall, a bot check or a maintenance page in front of the books answers
 * the same 403 or 404 without one, and says nothing about the setup.
 */
const DEFINITE_AT_LOGIN_FROM_FRAPPE: ReadonlySet<ErpnextErrorCode> = new Set([
  "erpnext_forbidden",
  "erpnext_not_found",
]);

function definiteAtLogin(error: NonNullable<ConnectionTestResult["error"]>): boolean {
  if (error.step !== "login") return false;
  if (DEFINITE_AT_LOGIN.has(error.code)) return true;
  return error.frappeException && DEFINITE_AT_LOGIN_FROM_FRAPPE.has(error.code);
}

/**
 * What the test records for the connection it tested
 * (fn_erpnext_connection_verified): true when it passed, false only when
 * the result is definite (a finding, or a definite refusal when signing
 * in, DEFINITE_AT_LOGIN and DEFINITE_AT_LOGIN_FROM_FRAPPE), and null,
 * record nothing, otherwise.
 *
 * Recording false clears a connection's verification, and the posting job
 * takes no organization whose connection is unverified. A timeout, books
 * that cannot be reached or a server error (isTransient), and an answer MGM
 * could not read, a redirect, a 403 or 404 that Frappe did not answer
 * itself, or a refusal it cannot tell the reason of, say nothing certain
 * about the setup: recording false for them would stop posting for a
 * connection that works whenever the books were briefly down, or behind a
 * firewall's check, when someone pressed Test. So they leave the recorded state as it was and
 * the test answers only the code. An error after signing in (a forbidden
 * Company read, say) is likewise not recorded; its finding-like cases are
 * answered as the code, and the job meets the same refusal itself. If the
 * job ever trusts verified_version as proof the setup is still complete,
 * revisit this.
 */
export function verificationOf(result: ConnectionTestResult): boolean | null {
  // A gap read before a failed call is as certain as one read without it.
  if (result.findings.length > 0) return false;
  if (result.error) {
    return definiteAtLogin(result.error) ? false : null;
  }
  return true;
}
