/**
 * R2 and `meter_comms_loss` are decided per missing meter side, not once for
 * the whole read (review of #369): a gap that explains one meter's silence
 * says nothing of another's. Every read here is edited from C16's, whose
 * three meters all lack an end reading under one no_data gap, so each is
 * still a valid `site-day-evidence/1`, and the same read edited the other
 * way round is its mirror. C15 and C16 themselves, the cases at the two
 * ends, are held by cases.test.ts.
 *
 * C16's windows: the start search is bins 209 to 216 (minutes 1045 to 1085)
 * and the end search bins 281 to 287 (minutes 1405 to 1440); its gap is
 * minutes 1400 to 1440, which covers the end window and not the start one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { caseDeviceId } from "@/lib/metering/fixture/case-ids";
import type { SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { siteDayResultProblem, type SiteDayResult } from "../../site-day-result";
import { investigate } from "../index";
import { captureAllCases, evidenceIdOf, type CapturedCase } from "./case-evidence";
import { citationsOf, unresolved } from "./pointers";

let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});

afterAll(() => {
  vi.useRealTimers();
});

const E = evidenceIdOf("C16");
const dev = (dd: string) => caseDeviceId("0c", dd);
const at = (...tokens: string[]) => `${E}#/items/${tokens.join("/")}`;

type Reading = { component: string; start: [number, number] | null; end: [number, number] | null };
type Editable = {
  readings: Record<string, Reading | unknown>;
  outcomes: Record<string, unknown>;
  noData: { ranges: number[][]; min: number; ruledOut: unknown[] };
  summary: { noDataMin: number | null; knownMin: number | null };
};

/** C16's read, edited by `edit`, and the investigator's result for it. */
function run(edit: (items: Editable, snapshot: SiteDayEvidenceRead) => void) {
  const snapshot = structuredClone(cases.C16.snapshot) as SiteDayEvidenceRead;
  const items = snapshot.items as unknown as Record<string, unknown>;
  edit(
    {
      readings: items.meter_readings as Editable["readings"],
      outcomes: items.meter_outcomes as Editable["outcomes"],
      noData: items.no_data as Editable["noData"],
      summary: items.summary as Editable["summary"],
    },
    snapshot
  );
  const result = investigate([{ id: E, snapshot }]);
  // Whatever the edit, a result is valid and cites only what the snapshot holds.
  expect(siteDayResultProblem(result)).toBeNull();
  expect(unresolved(citationsOf(result), { [E]: snapshot })).toEqual([]);
  return { result, snapshot };
}

const commsOf = (result: SiteDayResult) => result.hypotheses.find((h) => h.code === "meter_comms_loss");

/** Meter `dd` left without a start reading: its end was never searched (evidence § 4). */
function silentAtStart(m: Editable, dd: string) {
  m.readings[dev(dd)] = { component: "meterX", start: null, end: null } satisfies Reading;
  m.outcomes[dev(dd)] = "no_start";
}
const drop = (m: Editable, dd: string) => {
  delete m.readings[dev(dd)];
  delete m.outcomes[dev(dd)];
};
/** Add a no_data range, keeping the item's own bookkeeping aligned (ranges in order, one ruledOut each). */
function addGap(m: Editable, range: [number, number]) {
  m.noData.ranges = [...m.noData.ranges, range].sort((a, b) => a[0] - b[0]);
  m.noData.ruledOut = m.noData.ranges.map(() => m.noData.ruledOut[0]);
  m.noData.min = m.noData.ranges.reduce((sum, [from, to]) => sum + (to - from), 0);
  m.summary.noDataMin = m.noData.min;
  m.summary.knownMin = 1440 - m.noData.min;
}

