import { describe, expect, it, vi } from "vitest";
import { ErpnextClient } from "../client";
import { ERPNEXT_ERROR_MESSAGES, ErpnextError, isTransient, type ErpnextErrorCode } from "../errors";
import { sourceId } from "../source-id";

const ORG = "11111111-1111-4111-8111-111111111111";
const BILL = "22222222-2222-4222-8222-222222222222";
const SOURCE = sourceId(ORG, "sales_invoice", BILL);
const SECRET_TEXT = "Kato Holdings owes 4,216,800";

type Call = { url: string; init: RequestInit };

function clientWith(
  answer: (call: Call) => Response | Promise<Response>,
  baseUrl = "https://books.example.com/"
) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return answer(call);
  });
  const client = new ErpnextClient(
    { baseUrl, apiKey: "key", apiSecret: "secret" },
    { fetch: fetchImpl as unknown as typeof fetch, timeoutMs: 50 }
  );
  return { client, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function errorOf(promise: Promise<unknown>): Promise<ErpnextError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ErpnextError);
    const e = error as ErpnextError;
    // Nothing the books said is in what a caller can store or show.
    expect(e.message).toBe(ERPNEXT_ERROR_MESSAGES[e.code]);
    expect(JSON.stringify(e) + e.message + String(e.cause ?? "")).not.toContain(SECRET_TEXT);
    return e;
  }
  throw new Error("expected the call to fail");
}

async function codeOf(promise: Promise<unknown>): Promise<ErpnextErrorCode> {
  return (await errorOf(promise)).code;
}

