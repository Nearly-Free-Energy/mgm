/**
 * errors.ts — the closed list of ways a call to an organization's ERPNext
 * can fail (RFC #494 § 6 item 2, § 14 amendments 9 and 10).
 *
 * The books may answer an error with another customer's name in it, so
 * nothing the books say in words leaves this directory: a failure is one of
 * these codes, with a message written here. A caller stores and shows the
 * code and this message, never a response body.
 */

export const ERPNEXT_ERROR_MESSAGES = {
  erpnext_url_refused: "The saved address of the books is not one MGM will call.",
  erpnext_unreachable: "The books could not be reached.",
  erpnext_timeout: "The books did not answer in time.",
  erpnext_redirected: "The books answered with a redirect, which MGM does not follow.",
  erpnext_unauthorized: "The books refused the API key.",
  erpnext_forbidden: "The API key's user is not allowed to do this in the books.",
  erpnext_not_found: "The books have no such record.",
  erpnext_duplicate: "The books already hold a record with this source id.",
  erpnext_rejected: "The books refused the record.",
  erpnext_unavailable: "The books answered with a server error.",
  erpnext_bad_response: "The books answered in a form MGM does not read.",
} as const;

export type ErpnextErrorCode = keyof typeof ERPNEXT_ERROR_MESSAGES;

export class ErpnextError extends Error {
  readonly code: ErpnextErrorCode;
  /**
   * The books' error answer named a Frappe exception class (`exc_type`), so
   * Frappe itself answered and not something in front of it, such as a web
   * firewall, a proxy or a maintenance page, which answer the same statuses
   * in their own words. A flag only: the class name itself is not kept.
   * False for every failure that is not an error answer.
   */
  readonly frappeException: boolean;

  constructor(code: ErpnextErrorCode, options: { frappeException?: boolean } = {}) {
    super(ERPNEXT_ERROR_MESSAGES[code]);
    this.name = "ErpnextError";
    this.code = code;
    this.frappeException = options.frappeException ?? false;
  }
}

/** Failures a later run may get past with no person's help. */
export function isTransient(code: ErpnextErrorCode): boolean {
  return code === "erpnext_unreachable" || code === "erpnext_timeout" || code === "erpnext_unavailable";
}
