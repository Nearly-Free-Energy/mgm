/**
 * invoiceConfigGuards: the invoice logo route's compare-and-set filters stay
 * within the URL budget for configurations InvoiceConfigSchema accepts, the
 * longest ones included, and compare the whole document whenever it fits.
 * The database suite (invoice-logo rls-route.test.ts) sends the longest one
 * through the gateway.
 */
import { describe, expect, it } from "vitest";
import { GUARD_BUDGET, guardLength, invoiceConfigGuards } from "../invoice-logo-guard";
import { heavy, longestInvoiceConfig } from "./invoice-config-fixtures";

const total = (guards: ReturnType<typeof invoiceConfigGuards>["guards"]) =>
  guards.reduce((sum, g) => sum + guardLength(g), 0);

describe("invoiceConfigGuards", () => {
  it("compares every section of a short configuration", () => {
    const { guards, complete } = invoiceConfigGuards({ branding: { primary_color: "#112233" }, tax: { show_section: false } });
    expect(complete).toBe(true);
    expect(guards.map((g) => g.column).sort()).toEqual(
      ["branding", "notices", "payment", "seller", "tax"].map((k) => `invoice_config->${k}`).sort(),
    );
    expect(guards[0]).toEqual({ column: "invoice_config->branding", op: "eq", value: JSON.stringify({ primary_color: "#112233" }) });
  });

  it("compares the empty default as five absent sections", () => {
    const { guards, complete } = invoiceConfigGuards({});
    expect(complete).toBe(true);
    expect(guards.every((g) => g.op === "is")).toBe(true);
  });

  it("stays within the budget for the longest configuration the schema accepts, branding first", () => {
    const config = longestInvoiceConfig("00000000-0000-4000-8000-000000000000/" + "a".repeat(64) + ".png");
    // The whole document, as the route once sent it, is well past the budget.
    expect(new URLSearchParams([["invoice_config", `eq.${JSON.stringify(config)}`]]).toString().length).toBeGreaterThan(8000);
    const { guards, complete } = invoiceConfigGuards(config);
    expect(total(guards)).toBeLessThanOrEqual(GUARD_BUDGET);
    expect(guards[0].column).toBe("invoice_config->branding");
    expect(complete).toBe(false);
  });

  it("falls back to the logo path when a stored branding section is too long", () => {
    const { guards, complete } = invoiceConfigGuards({ branding: { tagline: heavy(5000), logo_storage_path: "c/x.png" } });
    expect(complete).toBe(false);
    expect(guards[0]).toEqual({ column: "invoice_config->branding->>logo_storage_path", op: "eq", value: "c/x.png" });
    expect(total(guards)).toBeLessThanOrEqual(GUARD_BUDGET);
  });

  it("compares a top-level key outside the schema too, and skips one PostgREST cannot name", () => {
    const { guards, complete } = invoiceConfigGuards({ extra: 1, "odd key": 2 });
    expect(guards.some((g) => g.column === "invoice_config->extra")).toBe(true);
    expect(complete).toBe(false);
  });
});