describe("ErpnextClient", () => {
  it("signs in with the key and secret, follows no redirect and sends no query string", async () => {
    const { client, calls } = clientWith(() => json({ message: "mgm@books.example.com" }));
    await expect(client.loggedUser()).resolves.toBe("mgm@books.example.com");
    expect(calls[0].url).toBe("https://books.example.com/api/method/frappe.auth.get_logged_user");
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("token key:secret");
  });

  it("looks a document up by its source id in a POST body", async () => {
    const { client, calls } = clientWith(() =>
      json({ message: [{ name: "MGM-0001", mgm_source_id: SOURCE, docstatus: 0 }] })
    );
    const doc = await client.findBySourceId("Sales Invoice", SOURCE, ["docstatus"]);
    expect(doc?.name).toBe("MGM-0001");
    expect(calls[0].url).toBe("https://books.example.com/api/method/frappe.client.get_list");
    expect(calls[0].url).not.toContain("?");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      doctype: "Sales Invoice",
      fields: ["name", "mgm_source_id", "docstatus"],
      filters: { mgm_source_id: SOURCE },
      limit_page_length: 2,
    });
  });

  it("sends a list's filter of names and its order in the POST body, with no query string", async () => {
    const { client, calls } = clientWith(() => json({ message: [{ name: "Debtors - EE", is_group: 0 }] }));
    const rows = await client.list("Account", {
      fields: ["name", "is_group"],
      filters: { name: ["in", ["Debtors - EE", "Sales - EE"]], company: "Example Energy Ltd", disabled: 0 },
      limit: 2,
      orderBy: "name asc",
    });
    expect(rows).toEqual([{ name: "Debtors - EE", is_group: 0 }]);
    expect(calls[0].url).toBe("https://books.example.com/api/method/frappe.client.get_list");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      doctype: "Account",
      fields: ["name", "is_group"],
      filters: { name: ["in", ["Debtors - EE", "Sales - EE"]], company: "Example Energy Ltd", disabled: 0 },
      limit_page_length: 2,
      order_by: "name asc",
    });
  });

  it("answers null when nothing carries the source id", async () => {
    const { client } = clientWith(() => json({ message: [] }));
    await expect(client.findBySourceId("Customer", SOURCE, [])).resolves.toBeNull();
  });

  it("refuses a lookup that answers another source id, or two documents", async () => {
    const other = clientWith(() => json({ message: [{ name: "X", mgm_source_id: "mgm:other" }] }));
    expect(await codeOf(other.client.findBySourceId("Customer", SOURCE, []))).toBe("erpnext_bad_response");
    const two = clientWith(() =>
      json({ message: [{ name: "A", mgm_source_id: SOURCE }, { name: "B", mgm_source_id: SOURCE }] })
    );
    expect(await codeOf(two.client.findBySourceId("Customer", SOURCE, []))).toBe("erpnext_bad_response");
  });

  it("creates a draft, whatever docstatus the fields name", async () => {
    const { client, calls } = clientWith(() => json({ data: { name: "MGM-0002", docstatus: 0 } }));
    await client.insertDraft("Sales Invoice", { customer: "C-1", docstatus: 1 });
    expect(calls[0].url).toBe("https://books.example.com/api/resource/Sales%20Invoice");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ customer: "C-1", docstatus: 0 });
  });

  it("reads, updates and submits by path and body alone", async () => {
    const { client, calls } = clientWith((call) =>
      call.url.includes("/api/method/") ? json({ message: { name: "A/1", docstatus: 1 } }) : json({ data: { name: "A/1" } })
    );
    await client.getDoc("Sales Invoice", "A/1");
    await client.update("Customer", "A/1", { customer_name: "New" });
    const submitted = await client.submit({ name: "A/1", docstatus: 0 });
    expect(submitted.docstatus).toBe(1);
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      "GET https://books.example.com/api/resource/Sales%20Invoice/A%2F1",
      "PUT https://books.example.com/api/resource/Customer/A%2F1",
      "POST https://books.example.com/api/method/frappe.client.submit",
    ]);
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ doc: { name: "A/1", docstatus: 0 } });
  });

  it.each([
    ["http://books.example.com"],
    ["http://localhost:8000"],
    ["https://localhost"],
    ["https://books.localhost"],
    ["https://BOOKS.LOCALHOST."],
    ["https://127.0.0.1"],
    ["https://10.0.0.5"],
    ["https://169.254.169.254"],
    ["https://[::1]"],
    ["https://user:pass@books.example.com"],
    ["https://books.example.com/?x=1"],
    ["ftp://books.example.com"],
    ["not a url"],
  ])("calls nothing for the address %s", async (baseUrl) => {
    const { client, calls } = clientWith(() => json({ message: "x" }), baseUrl);
    expect(await codeOf(client.loggedUser())).toBe("erpnext_url_refused");
    expect(calls).toHaveLength(0);
  });

  it.each<[number, unknown, ErpnextErrorCode]>([
    [301, {}, "erpnext_redirected"],
    [401, { exc_type: "AuthenticationError", message: SECRET_TEXT }, "erpnext_unauthorized"],
    [403, { exc_type: "PermissionError", _server_messages: SECRET_TEXT }, "erpnext_forbidden"],
    [404, { exc_type: "DoesNotExistError" }, "erpnext_not_found"],
    [409, { exc_type: "DuplicateEntryError", exception: SECRET_TEXT }, "erpnext_duplicate"],
    [417, { exc_type: "UniqueValidationError" }, "erpnext_duplicate"],
    [417, { exc_type: "ValidationError", exception: SECRET_TEXT }, "erpnext_rejected"],
    [500, { exception: SECRET_TEXT }, "erpnext_unavailable"],
    [503, "", "erpnext_unavailable"],
  ])("answers %i with a closed code and none of the books' words", async (status, body, code) => {
    const { client } = clientWith(() => json(body, status));
    expect(await codeOf(client.insertDraft("Customer", {}))).toBe(code);
  });

  it.each<[string, number, Response, ErpnextErrorCode, boolean]>([
    ["Frappe's PermissionError", 403, json({ exc_type: "PermissionError", exception: SECRET_TEXT }, 403), "erpnext_forbidden", true],
    ["Frappe's DoesNotExistError", 404, json({ exc_type: "DoesNotExistError" }, 404), "erpnext_not_found", true],
    ["Frappe's AuthenticationError", 401, json({ exc_type: "AuthenticationError" }, 401), "erpnext_unauthorized", true],
    ["a firewall's page", 403, new Response(`<html>Access denied ${SECRET_TEXT}</html>`, { status: 403 }), "erpnext_forbidden", false],
    ["a maintenance page", 404, new Response("<html>Down for maintenance</html>", { status: 404 }), "erpnext_not_found", false],
    ["JSON naming no exception", 403, json({ message: SECRET_TEXT }, 403), "erpnext_forbidden", false],
    ["an exc_type that is not a class name", 403, json({ exc_type: `Error ${SECRET_TEXT}` }, 403), "erpnext_forbidden", false],
  ])("says whether %s (%i) named a Frappe exception, and keeps nothing else of it", async (_label, _status, response, code, frappe) => {
    const { client } = clientWith(() => response);
    const error = await errorOf(client.loggedUser());
    expect(error.code).toBe(code);
    expect(error.frappeException).toBe(frappe);
    // A flag, never the class name: the error holds nothing else.
    expect(Object.keys(error).sort()).toEqual(["code", "frappeException", "name"]);
  });

  it("names no exception for a failure that is not an error answer", async () => {
    const down = clientWith(() => Promise.reject(new TypeError("fetch failed")));
    expect((await errorOf(down.client.loggedUser())).frappeException).toBe(false);
    const refused = clientWith(() => json({ message: "x" }), "https://localhost");
    expect((await errorOf(refused.client.loggedUser())).frappeException).toBe(false);
  });

  it("reads no more of an error answer than its own small limit, and maps it by its status", async () => {
    // A firewall's page that streams without end: 64 KiB a pull.
    let pulled = 0;
    let cancelled = false;
    const endless = clientWith(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 1;
              controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 403 }
        )
    );
    const error = await errorOf(endless.client.loggedUser());
    expect(error).toMatchObject({ code: "erpnext_forbidden", frappeException: false });
    expect(cancelled).toBe(true);
    // 64 KiB is passed on the second chunk; a pull or two may run ahead.
    expect(pulled).toBeLessThanOrEqual(4);

    // A Frappe exception past the limit is not read.
    const padded = JSON.stringify({ exc_type: "PermissionError", exception: " ".repeat(64 * 1024) });
    const long = clientWith(() => new Response(padded, { status: 403 }));
    expect(await errorOf(long.client.loggedUser())).toMatchObject({ code: "erpnext_forbidden", frappeException: false });
  });

  it("refuses an answer that is not the JSON it expects", async () => {
    const html = clientWith(() => new Response("<html>Login</html>", { status: 200 }));
    expect(await codeOf(html.client.loggedUser())).toBe("erpnext_bad_response");
    const nameless = clientWith(() => json({ data: { docstatus: 0 } }));
    expect(await codeOf(nameless.client.insertDraft("Customer", {}))).toBe("erpnext_bad_response");
    const list = clientWith(() => json({ message: "nope" }));
    expect(await codeOf(list.client.list("Customer", { fields: ["name"], filters: {}, limit: 1 }))).toBe(
      "erpnext_bad_response"
    );
  });

  it("stops reading an answer once it passes the limit, and refuses a larger declared length unread", async () => {
    // Books that stream without end: each pull hands out 64 KiB more.
    let pulled = 0;
    let cancelled = false;
    const endless = clientWith(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 1;
              controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200 }
        )
    );
    expect(await codeOf(endless.client.loggedUser())).toBe("erpnext_bad_response");
    expect(cancelled).toBe(true);
    // 2,000,000 bytes is passed on the 31st chunk; a pull or two may run ahead.
    expect(pulled).toBeLessThanOrEqual(34);

    // A doctype's meta may be larger, up to its own limit.
    pulled = 0;
    cancelled = false;
    expect(await codeOf(endless.client.doctypeMeta("Sales Invoice"))).toBe("erpnext_bad_response");
    expect(cancelled).toBe(true);
    expect(pulled).toBeGreaterThan(34);
    expect(pulled).toBeLessThanOrEqual(126);

    // Pulled only when read (highWaterMark 0), so `read` says whether it was.
    let read = false;
    const declared = clientWith(
      () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                read = true;
                controller.close();
              },
            },
            { highWaterMark: 0 }
          ),
          { status: 200, headers: { "Content-Length": "2000001" } }
        )
    );
    expect(await codeOf(declared.client.loggedUser())).toBe("erpnext_bad_response");
    expect(read).toBe(false);

    // An answer within the limit, in many chunks, is read whole.
    const body = new TextEncoder().encode(JSON.stringify({ message: "mgm@books.example.com" }));
    const chunked = clientWith(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const byte of body) controller.enqueue(Uint8Array.of(byte));
              controller.close();
            },
          }),
          { status: 200 }
        )
    );
    await expect(chunked.client.loggedUser()).resolves.toBe("mgm@books.example.com");
  });

  it("tells a timeout from books that cannot be reached", async () => {
    const slow = clientWith(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(new Error(`aborted ${SECRET_TEXT}`)));
        })
    );
    expect(await codeOf(slow.client.loggedUser())).toBe("erpnext_timeout");
    const down = clientWith(() => Promise.reject(new TypeError(`fetch failed ${SECRET_TEXT}`)));
    expect(await codeOf(down.client.loggedUser())).toBe("erpnext_unreachable");
    const stopped = clientWith(() => Promise.reject(new Error("stopped")));
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(stopped.client.loggedUser({ signal: controller.signal }))).toBe("erpnext_unreachable");
  });

  it("reads a doctype's meta from getdoctype's docs, in a POST body with no query string", async () => {
    const { client, calls } = clientWith(() =>
      json({
        docs: [
          {
            name: "Sales Invoice",
            autoname: "naming_series:",
            __js: SECRET_TEXT,
            fields: [
              { fieldname: "naming_series", fieldtype: "Select", options: "ACC-SINV-.YYYY.-\nMGM-.YYYY.-", reqd: 1 },
              { fieldname: "mgm_source_id", fieldtype: "Data", unique: 1, no_copy: 1, is_custom_field: 1, label: SECRET_TEXT },
              { fieldname: "mgm_invoice_number", fieldtype: "Data", unique: 0, is_custom_field: true },
              { fieldtype: "Column Break" },
              { fieldname: "", fieldtype: "Section Break" },
            ],
          },
          { name: "Sales Invoice Item", fields: [{ fieldname: "item_code", fieldtype: "Link" }] },
        ],
        user_settings: SECRET_TEXT,
      })
    );
    const meta = await client.doctypeMeta("Sales Invoice");
    expect(calls[0].url).toBe("https://books.example.com/api/method/frappe.desk.form.load.getdoctype");
    expect(calls[0].url).not.toContain("?");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ doctype: "Sales Invoice" });
    expect(meta).toEqual({
      autoname: "naming_series:",
      fields: [
        {
          fieldname: "naming_series",
          fieldtype: "Select",
          unique: false,
          options: "ACC-SINV-.YYYY.-\nMGM-.YYYY.-",
          isCustom: false,
          noCopy: false,
        },
        { fieldname: "mgm_source_id", fieldtype: "Data", unique: true, options: null, isCustom: true, noCopy: true },
        { fieldname: "mgm_invoice_number", fieldtype: "Data", unique: false, options: null, isCustom: true, noCopy: false },
      ],
    });
    // Only the keys named above leave the client.
    expect(JSON.stringify(meta)).not.toContain(SECRET_TEXT);
  });

  it("refuses a meta that is not the doctype asked for, or not in the form it expects", async () => {
    for (const body of [
      { message: { name: "Customer", fields: [] } },
      { docs: [] },
      { docs: [{ name: "Supplier", fields: [] }] },
      { docs: [{ name: "Customer" }] },
      { docs: [{ name: "Customer", fields: ["mgm_source_id"] }] },
      { docs: [{ name: "Customer", fields: [{ fieldname: "mgm_source_id" }] }] },
      { docs: [{ name: "Customer", fields: [{ fieldname: "mgm_source_id", fieldtype: "Data", unique: "yes" }] }] },
      { docs: [{ name: "Customer", fields: [{ fieldname: "x", fieldtype: "Select", options: 3 }] }] },
      { docs: [{ name: "Customer", autoname: 1, fields: [] }] },
    ]) {
      const { client } = clientWith(() => json(body));
      expect(await codeOf(client.doctypeMeta("Customer")), JSON.stringify(body)).toBe("erpnext_bad_response");
    }
  });

  it("answers a caller's own deadline as a timeout", async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const client = new ErpnextClient(
      { baseUrl: "https://books.example.com", apiKey: "key", apiSecret: "secret" },
      { fetch: hanging, timeoutMs: 10_000 }
    );
    expect(await codeOf(client.loggedUser({ signal: AbortSignal.timeout(20) }))).toBe("erpnext_timeout");
  });

  it("retries only what a later run can get past alone", () => {
    const transient = (Object.keys(ERPNEXT_ERROR_MESSAGES) as ErpnextErrorCode[]).filter(isTransient);
    expect(transient.sort()).toEqual(["erpnext_timeout", "erpnext_unavailable", "erpnext_unreachable"]);
  });
});

describe("sourceId", () => {
  it("names the organization, the kind and the record", () => {
    expect(SOURCE).toBe(`mgm:${ORG}:sales_invoice:${BILL}`);
    expect(SOURCE.length).toBeLessThanOrEqual(140);
  });

  it("refuses anything but two UUIDs", () => {
    expect(() => sourceId("org", "customer", BILL)).toThrow();
    expect(() => sourceId(ORG, "customer", `${BILL}:x`)).toThrow();
  });
});
