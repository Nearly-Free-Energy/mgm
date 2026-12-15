/**
 * client.ts — MGM's calls to an organization's ERPNext (RFC #494 § 5).
 *
 * MGM starts every call; the books never call MGM. A call signs in with the
 * integration user's API key and secret (`Authorization: token key:secret`).
 *
 * Three rules hold for every call:
 *
 *   1. The exact string handed to `fetch` has passed the backend URL
 *      validator (`@/lib/openems/backend-url`, § 14 amendment 9), and is
 *      `https`. That validator refuses a query string, so no call here has
 *      one: a filtered list is a `POST` to `frappe.client.get_list` with the
 *      filter in its body, and a submit is a `POST` to
 *      `frappe.client.submit`. If the validator starts allowing a query
 *      string, nothing here needs to change; if it stops being run on what
 *      `fetch` receives, this rule is no longer true.
 *   2. A redirect is never followed, so a host that passed the validator
 *      cannot hand the request, and the key, to another.
 *   3. Nothing the books say in words is returned or thrown: a failure is an
 *      `ErpnextError` with a closed code (./errors.ts). Of an error body
 *      only Frappe's exception class name is read, and only to compare it
 *      with names written here.
 *
 * The validator lets `localhost` and `*.localhost` through, for OpenEMS
 * development; this client refuses them too, since an organization's books
 * are never on MGM's own host. If the validator starts refusing those names
 * itself, that check here only repeats it.
 *
 * The validator does not resolve names (its own header says so). That limit
 * is accepted for this client by § 14 amendment 9, because a caller stores
 * no response body and answers only closed codes.
 */

import { validateBackendUrl } from "@/lib/openems/backend-url";
import { ErpnextError } from "./errors";
import { SOURCE_ID_FIELD } from "./source-id";

export type ErpnextConnection = {
  /** The books' address, as saved: `https://books.example.com`. */
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
};

export type ErpnextClientOptions = {
  /** For tests. */
  fetch?: typeof fetch;
  /** Each call's own time limit. A job sets it below its lease's margin (CLAUDE.md, worker routes). */
  timeoutMs?: number;
};

export type CallOptions = { signal?: AbortSignal };

/** A document as the books return it. */
export type ErpnextDoc = Record<string, unknown> & { name: string };

export const DEFAULT_TIMEOUT_MS = 10_000;

/** The largest answer read. A list here asks for a few fields of a few rows. */
const MAX_RESPONSE_CHARS = 2_000_000;

