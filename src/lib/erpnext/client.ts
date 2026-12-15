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
 *      with names written here, or to say that Frappe named one at all
 *      (`ErpnextError.frappeException`).
 *
 * The validator lets `localhost` and `*.localhost` through while the OpenEMS
 * development opt-in `MGM_OPENEMS_ALLOW_LOCALHOST=1` is set; this client
 * refuses them whatever that setting, since an organization's books are never
 * on MGM's own host. Keep this check even though the validator refuses those
 * names without the opt-in: it is what refuses them on a development machine
 * that has it on.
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

/** One field of a doctype, as `doctypeMeta` hands it out. */
export type ErpnextField = {
  fieldname: string;
  fieldtype: string;
  unique: boolean;
  /** A Select's choices, one a line, or a Link's doctype; null when unset. */
  options: string | null;
  /** Added in the books (a Custom Field), not shipped with the doctype. */
  isCustom: boolean;
  /** Left out when the desk duplicates or amends a document. */
  noCopy: boolean;
};

/**
 * What `doctypeMeta` hands out of a doctype's meta: how its documents are
 * named and its fields' names and kinds, and nothing else the books send
 * with it (scripts, templates, translations, child tables).
 */
export type ErpnextDoctypeMeta = {
  autoname: string | null;
  fields: ErpnextField[];
};

/**
 * One filter of a list: a field equal to a value, or a field whose value is
 * one of a list of names (Frappe's `["in", [...]]`). Sent in the body, as
 * every filter is (rule 1 above).
 */
export type ListFilter = string | number | readonly ["in", readonly string[]];

/** What a list is ordered by: the documents' names, so a page of a list is the same page each time. */
export type ListOrder = "name asc";

export const DEFAULT_TIMEOUT_MS = 10_000;

/** The largest answer read, in bytes. A list here asks for a few fields of a few rows. */
const MAX_RESPONSE_BYTES = 2_000_000;

/**
 * The largest doctype meta read. `getdoctype` answers with the doctype's
 * scripts, templates and translations and its child tables' metas beside
 * the fields, which for Sales Invoice was estimated, not measured, at
 * 0.5 to 1.5 MB, and grows with the books' language. Measure it on real
 * books before lowering this.
 */
const MAX_META_RESPONSE_BYTES = 8_000_000;

/**
 * The largest error answer read. Of an error only Frappe's exception class
 * name is used, which Frappe sends near the start of a short JSON body; a
 * longer answer is mapped by its status alone, as one that names no
 * exception.
 */
const MAX_ERROR_RESPONSE_BYTES = 64 * 1024;

/**
 * What a Frappe exception class name looks like (`PermissionError`,
 * `DoesNotExistError`): an identifier, short. Anything else in `exc_type`
 * is not read as one.
 */
const EXCEPTION_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** Where a successful answer is read from. */
type AnswerKey = "data" | "message" | "docs";

/** Frappe's exception classes for a unique field that already holds the value. */
const DUPLICATE_EXCEPTIONS = new Set(["DuplicateEntryError", "UniqueValidationError"]);

/**
 * A body as text, or null when it is longer than `maxBytes`. A declared
 * Content-Length over the limit is refused before any of the body is read;
 * otherwise the bytes are counted as they arrive and the read is cancelled
 * as soon as the count passes the limit, so books that stream without end
 * leave no more than the limit in memory, whatever the call's time limit.
 * No body reads as empty.
 */
