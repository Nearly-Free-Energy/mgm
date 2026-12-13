import { describe, expect, it } from "vitest";
import { resolveSiteZone } from "../site-zone";

describe("resolveSiteZone", () => {
  it("keeps a stored zone validateTimezone accepts, as the microgrid's", () => {
    expect(resolveSiteZone("Africa/Kampala")).toEqual({ timezone: "Africa/Kampala", zone: "microgrid" });
    expect(resolveSiteZone("UTC")).toEqual({ timezone: "UTC", zone: "microgrid" });
  });

  it.each([null, "", "UTC+3", "EST", "Kampala", "Not/AZone"])("falls back to UTC for %j", (stored) => {
    expect(resolveSiteZone(stored)).toEqual({ timezone: "UTC", zone: "fallback" });
  });
});