/** Frappe's exception classes for a unique field that already holds the value. */
const DUPLICATE_EXCEPTIONS = new Set(["DuplicateEntryError", "UniqueValidationError"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDoc(value: unknown): value is ErpnextDoc {
  return isRecord(value) && typeof value.name === "string" && value.name !== "";
}

export class ErpnextClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    private readonly connection: ErpnextConnection,
    options: ErpnextClientOptions = {}
  ) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** The user the API key signs in as. */
  async loggedUser(options: CallOptions = {}): Promise<string> {
    const user = await this.call("GET", "/api/method/frappe.auth.get_logged_user", undefined, options);
    if (typeof user !== "string" || user === "") throw new ErpnextError("erpnext_bad_response");
    return user;
  }

  /** One document by its name in the books. */
  async getDoc(doctype: string, name: string, options: CallOptions = {}): Promise<ErpnextDoc> {
    const doc = await this.call(
      "GET",
      `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`,
      undefined,
      options
    );
    if (!isDoc(doc)) throw new ErpnextError("erpnext_bad_response");
    return doc;
  }

  /** The named fields of the documents a filter matches. */
  async list(
    doctype: string,
    query: { fields: readonly string[]; filters: Record<string, string | number>; limit: number },
    options: CallOptions = {}
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.call(
      "POST",
      "/api/method/frappe.client.get_list",
      { doctype, fields: query.fields, filters: query.filters, limit_page_length: query.limit },
      options
    );
    if (!Array.isArray(rows) || !rows.every(isRecord)) throw new ErpnextError("erpnext_bad_response");
    return rows;
  }

  /**
   * The document that carries a source id, or null. The field is unique in
   * the books, so more than one is an answer MGM does not read.
   */
  async findBySourceId(
    doctype: string,
    sourceId: string,
    fields: readonly string[],
    options: CallOptions = {}
  ): Promise<ErpnextDoc | null> {
    const rows = await this.list(
      doctype,
      { fields: ["name", SOURCE_ID_FIELD, ...fields], filters: { [SOURCE_ID_FIELD]: sourceId }, limit: 2 },
      options
    );
    if (rows.length === 0) return null;
    const [row] = rows;
    // Checked again here: a filter the books ignored would otherwise hand
    // back somebody else's document as this one.
    if (rows.length > 1 || !isDoc(row) || row[SOURCE_ID_FIELD] !== sourceId) {
      throw new ErpnextError("erpnext_bad_response");
    }
    return row;
  }

  /**
   * Creates a document as a draft, which posts nothing to the ledger.
   * `erpnext_duplicate` means the source id is already there: look again.
   */
  async insertDraft(
    doctype: string,
    fields: Record<string, unknown>,
    options: CallOptions = {}
  ): Promise<ErpnextDoc> {
    const doc = await this.call(
      "POST",
      `/api/resource/${encodeURIComponent(doctype)}`,
      { ...fields, docstatus: 0 },
      options
    );
    if (!isDoc(doc)) throw new ErpnextError("erpnext_bad_response");
    return doc;
  }

  /** Changes the named fields of a document. */
  async update(
    doctype: string,
    name: string,
    fields: Record<string, unknown>,
    options: CallOptions = {}
  ): Promise<ErpnextDoc> {
    const doc = await this.call(
      "PUT",
      `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`,
      fields,
      options
    );
    if (!isDoc(doc)) throw new ErpnextError("erpnext_bad_response");
    return doc;
  }

  /** Submits a draft, as read: the books refuse one that changed since. */
  async submit(draft: ErpnextDoc, options: CallOptions = {}): Promise<ErpnextDoc> {
    const doc = await this.call("POST", "/api/method/frappe.client.submit", { doc: draft }, options);
    if (!isDoc(doc)) throw new ErpnextError("erpnext_bad_response");
    return doc;
  }

  private async call(
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown,
    options: CallOptions
  ): Promise<unknown> {
    const checked = validateBackendUrl(this.connection.baseUrl.replace(/\/+$/, "") + path);
    if (!checked.ok || !checked.url.startsWith("https://") || isLocalhostName(new URL(checked.url).hostname)) {
      throw new ErpnextError("erpnext_url_refused");
    }

    const ownTimeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, ownTimeout]) : ownTimeout;

    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(checked.url, {
        method,
        redirect: "manual",
        signal,
        headers: {
          Authorization: `token ${this.connection.apiKey}:${this.connection.apiSecret}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      text = await response.text();
    } catch {
      // The cause is dropped on purpose: a fetch error can quote the address.
      throw new ErpnextError(ownTimeout.aborted ? "erpnext_timeout" : "erpnext_unreachable");
    }

    if (text.length > MAX_RESPONSE_CHARS) throw new ErpnextError("erpnext_bad_response");

    let parsed: unknown;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      parsed = undefined;
    }

    if (response.status >= 200 && response.status < 300) {
      if (!isRecord(parsed)) throw new ErpnextError("erpnext_bad_response");
      // A resource call answers under `data`, a method call under `message`.
      return path.startsWith("/api/resource/") ? parsed.data : parsed.message;
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new ErpnextError("erpnext_redirected");
    }
    const exception = isRecord(parsed) && typeof parsed.exc_type === "string" ? parsed.exc_type : "";
    if (response.status === 409 || DUPLICATE_EXCEPTIONS.has(exception)) throw new ErpnextError("erpnext_duplicate");
    if (response.status === 401) throw new ErpnextError("erpnext_unauthorized");
    if (response.status === 403) throw new ErpnextError("erpnext_forbidden");
    if (response.status === 404) throw new ErpnextError("erpnext_not_found");
    if (response.status >= 500) throw new ErpnextError("erpnext_unavailable");
    throw new ErpnextError("erpnext_rejected");
  }
}

/** `localhost`, a name under it, or either with the root's trailing dot. */
function isLocalhostName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/, "");
  return name === "localhost" || name.endsWith(".localhost");
}