describe("one meter's gap does not excuse another's silence (review of #369)", () => {
  // Meter 11 lost its end reading under the gap, so its silence is explained;
  // meter 12 has no start reading and the site was reporting then, so it is not.
  const hillary = (m: Editable) => {
    drop(m, "13");
    silentAtStart(m, "12");
  };

  it("fires R2 for the uncovered meter, and cites the gap only against the meter it covers", () => {
    const { result } = run(hillary);
    expect(result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    const comms = commsOf(result)!;
    expect(comms.against).toEqual([at("no_data", "ranges", "0")]);
    // The other meter's start reading (the site was reporting), and the silent meter's own missing one.
    expect(comms.supports).toEqual([at("meter_readings", dev("11"), "start"), at("meter_readings", dev("12"), "start")]);
    expect(result.findings.find((f) => f.cat === "meter_no_reading")?.cites).toEqual([
      at("meter_outcomes", dev("11")),
      at("meter_outcomes", dev("12")),
    ]);
  });

  it("does the same with the roles on the other device ids", () => {
    const { result } = run((m) => {
      drop(m, "13");
      // Meter 11 is the silent one now; meter 12 keeps its end under the gap.
      silentAtStart(m, "11");
    });
    expect(result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    const comms = commsOf(result)!;
    expect(comms.against).toEqual([at("no_data", "ranges", "0")]);
    expect(comms.supports).toEqual([at("meter_readings", dev("12"), "start"), at("meter_readings", dev("11"), "start")]);
  });

  it("with a third meter covered as well: still one gap in against, R2 still fires", () => {
    const { result } = run((m) => silentAtStart(m, "12"));
    expect(result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    expect(commsOf(result)!.against).toEqual([at("no_data", "ranges", "0")]);
    expect(commsOf(result)!.supports).toContain(at("meter_readings", dev("12"), "start"));
  });

  it("cites no gap that only touches the uncovered meter's window", () => {
    const { result } = run((m) => {
      hillary(m);
      addGap(m, [1050, 1060]); // inside meter 12's start window, not over all of it
    });
    expect(result.escalateTo).toBe("field_technician");
    expect(commsOf(result)!.against).toEqual([at("no_data", "ranges", "1")]);
  });

  it("mirror: both meters covered, so no R2 and the whole hypothesis is contested, as C16", () => {
    const { result } = run((m) => {
      hillary(m);
      addGap(m, [1040, 1090]); // over meter 12's whole start window (minutes 1045 to 1085)
    });
    expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    const comms = commsOf(result)!;
    // In device order: meter 11's end window's gap (now the second range), then meter 12's start window's.
    expect(comms.against).toEqual([at("no_data", "ranges", "1"), at("no_data", "ranges", "0")]);
    expect(comms.supports).toEqual([at("meter_readings", dev("11"), "start")]);
  });

  it("two meters, neither covered: R2 fires and nothing is cited against", () => {
    const { result } = run((m) => {
      hillary(m);
      m.noData.ranges = [[1400, 1435]]; // bin 287 is in no gap, so meter 11's end window is not covered either
      m.noData.min = 35;
      m.summary.noDataMin = 35;
      m.summary.knownMin = 1405;
    });
    expect(result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    expect(commsOf(result)!.against).toEqual([]);
  });

  it("a meter with neither reading is judged by its start window alone: its end was never searched", () => {
    // Meter 12 reported nothing at all. A gap over its start window explains it, and the end
    // window, with no gap, is not what decides.
    const covered = run((m) => {
      drop(m, "11");
      drop(m, "13");
      silentAtStart(m, "12");
      m.noData.ranges = [[1040, 1090]];
      m.noData.min = 50;
      m.summary.noDataMin = 50;
      m.summary.knownMin = 1390;
    });
    expect(covered.result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    expect(commsOf(covered.result)!.against).toEqual([at("no_data", "ranges", "0")]);
    // The same meter with no gap over its start window: nothing explains it.
    const uncovered = run((m) => {
      drop(m, "11");
      drop(m, "13");
      silentAtStart(m, "12");
    });
    expect(uncovered.result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    expect(commsOf(uncovered.result)!.against).toEqual([]);
  });
});

describe("a side where nothing was searched is neither contradicted nor a silent meter", () => {
  // Meter 11's own start reading is at bin 287, the last bin of the end window, so its end search
  // (from the bin after its start reading) holds no bin.
  const nothingSearched = (m: Editable) => {
    drop(m, "12");
    drop(m, "13");
    (m.readings[dev("11")] as Reading).start = [287, 1000];
  };

  it("does not fire R2 and is evidence_limited, citing the start reading and the window that show it", () => {
    const { result } = run(nothingSearched);
    expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    expect(commsOf(result)!.against).toEqual([at("meter_readings", dev("11"), "start"), at("meter_window")]);
  });

  it("the same with no gap anywhere on the day: nothing searched is not a silent meter either", () => {
    const { result } = run((m, snapshot) => {
      nothingSearched(m);
      delete (snapshot.items as unknown as Record<string, unknown>).no_data;
      m.summary.noDataMin = 0;
      m.summary.knownMin = 1440;
    });
    expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    expect(result.findings.map((f) => f.cat)).toEqual(["meter_no_reading"]);
  });

  it("beside a meter no gap explains, R2 fires for that meter", () => {
    const { result } = run((m) => {
      nothingSearched(m);
      m.readings[dev("12")] = { component: "meter2", start: null, end: null } satisfies Reading;
      m.outcomes[dev("12")] = "no_start";
    });
    expect(result).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
    expect(commsOf(result)!.supports).toContain(at("meter_readings", dev("12"), "start"));
  });

  it("beside a meter a gap explains, there is no R2", () => {
    const { result } = run((m) => {
      nothingSearched(m);
      m.readings[dev("12")] = { component: "meter2", start: null, end: null } satisfies Reading;
      m.outcomes[dev("12")] = "no_start";
      addGap(m, [1040, 1090]);
    });
    expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
  });
});
