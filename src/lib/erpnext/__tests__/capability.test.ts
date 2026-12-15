/**
 * The capability's read of the option lists (ErpnextCapability
 * .listBookOptions), which the mapping page's loader calls: the connection
 * read as the person first, the secret asked for exactly what was read, the
 * books called within the lists' deadline, a books error answered in the
 * data as its code, and nothing recorded; and the pages' reads, the
 * selection and the retry, each write asking the plugin first.
 */
import { describe, expect, it, vi } from "vitest";
import { BOOK_LISTS } from "../book-options";
import { ErpnextCapability, TEST_CALL_TIMEOUT_MS, type ErpnextClientFactory } from "../capability";
import { ErpnextError } from "../errors";
import type { ErpnextConnectionRecord, ErpnextRepository, ErpnextServiceStore } from "../repository";

const ORG = "660e8400-e29b-41d4-a716-4466554400e1";
const CONNECTION: ErpnextConnectionRecord = {
  org_id: ORG,
  base_url: "https://books.example.test",
  company: "Example Company Ltd",
  api_key: "abc123key",
  version: 3,
  verified_at: null,
  verified_version: null,
};

function capabilityWith(options: { connection?: ErpnextConnectionRecord | null; secret?: string | null; active?: boolean } = {}) {
  const order: string[] = [];
  const repo = {
    isPluginEnabled: vi.fn(async () => true),
    readConnection: vi.fn(async () => {
      order.push("readConnection");
      return { data: options.connection === undefined ? CONNECTION : options.connection, error: null };
    }),
  } as unknown as ErpnextRepository;
  const service = {
    readSecret: vi.fn(async () => {
      order.push("readSecret");
      return { data: options.secret === undefined ? "s3cret-value" : options.secret, error: null };
    }),
    recordVerification: vi.fn(),
  } as unknown as ErpnextServiceStore;
  const list = vi.fn(async () => [{ name: "One" }]);
  const makeClient = vi.fn(() => {
    order.push("makeClient");
    return { list, loggedUser: vi.fn(), doctypeMeta: vi.fn() };
  }) as unknown as ErpnextClientFactory;
  const capability = new ErpnextCapability(
    repo,
    service,
    { organizationId: ORG, userId: "u", roles: [] },
    () => options.active ?? true,
    makeClient
  );
  return { capability, repo, service, makeClient, list, order };
}

describe("ErpnextCapability.listBookOptions", () => {
  it("reads the connection as the person, then its secret for exactly that, then the books, and records nothing", async () => {
    const { capability, service, makeClient, list, order } = capabilityWith();
    const answer = await capability.listBookOptions();
    expect(answer).toEqual({
      ok: true,
      data: {
        options: {
          ...Object.fromEntries(BOOK_LISTS.map((name) => [name, { options: [{ name: "One" }], complete: true }])),
          // "One" has no unit, so it is not sold in kWh.
          energyItems: { options: [], complete: true },
          wholeUnitItems: { options: [], complete: true },
        },
      },
    });
    expect(order).toEqual(["readConnection", "readSecret", "makeClient"]);
    expect(service.readSecret).toHaveBeenCalledWith(ORG, CONNECTION);
    expect(makeClient).toHaveBeenCalledWith(
      { baseUrl: CONNECTION.base_url, apiKey: CONNECTION.api_key, apiSecret: "s3cret-value" },
      TEST_CALL_TIMEOUT_MS
    );
    // The company's currency, then each list.
    expect(list).toHaveBeenCalledTimes(BOOK_LISTS.length + 1);
    expect(service.recordVerification).not.toHaveBeenCalled();
  });

  it("answers no connection, and a connection changed since it was read, before the books", async () => {
    const none = capabilityWith({ connection: null });
    expect(await none.capability.listBookOptions()).toMatchObject({ ok: false, status: 409, code: "erpnext_not_connected" });
    expect(none.service.readSecret).not.toHaveBeenCalled();
    const changed = capabilityWith({ secret: null });
    expect(await changed.capability.listBookOptions()).toMatchObject({ ok: false, status: 409, code: "erpnext_connection_changed" });
    expect(changed.makeClient).not.toHaveBeenCalled();
  });

  it("answers a books error in the data as its code", async () => {
    const { capability, list } = capabilityWith();
    list.mockRejectedValue(new ErpnextError("erpnext_forbidden"));
    expect(await capability.listBookOptions()).toEqual({ ok: true, data: { error: { code: "erpnext_forbidden" } } });
  });

  it("refuses once the request's scope has ended", async () => {
    const { capability, repo } = capabilityWith({ active: false });
    expect(await capability.listBookOptions()).toMatchObject({ ok: false, code: "erpnext_scope_disposed" });
    expect(repo.readConnection).not.toHaveBeenCalled();
  });
});

