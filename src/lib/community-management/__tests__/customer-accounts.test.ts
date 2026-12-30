import { describe, it, expect } from "vitest";
import { toCustomerAccount } from "../customer-accounts";

const ROW = {
  id: "tenant-1",
  microgrid_id: "mg-1",
  display_name: "Example Works Ltd",
  customer_type: "commercial",
  tax_id: "1000000001",
  primary_email: "accounts@example.test",
  primary_phone: "+256700000000",
};

describe("toCustomerAccount", () => {
  it("carries the name, kind and tax number, and no contact details unless asked", () => {
    const account = toCustomerAccount(ROW, false);
    expect(account).toEqual({
      tenantId: "tenant-1",
      microgridId: "mg-1",
      name: "Example Works Ltd",
      customerType: "commercial",
      taxId: "1000000001",
    });
    expect(account).not.toHaveProperty("contact");
  });

  it("adds the email address and phone number when asked", () => {
    expect(toCustomerAccount(ROW, true).contact).toEqual({ email: "accounts@example.test", phone: "+256700000000" });
  });

  it("reads a missing or unknown kind as residential, and a blank tax number as none", () => {
    expect(toCustomerAccount({ ...ROW, customer_type: null, tax_id: null }, false)).toMatchObject({
      customerType: "residential",
      taxId: null,
    });
    expect(toCustomerAccount({ ...ROW, customer_type: "other", tax_id: "  " }, false)).toMatchObject({
      customerType: "residential",
      taxId: null,
    });
  });

  it("has no key for a unit label, an address or notes, whatever the row holds", () => {
    const account = toCustomerAccount({ ...ROW, unit_label: "A1", address_line1: "1 Example Rd", geography_notes: "x" } as never, true);
    expect(Object.keys(account).sort()).toEqual(["contact", "customerType", "microgridId", "name", "taxId", "tenantId"]);
  });
});
