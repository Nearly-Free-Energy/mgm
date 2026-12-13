import { describe, expect, it } from "vitest";
import { tenantRowLabel } from "@/lib/tenant-label";

describe("tenantRowLabel", () => {
  it("puts the unit label beside the name", () => {
    expect(tenantRowLabel("Acme Ltd", "Unit 2")).toBe("Acme Ltd · Unit 2");
  });
  it("trims the unit label and leaves a blank or missing one out", () => {
    expect(tenantRowLabel("Acme Ltd", "  Unit 2 ")).toBe("Acme Ltd · Unit 2");
    expect(tenantRowLabel("Acme Ltd", "   ")).toBe("Acme Ltd");
    expect(tenantRowLabel("Acme Ltd", null)).toBe("Acme Ltd");
    expect(tenantRowLabel("Acme Ltd", undefined)).toBe("Acme Ltd");
  });
});