describe("ErpnextCapability's reads, selection and retry", () => {
  function pagesWith(overrides: Partial<Record<keyof ErpnextRepository, unknown>> = {}) {
    const repo = {
      isPluginEnabled: vi.fn(async () => true),
      readSetupConnection: vi.fn(async () => ({
        data: { ...CONNECTION, verified_version: 3, verified_at: "t", customers_mode: "on", invoices_mode: "off", cutover_date: null },
        error: null,
      })),
      readMapping: vi.fn(async () => ({ data: null, error: null })),
      readMappingChangedAt: vi.fn(async () => ({ data: null, error: null })),
      readSyncState: vi.fn(async () => ({ data: { last_attempt_at: "a", last_ok_at: null, last_code: "incomplete" }, error: null })),
      saveSelection: vi.fn(async () => ({
        data: { ...CONNECTION, customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-12-01" },
        error: null,
      })),
      retryPosting: vi.fn(async () => ({ data: { outcome: "retried", status: "pending", waits_for: null }, error: null })),
      getPosting: vi.fn(async () => ({ data: null, error: null })),
      ...overrides,
    } as unknown as ErpnextRepository;
    const capability = new ErpnextCapability(repo, {} as ErpnextServiceStore, { organizationId: ORG, userId: "u", roles: [] }, () => true);
    return { capability, repo };
  }

  it("reads the setup: the connection with whether its version passed its test, no mapping, and the last run", async () => {
    const { capability } = pagesWith();
    expect(await capability.readSetup()).toMatchObject({
      ok: true,
      data: { connection: { verified: true, customers_mode: "on" }, mapping: null, sync: { last_code: "incomplete" } },
    });
  });

  it("asks the plugin before it saves a selection or retries, and maps a database refusal by its DETAIL", async () => {
    const { capability, repo } = pagesWith();
    expect(await capability.saveSelection({ customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-12-01" })).toEqual({
      ok: true,
      data: { customersMode: "on", invoicesMode: "draft", cutoverDate: "2026-12-01" },
    });
    expect(repo.saveSelection).toHaveBeenCalledWith(ORG, { customersMode: "on", invoicesMode: "draft", cutoverDate: "2026-12-01" });
    expect(await capability.retryPosting("p")).toEqual({ ok: true, data: { outcome: "retried", status: "pending", waits_for: null } });

    const off = pagesWith({ isPluginEnabled: vi.fn(async () => false) });
    expect(await off.capability.retryPosting("p")).toMatchObject({ ok: false, status: 409, code: "erpnext_disabled" });
    expect(off.repo.retryPosting).not.toHaveBeenCalled();
    // A read asks no plugin.
    expect((await off.capability.getPosting("p")).ok).toBe(true);

    const refused = pagesWith({
      retryPosting: vi.fn(async () => ({ data: null, error: { code: "55000", details: "erpnext_retry_other_books", message: "x" } })),
    });
    expect(await refused.capability.retryPosting("p")).toMatchObject({ ok: false, status: 409, code: "erpnext_retry_other_books" });
  });
});
