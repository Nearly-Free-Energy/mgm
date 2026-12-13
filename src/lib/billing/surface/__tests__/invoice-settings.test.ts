/**
 * The `billing.invoice-settings` view (#310): its model prefills
 * billing.save-invoice-settings with the stored settings in a shape the
 * action's strict input accepts, even when a stored section carries keys the
 * schema does not know; settings that cannot be read leave the action out;
 * and its loader reads the community through the person's own client and
 * refuses with fixed copy, never the database's message, and a community id
 * that is not a UUID with 404 before any read.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import { superAdmin, tableClient } from "@/lib/gui/host/server/__tests__/host-fakes";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { SaveInvoiceSettingsBody } from "../../schemas";
import { INVOICE_SETTINGS_REFUSALS, loadInvoiceSettings } from "../invoice-settings";
import { buildInvoiceSettingsModel, SAVE_INVOICE_SETTINGS_ACTION } from "../invoice-settings-model";

const COMMUNITY = "e3100000-0000-4000-8001-000000000001";
const SECRET = "permission denied for table communities";
const fmt = createFmt({ locale: "en-GB" });

const FILLED = {
  seller: { legal_name: "Example Energy Ltd", tax_ids: [{ label: "TIN", value: "1000000000" }] },
  branding: { primary_color: "#163a5f", document_title: "Invoice" },
  payment: { due_days_after_issue: 14 },
  tax: { show_section: true, category_label: "VAT", rate_pct: 18 },
  notices: { payment_instructions_text: "Pay by mobile money." },
};

const model = (prefix: string | null, config: unknown) => buildInvoiceSettingsModel({ communityId: COMMUNITY, prefix, config, fmt });

describe("buildInvoiceSettingsModel", () => {
  it("prefills the save with what is stored, which the action's strict input accepts", () => {
    const m = model("EXA", FILLED);
    expect(m.actions).toHaveLength(1);
    const [action] = m.actions;
    expect(action).toMatchObject({ action: SAVE_INVOICE_SETTINGS_ACTION.id, params: { id: COMMUNITY } });
    expect(action.prefill).toEqual({ invoice_prefix: "EXA", invoice_config: FILLED });
    expect(SaveInvoiceSettingsBody.safeParse(action.prefill).success).toBe(true);
  });

  it("drops section keys the schema does not know, so the prefill still passes the strict input", () => {
    const stored = {
      ...FILLED,
      seller: { ...FILLED.seller, website: "https://example.test" },
      tax: { ...FILLED.tax, legacy_code: "A" },
    };
    // The strict input refuses the stored config as it is …
    expect(SaveInvoiceSettingsBody.safeParse({ invoice_prefix: "EXA", invoice_config: stored }).success).toBe(false);
    const [action] = model("EXA", stored).actions;
    expect(action).toBeDefined();
    // … and accepts the prefill, which carries the known keys only.
    expect(SaveInvoiceSettingsBody.safeParse(action.prefill).success).toBe(true);
    expect(action.prefill).toEqual({ invoice_prefix: "EXA", invoice_config: FILLED });
  });

  it("prefills an empty config and no prefix when nothing is stored", () => {
    const [action] = model(null, null).actions;
    expect(action.prefill).toEqual({ invoice_prefix: null, invoice_config: {} });
    expect(SaveInvoiceSettingsBody.safeParse(action.prefill).success).toBe(true);
  });

  it("offers no save when the stored settings cannot be read, and says why", () => {
    for (const config of [
      { seller: { trade_name: "No legal name" } },
      { ...FILLED, unknown_section: {} },
      { tax: { show_section: true, rate_pct: 0 } },
      "not an object",
    ]) {
      const m = model("EXA", config);
      expect(m.actions, JSON.stringify(config)).toEqual([]);
      const status = m.body.sections[0]?.fields.find((f) => f.key === "status");
      expect(status?.value.text).toContain("cannot be read");
    }
  });
});

const req = (client: SupabaseClient, id: string = COMMUNITY): SurfaceRequest =>
  ({
    supabase: client,
    user: { id: "e3100000-0000-4000-8fff-000000000001" } as User,
    roles: [superAdmin()],
    organizationId: "e3100000-0000-4000-8000-000000000001",
    params: { id },
    search: new URLSearchParams(),
    locale: "en-GB",
    now: new Date("2026-11-28T09:00:00Z"),
    fmt,
  }) as unknown as SurfaceRequest;

describe("loadInvoiceSettings", () => {
  it("reads the path's community through the person's own client", async () => {
    const { client, calls } = tableClient({ communities: { data: { id: COMMUNITY, invoice_prefix: "EXA", invoice_config: FILLED } } });
    const out = await loadInvoiceSettings(req(client));
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.model.actions).toHaveLength(1);
    expect(calls).toEqual([
      {
        table: "communities",
        ops: [
          ["select", ["id, invoice_prefix, invoice_config"]],
          ["eq", ["id", COMMUNITY]],
          ["maybeSingle", []],
        ],
      },
    ]);
  });

  it("answers 404 for a community it cannot see and 503 when the read fails, without the database's message", async () => {
    expect(await loadInvoiceSettings(req(tableClient({ communities: { data: null } }).client))).toEqual(INVOICE_SETTINGS_REFUSALS.notFound);
    const failed = await loadInvoiceSettings(req(tableClient({ communities: { data: null, error: { message: SECRET } } }).client));
    expect(failed).toEqual(INVOICE_SETTINGS_REFUSALS.unavailable);
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  });

  it("answers 404 for a community id that is not a UUID without asking the database, which would fail the cast", async () => {
    for (const id of ["not-a-uuid", "", `${COMMUNITY}x`]) {
      // The client would answer the cast's failure, read as 503, if asked.
      const { client, calls } = tableClient({ communities: { data: null, error: { message: "invalid input syntax for type uuid" } } });
      expect(await loadInvoiceSettings(req(client, id)), id).toEqual(INVOICE_SETTINGS_REFUSALS.notFound);
      expect(calls, id).toEqual([]);
    }
  });
});
