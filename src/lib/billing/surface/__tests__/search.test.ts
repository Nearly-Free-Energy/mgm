/**
 * Billing's search (#415): "#" billing periods, matched here on what a person
 * sees (the period's name, its dates and its microgrid), from the
 * organization's newest SCAN_PERIODS read through the person's own client;
 * the query never reaches the database. Each hit leads to the period's
 * review.
 */
import { describe, expect, it } from "vitest";
import { tableClient } from "@/lib/gui/host/server/__tests__/host-fakes";
import { SEARCH_LIMIT } from "@/lib/search/contains";
import { pageOf, searchRequest } from "@/lib/search/__tests__/search-fakes";
import { BILLING_SURFACE } from "../../surface";
import { SCAN_PERIODS, findBillingPeriods } from "../search";

const ORG = "e7150000-0000-4000-8000-000000000001";
const MG = "e7150000-0000-4000-8000-0000000000a1";
const period = (i: number) => `e7150000-0000-4000-8000-${String(0xb00 + i).padStart(12, "0")}`;
const row = (i: number, start: string, end: string, name = "North site") => ({
  id: period(i),
  start_date: start,
  end_date: end,
  microgrid_id: MG,
  microgrids: { name, communities: { org_id: ORG } },
});

describe("billing's search contribution", () => {
  it("declares # billing periods", () => {
    expect(BILLING_SURFACE.search?.map((s) => [s.prefix, s.entity, s.find])).toEqual([["#", "billingPeriod", findBillingPeriods]]);
  });
});

describe("findBillingPeriods", () => {
  it("reads the organization's newest periods and passes the query to no filter", async () => {
    const { client, calls } = tableClient({ billing_periods: { data: [] } });
    await findBillingPeriods(searchRequest(client, ORG), "50%,status.eq.draft");
    expect(calls).toEqual([
      {
        table: "billing_periods",
        ops: [
          ["select", ["id, start_date, end_date, microgrid_id, microgrids!inner(name, communities!inner(org_id))"]],
          ["eq", ["microgrids.communities.org_id", ORG]],
          ["order", ["start_date", { ascending: false }]],
          ["order", ["id", { ascending: true }]],
          ["limit", [SCAN_PERIODS]],
        ],
      },
    ]);
  });

  it("matches the period's name, its dates or its microgrid, case-insensitively, and leads to its review", async () => {
    const { client } = tableClient({
      billing_periods: {
        data: [row(1, "2026-11-01", "2026-11-30"), row(2, "2026-10-01", "2026-10-15", "South site"), row(3, "2026-09-01", "2026-09-30", "South site")],
      },
    });
    const req = searchRequest(client, ORG);
    const hits = await findBillingPeriods(req, "november");
    expect(hits).toEqual([{ kind: "billingPeriod", id: period(1), label: "November 2026 · North site", href: `/microgrids/${MG}/billing/${period(1)}` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "billing", kinds: { microgrid: MG, billingPeriod: period(1) } });
    expect((await findBillingPeriods(req, "SOUTH")).map((h) => [h.id, h.label])).toEqual([
      [period(2), "1 to 15 October 2026 · South site"],
      [period(3), "September 2026 · South site"],
    ]);
    // The dates as the host labels them (period-label.ts), in the person's locale.
    expect((await findBillingPeriods(req, req.fmt.date("2026-10-15").text)).map((h) => h.id)).toEqual([period(2)]);
    // Typed with a hyphen where the label shows an en dash.
    const typed = `${req.fmt.date("2026-10-01").text} - ${req.fmt.date("2026-10-15").text}`;
    expect((await findBillingPeriods(req, typed)).map((h) => h.id)).toEqual([period(2)]);
    expect(await findBillingPeriods(req, "%")).toEqual([]);
  });

  it("returns at most SEARCH_LIMIT hits, newest first", async () => {
    const data = Array.from({ length: SEARCH_LIMIT + 5 }, (_, i) => row(i, "2026-01-01", "2026-01-31"));
    const { client } = tableClient({ billing_periods: { data } });
    const hits = await findBillingPeriods(searchRequest(client, ORG), "north");
    expect(hits.map((h) => h.id)).toEqual(data.slice(0, SEARCH_LIMIT).map((r) => r.id));
  });

  it("throws a fixed message when the read fails", async () => {
    const { client } = tableClient({ billing_periods: { data: null, error: { message: "permission denied for table billing_periods" } } });
    await expect(findBillingPeriods(searchRequest(client, ORG), "north")).rejects.toThrow(/^billing periods could not be searched$/);
  });
});