async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let count = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    count += value.byteLength;
    if (count > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDoc(value: unknown): value is ErpnextDoc {
  return isRecord(value) && typeof value.name === "string" && value.name !== "";
}

/** Frappe's checkboxes: 0 or 1, sometimes a boolean, absent when unset. */
function flag(value: unknown): boolean {
  if (value === undefined || value === null || value === 0 || value === false) return false;
  if (value === 1 || value === true) return true;
  throw new ErpnextError("erpnext_bad_response");
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ErpnextError("erpnext_bad_response");
  return value;
}

/**
 * The meta of `doctype` out of `getdoctype`'s `docs`, whose first entry is
 * the doctype asked for and the rest its child tables. Only the keys
 * `ErpnextDoctypeMeta` names are copied. An entry with no field name (some
 * layout breaks in older books have none) cannot be one MGM checks, so it
 * is left out; every other entry must have the kinds Frappe gives.
 */
function parseMeta(doctype: string, docs: unknown): ErpnextDoctypeMeta {
  if (!Array.isArray(docs) || docs.length === 0) throw new ErpnextError("erpnext_bad_response");
  const [meta] = docs;
  if (!isRecord(meta) || meta.name !== doctype || !Array.isArray(meta.fields)) {
    throw new ErpnextError("erpnext_bad_response");
  }
  const fields: ErpnextField[] = [];
  for (const field of meta.fields) {
    if (!isRecord(field)) throw new ErpnextError("erpnext_bad_response");
    if (typeof field.fieldname !== "string" || field.fieldname === "") continue;
    if (typeof field.fieldtype !== "string") throw new ErpnextError("erpnext_bad_response");
    fields.push({
      fieldname: field.fieldname,
      fieldtype: field.fieldtype,
      unique: flag(field.unique),
      options: optionalText(field.options),
      isCustom: flag(field.is_custom_field),
      noCopy: flag(field.no_copy),
    });
  }
  return { autoname: optionalText(meta.autoname), fields };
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

  /**
   * How a doctype's documents are named and what fields it has, custom
   * fields and the books' own changes to a field (Property Setters, such as
   * the naming series added in Document Naming Settings) included. Read
   * through `frappe.desk.form.load.getdoctype`, which any signed-in user may
   * call, so the integration user needs no read of Custom Field or Property
   * Setter. It answers under `docs`, not `message`.
   */
  async doctypeMeta(doctype: string, options: CallOptions = {}): Promise<ErpnextDoctypeMeta> {
    const docs = await this.call(
      "POST",
      "/api/method/frappe.desk.form.load.getdoctype",
      { doctype },
      options,
      { answer: "docs", maxBytes: MAX_META_RESPONSE_BYTES }
    );
    return parseMeta(doctype, docs);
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

  /** The named fields of the documents a filter matches, at most `limit`, in `orderBy`'s order when given. */
  async list(
    doctype: string,
    query: { fields: readonly string[]; filters: Record<string, ListFilter>; limit: number; orderBy?: ListOrder },
    options: CallOptions = {}
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.call(
      "POST",
      "/api/method/frappe.client.get_list",
      {
        doctype,
        fields: query.fields,
        filters: query.filters,
        limit_page_length: query.limit,
        ...(query.orderBy ? { order_by: query.orderBy } : {}),
      },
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
    options: CallOptions,
    read: { answer?: AnswerKey; maxBytes?: number } = {}
  ): Promise<unknown> {
    const checked = validateBackendUrl(this.connection.baseUrl.replace(/\/+$/, "") + path);
    if (!checked.ok || !checked.url.startsWith("https://") || isLocalhostName(new URL(checked.url).hostname)) {
      throw new ErpnextError("erpnext_url_refused");
    }

    const ownTimeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, ownTimeout]) : ownTimeout;

    let response: Response;
    let text: string | null;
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
      const succeeded = response.status >= 200 && response.status < 300;
      text = await readCapped(
        response,
        succeeded ? (read.maxBytes ?? MAX_RESPONSE_BYTES) : MAX_ERROR_RESPONSE_BYTES
      );
    } catch {
      // The cause is dropped on purpose: a fetch error can quote the address.
      // A caller's own deadline (an AbortSignal.timeout it passed) is a
      // timeout too; a caller that stopped the call for another reason is not.
      const callerTimedOut =
        options.signal?.aborted === true &&
        options.signal.reason instanceof Error &&
        options.signal.reason.name === "TimeoutError";
      throw new ErpnextError(ownTimeout.aborted || callerTimedOut ? "erpnext_timeout" : "erpnext_unreachable");
    }

    let parsed: unknown;
    try {
      parsed = text === null || text === "" ? null : JSON.parse(text);
    } catch {
      parsed = undefined;
    }

    if (response.status >= 200 && response.status < 300) {
      if (text === null || !isRecord(parsed)) throw new ErpnextError("erpnext_bad_response");
      // A resource call answers under `data`, a method call under `message`,
      // unless the method answers under a key of its own (getdoctype: `docs`).
      const answer = read.answer ?? (path.startsWith("/api/resource/") ? "data" : "message");
      return parsed[answer];
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new ErpnextError("erpnext_redirected");
    }
    // An error answer longer than its limit reads as one naming no exception.
    const exception =
      isRecord(parsed) && typeof parsed.exc_type === "string" && EXCEPTION_NAME.test(parsed.exc_type)
        ? parsed.exc_type
        : "";
    const fromFrappe = { frappeException: exception !== "" };
    if (response.status === 409 || DUPLICATE_EXCEPTIONS.has(exception)) {
      throw new ErpnextError("erpnext_duplicate", fromFrappe);
    }
    if (response.status === 401) throw new ErpnextError("erpnext_unauthorized", fromFrappe);
    if (response.status === 403) throw new ErpnextError("erpnext_forbidden", fromFrappe);
    if (response.status === 404) throw new ErpnextError("erpnext_not_found", fromFrappe);
    if (response.status >= 500) throw new ErpnextError("erpnext_unavailable", fromFrappe);
    throw new ErpnextError("erpnext_rejected", fromFrappe);
  }
}

/** `localhost`, a name under it, or either with the root's trailing dot. */
function isLocalhostName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/, "");
  return name === "localhost" || name.endsWith(".localhost");
}
