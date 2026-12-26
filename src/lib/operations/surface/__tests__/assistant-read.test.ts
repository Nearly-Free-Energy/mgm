/**
 * The investigation view as an assistant reads it (#133 A3-5, ADR-007
 * decision 9): the real `operations.investigation` view, the real list entry
 * and the real read interface (src/lib/gui/host/server/assistant-read.ts),
 * with only the host's snapshot, gate and organization lookups and the
 * operations reader's composition faked, so what is served is what the host
 * would serve for a stored investigation:
 *
 *   - actions stripped, only the listed link, the ext's rows intact, every
 *     citation of a result readable from the answer alone;
 *   - a record or result that does not parse is the fixed line, with nothing
 *     of its content;
 *   - the worst cases of investigation-size.test.ts, read through the
 *     interface's own envelope and its 200,000-character cap;
 *   - who is refused: an agent client (the entry sets no `agentClient`), a
 *     person with only tenant rows, another organization's manager, and an
 *     organization the path does not belong to.
 *
 * The database-backed counterpart, with real rows, real policies and
 * `fn_operation_result`, is investigation-assistant.db.test.ts.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "../evidence-examples";
import type { GateDecision } from "@/lib/runtime/gate";
import type { UserRoleRecord } from "@/lib/types/domain";
import { BROWSER } from "@/lib/runtime/caller";
import type { ViewDef } from "@/lib/gui/surface";
import { hostContext, type HostContext } from "@/lib/gui/host/server/access";
import type { RegisteredView, SurfaceSnapshot } from "@/lib/gui/host/server/surface-registry";

const checkGate = vi.fn();
const resolveTargetOrganization = vi.fn();
vi.mock("@/lib/runtime/gate", () => ({
  checkGate: (...args: unknown[]) => checkGate(...args),
  resolveTargetOrganization: (...args: unknown[]) => resolveTargetOrganization(...args),
}));
const surfaceSnapshot = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gui/host/server/snapshot", () => ({ surfaceSnapshot: () => surfaceSnapshot() }));
const composeOperationsReader = vi.fn();
vi.mock("@/lib/operations/compose", () => ({
  composeOperations: vi.fn(),
  composeOperationsReader: (...args: unknown[]) => composeOperationsReader(...args),
}));

import { ASSISTANT_READ_MAX_CHARS, readForAssistant } from "@/lib/gui/host/server/assistant-read";
import { dispatchView } from "@/lib/gui/host/server/view";
import { AGENT_CALLER, ORG_A, ORG_B, managerOf, tableClient, tenantOf } from "@/lib/gui/host/server/__tests__/host-fakes";
import { investigate } from "../../investigator";
import { OPERATIONS_SURFACE } from "../../surface";
import type { Investigation, InvestigationEvidence } from "../../types";
import { ANSWERED_RESULT, ESCALATION_RESULT, REFUSED_RESULT } from "../examples";
import { InvestigationExt, INVESTIGATION_EXT_SCHEMA, type InvestigationExtData } from "../investigation-ext";
import { readCitation } from "../investigation-rows";
import { UNREADABLE_RECORD, UNREADABLE_RESULT } from "../investigation-model";
import { INVESTIGATIONS_LINK } from "../names";
import {
  citationsIn,
  densest,
  evidenceId,
  largestResult,
  largestSnapshot,
  snapshotWith,
  stored,
  storedBytes,
  STORED_MAX_BYTES,
} from "./investigation-size-fixtures";
import { siteDayEvidenceSchema, type SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";

const MG = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";
const USER = { id: "e7100000-0000-4000-8fff-000000000003", email: "operator@test.local" } as User;
const HREF = `/microgrids/${MG}/investigations/${OP}`;
const NOW = new Date("2026-11-25T09:00:00+03:00");

const VIEWS = OPERATIONS_SURFACE.views!;
const registered = (def: ViewDef): RegisteredView => ({ plugin: "operations", def });
const investigationView = registered(VIEWS.find((v) => v.id === "operations.investigation") as ViewDef);
const listView = registered(VIEWS.find((v) => v.id === "operations.investigations") as ViewDef);

let roles: UserRoleRecord[];
let gates: Map<string, GateDecision>;
let found: { investigation: Investigation; evidence: InvestigationEvidence[] } | null;
let getInvestigation: ReturnType<typeof vi.fn>;
let dispose: ReturnType<typeof vi.fn>;

const investigationRow = (over: Partial<Investigation> = {}): Investigation => ({
  id: OP,
  microgridId: MG,
  organizationId: ORG_A,
  windowDate: "2026-11-20",
  windowTz: "Africa/Kampala",
  windowZone: "microgrid",
  status: "running",
  failureCode: null,
  result: null,
  resultSize: null,
  createdAt: "2026-11-21T08:30:00Z",
  endedAt: null,
  ...over,
});

function ctx(caller = BROWSER): HostContext {
  const made = hostContext({ user: USER, roles }, new Headers({ "accept-language": "en-GB" }), {
    newClient: async () =>
      tableClient({
        microgrids: { data: [{ id: MG, name: "Kiwumu", community_id: null }] },
        organizations: { data: [{ id: ORG_A, name: "Alpha" }, { id: ORG_B, name: "Beta" }] },
      }).client as SupabaseClient,
    makeFmt: (locale) => createFmt({ locale }),
    now: NOW,
    caller,
  });
  if (!made.ok) throw new Error("fixture context refused");
  return made.ctx;
}
const read = (href = HREF, org: string = ORG_A, caller = BROWSER) => readForAssistant(ctx(caller), { type: "view", href, org });

beforeEach(() => {
  roles = [managerOf(ORG_A)];
  gates = new Map();
  found = { investigation: investigationRow(), evidence: [stored(1, exampleReadSnapshot())] };
  // The two views of the real contribution, and the operation kind the path names, which the plugin resolves to its organization.
  const snapshot = {
    views: [investigationView, listView],
    actions: new Map(OPERATIONS_SURFACE.actions!.map((def) => [def.id, { plugin: "operations", def }])),
    nav: [],
    signals: [],
    status: [],
    search: [],
    entities: new Map([["operations.operation", { plugin: "operations", organizationOf: vi.fn(async () => ORG_A) }]]),
    guis: [],
  } as unknown as SurfaceSnapshot;
  surfaceSnapshot.mockReset().mockImplementation(async () => snapshot);
  resolveTargetOrganization.mockReset().mockResolvedValue(ORG_A);
  checkGate
    .mockReset()
    .mockImplementation(async (_s: unknown, r: { plugin: string; target: { id: string } }) => gates.get(r.plugin) ?? { ok: true, organizationId: r.target.id });
  dispose = vi.fn(async () => {});
  getInvestigation = vi.fn(async () => (found ? { ok: true, data: found } : { ok: false, status: 404, code: "operation_not_found", message: "no" }));
  composeOperationsReader.mockReset().mockImplementation(async () => ({ ok: true, data: { operations: { getInvestigation }, dispose } }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const extOf = (out: Awaited<ReturnType<typeof read>>): InvestigationExtData => {
  if (!out.ok) throw new Error(`refused: ${out.code}`);
  return InvestigationExt.parse(out.value.model.ext?.data);
};

describe("readForAssistant: a stored investigation", () => {
  it("serves the page's model as a person's page has it, with every action removed and only the list link", async () => {
    const out = await read();
    if (!out.ok) throw new Error(`refused: ${out.code}`);
    const page = await dispatchView(ctx(), HREF);
    if (!page.ok) throw new Error("page refused");
    // A running investigation offers Continue and Cancel to the person; the assistant is offered none.
    expect(page.value.actions.map((a) => a.action)).toEqual(["operations.continue-investigation", "operations.cancel-investigation"]);
    expect(out.value).toMatchObject({
      type: "assistant-view",
      view: "operations.investigation",
      org: ORG_A,
      cost: "db",
      ext: INVESTIGATION_EXT_SCHEMA,
      attached: [],
      withheld: [],
    });
    expect(out.value.model.actions).toEqual([]);
    const { attached: _a, signals: _s, live: _l, ...rest } = page.value;
    void [_a, _s, _l];
    expect(out.value.model).toEqual({ ...rest, actions: [] });
    // Only the listed link; the entity is the operation, the one a path may name.
    expect(out.value.model.links.map((l) => l.id)).toEqual([INVESTIGATIONS_LINK]);
    expect(out.value.model.entity).toMatchObject({ kind: "operations.operation", id: OP });
    expect(JSON.stringify(out.value)).not.toContain("operations.continue-investigation");
    expect(JSON.stringify(out.value)).not.toContain("operations.cancel-investigation");
    // The microgrid's name labels the trail, which the host fills and ADR-007 decision 6 admits (the names of the
    // organization, community, microgrid and edges); no other name is in the answer.
    expect(JSON.stringify(out.value.model.trail)).toContain("Kiwumu");
    expect(dispose).toHaveBeenCalled();
  });

  it("withholds the assistant's run, the section under the page that is not on the read list, without loading it", async () => {
    const runView = registered(VIEWS.find((v) => v.id === "operations.investigation-run") as ViewDef);
    const getAssistantRunHistory = vi.fn();
    composeOperationsReader.mockImplementation(async () => ({ ok: true, data: { operations: { getInvestigation, getAssistantRunHistory }, dispose } }));
    const base = await surfaceSnapshot();
    surfaceSnapshot.mockImplementation(async () => ({ ...base, views: [investigationView, listView, runView] }));

    const out = await read();
    if (!out.ok) throw new Error(`refused: ${out.code}`);
    // Named as a section the read interface withheld (as every unlisted attached view is), and never read.
    expect(out.value.attached).toEqual([]);
    expect(out.value.withheld).toEqual([
      expect.objectContaining({ what: "view", view: "operations.investigation-run", title: "Assistant run", hint: "section" }),
    ]);
    expect(getAssistantRunHistory).not.toHaveBeenCalled();
    // Nothing of the run is in the answer, and the investigation's own keys are the ones the entry pins.
    const text = JSON.stringify(out.value);
    expect(text).not.toMatch(/run_status|run_harness|run_cap|result_source|scripted/);
    // The person's page lists the section; the assistant's answer holds none of its content.
    const page = await dispatchView(ctx(), HREF);
    if (!page.ok) throw new Error("page refused");
    expect(page.value.attached.map((a) => [a.view, a.hint])).toEqual([["operations.investigation-run", "section"]]);
  });

  it("keeps the ext's rows intact, whole and in order, with the record's evidence id once", async () => {
    const out = await read();
    const ext = extOf(out);
    expect(ext.records).toHaveLength(1);
    const [record] = ext.records;
    expect(record).toMatchObject({ state: "stored", evidence: found!.evidence[0].id, outcome: "read", omitted: 0 });
    if (record.state !== "stored") throw new Error("not stored");
    // The snapshot's items, one row each, the meters last.
    const kinds = record.rows.map((r) => r.row);
    expect(kinds).toContain("series");
    expect(kinds).toContain("summary");
    expect(kinds.lastIndexOf("meter")).toBe(kinds.length - 1);
    // Nothing is withheld and nothing was nulled: the ext the host parsed is the one the model built.
    expect(out.ok && out.value.withheld).toEqual([]);
  });

  it("serves a completed investigation's result, and every citation in it reads in the answer's own ext", async () => {
    const evidence = stored(1, exampleReadSnapshot());
    const result = ESCALATION_RESULT(evidence.id);
    found = { investigation: investigationRow({ status: "completed", result, endedAt: "2026-11-21T08:30:09Z" }), evidence: [evidence] };
    const out = await read();
    const ext = extOf(out);
    if (!out.ok) throw new Error("refused");
    // A finished investigation offers no action to anyone.
    expect(out.value.model.actions).toEqual([]);
    const records = new Map(ext.records.map((r) => [r.evidence, r] as const));
    const cites = [
      ...result.findings.flatMap((f) => f.cites),
      ...result.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
      ...result.unavailable.flatMap((u) => u.cites),
    ];
    expect(cites.length).toBeGreaterThan(5);
    for (const cite of cites) {
      const [id, pointer] = cite.split("#");
      const record = records.get(id);
      expect(record, `a record for ${cite}`).toBeDefined();
      expect(readCitation(record!, pointer), cite).not.toBeUndefined();
    }
    // The page's own text names each citation as a plain pointer, by the record's place in the list.
    expect(JSON.stringify(out.value.model.body)).toContain("Record 1: /items/dark_lowbat");
  });

  it("reads every citation the investigator writes for a stored read, from the answer's ext alone", async () => {
    const evidence = stored(1, exampleReadSnapshot());
    const result = investigate([{ id: evidence.id, snapshot: evidence.snapshot! }]);
    found = { investigation: investigationRow({ status: "completed", result, endedAt: "2026-11-21T08:30:09Z" }), evidence: [evidence] };
    const ext = extOf(await read());
    const record = ext.records[0];
    const cites = [
      ...result.findings.flatMap((f) => f.cites),
      ...result.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
      ...result.unavailable.flatMap((u) => u.cites),
    ];
    expect(cites.length).toBeGreaterThan(0);
    for (const cite of cites) {
      const [id, pointer] = cite.split("#");
      expect(id).toBe(record.evidence);
      expect(readCitation(record, pointer), cite).not.toBeUndefined();
    }
  });

  it("serves a refused read's closed reason in fixed copy, with the record and its result", async () => {
    const evidence = stored(1, exampleRefusedSnapshot("provider_unavailable"));
    found = {
      investigation: investigationRow({ status: "completed", result: REFUSED_RESULT(evidence.id), endedAt: "2026-11-21T08:30:09Z" }),
      evidence: [evidence],
    };
    const out = await read();
    const ext = extOf(out);
    expect(ext.records[0]).toMatchObject({ state: "stored", outcome: "refused" });
    expect(readCitation(ext.records[0], "/items/read/from/status")).not.toBeUndefined();
    expect(JSON.stringify(out)).toContain("Why it was refused");
  });

  it("serves the answered result with the one citation it makes", async () => {
    const evidence = stored(1, exampleReadSnapshot());
    found = { investigation: investigationRow({ status: "completed", result: ANSWERED_RESULT(evidence.id), endedAt: "2026-11-21T08:30:09Z" }), evidence: [evidence] };
    const ext = extOf(await read());
    expect(readCitation(ext.records[0], "/items/dark_lowbat")).not.toBeUndefined();
  });

  it("keeps the unreadable-record and unreadable-result lines, with nothing of what did not parse", async () => {
    const garbage = { schema: "site-day-evidence/1", items: { secret: "CANARY-GARBAGE-3a91" } };
    found = {
      investigation: investigationRow({ status: "completed", result: { nope: "CANARY-RESULT-3a91" }, endedAt: "2026-11-21T08:30:09Z" }),
      evidence: [{ ...stored(1, exampleReadSnapshot()), snapshot: garbage as never }],
    };
    const out = await read();
    const ext = extOf(out);
    expect(ext.records).toEqual([{ state: "unreadable", evidence: found.evidence[0].id }]);
    const json = JSON.stringify(out);
    expect(json).toContain(UNREADABLE_RECORD);
    expect(json).toContain(UNREADABLE_RESULT);
    expect(json).not.toContain("CANARY-GARBAGE-3a91");
    expect(json).not.toContain("CANARY-RESULT-3a91");
  });

  it("is served while the plugin is off, under the gate's notice, as the page is", async () => {
    gates.set("operations", { ok: false, status: 409, code: "operations_disabled", message: "Investigations are turned off for this organization." });
    const out = await read();
    if (!out.ok) throw new Error(`refused: ${out.code}`);
    expect(out.value.model.notice?.text).toContain("Investigations");
    expect(out.value.model.actions).toEqual([]);
    expect(extOf(out).records).toHaveLength(1);
  });

  it("does not serve the list view, which is not on the list", async () => {
    const out = await read(`/microgrids/${MG}/investigations`);
    expect(out).toMatchObject({ ok: false, code: "assistant_not_listed" });
    expect(getInvestigation).not.toHaveBeenCalled();
  });
});

describe("readForAssistant: who is refused", () => {
  it("refuses an agent client as a page that does not exist, before the loader runs: the entry sets no agentClient", async () => {
    const out = await read(HREF, ORG_A, AGENT_CALLER);
    expect(out).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(getInvestigation).not.toHaveBeenCalled();
    expect(composeOperationsReader).not.toHaveBeenCalled();
  });

  it("gives an agent client the answer a path that names no view gets", async () => {
    const nothing = await read(`/microgrids/${MG}/nothing-here`, ORG_A, AGENT_CALLER);
    const out = await read(HREF, ORG_A, AGENT_CALLER);
    expect(out).toEqual(nothing);
  });

  it("refuses a person with only tenant rows, before any read", async () => {
    roles = [tenantOf("e7100000-0000-4000-8009-000000000001")];
    const out = await read();
    expect(out).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(getInvestigation).not.toHaveBeenCalled();
  });

  it("refuses another organization's manager, whichever organization they name", async () => {
    roles = [managerOf(ORG_B)];
    for (const org of [ORG_A, ORG_B]) {
      const out = await read(HREF, org);
      expect(out, org).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    }
    expect(getInvestigation).not.toHaveBeenCalled();
  });

  it("refuses a read tied to another organization than the investigation's", async () => {
    roles = [managerOf(ORG_A), managerOf(ORG_B)];
    const out = await read(HREF, ORG_B);
    expect(out).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(getInvestigation).not.toHaveBeenCalled();
  });

  it("answers an investigation under another microgrid's path as not found", async () => {
    found = { investigation: investigationRow({ microgridId: "00000000-0000-4000-8000-0000000000b2" }), evidence: [] };
    const out = await read();
    expect(out).toMatchObject({ ok: false, status: 404 });
  });
});

/** An investigation whose records are `snapshots` and whose result cites as much as a result may. */
function worst(snapshots: SiteDayEvidenceRead[] | Parameters<typeof stored>[1][], citing: number) {
  const evidence = snapshots.map((s, i) => stored(i + 1, s));
  const result = largestResult(evidenceId(citing));
  found = { investigation: investigationRow({ status: "completed", result, endedAt: "2026-11-21T08:30:09Z" }), evidence };
  return result;
}

describe("readForAssistant: the worst case against the host's cap", () => {
  const { snapshot: largest } = largestSnapshot();
  /** Headroom the answer keeps under the cap, so a change that eats it fails here before the cap is reached. */
  const HEADROOM = 40_000;

  it("serves the largest read with two refusals and the most citations, whole, under the cap with room", async () => {
    const result = worst([exampleRefusedSnapshot("provider_unavailable"), exampleRefusedSnapshot("metering_disabled"), largest], 3);
    expect(citationsIn(result)).toBe(120);
    const out = await read();
    if (!out.ok) throw new Error(`refused: ${out.code}`);
    const chars = JSON.stringify(out.value).length;
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS - HEADROOM);
    expect(chars).toBeGreaterThan(100_000);
    const ext = extOf(out);
    // Nothing was cut, and every record is stored.
    expect(ext.records.map((r) => (r.state === "stored" ? r.omitted : -1))).toEqual([0, 0, 0]);
  });

  it("serves a 500-meter site and the densest gaps and sources the database can store", async () => {
    const meters = snapshotWith(500);
    expect(storedBytes(meters)).toBeGreaterThan(80_000);
    const withGaps = (n: number): SiteDayEvidenceRead => {
      const base = snapshotWith(0);
      return {
        ...base,
        items: {
          ...base.items,
          no_data: { c: "calculated", k: "no_data", ranges: Array.from({ length: n }, () => [0, 1] as [number, number]), min: n, ruledOut: Array.from({ length: n }, () => ({ grid: null, soc: null })) },
        },
      };
    };
    const gaps = densest(withGaps).snapshot;
    expect(storedBytes(gaps)).toBeLessThanOrEqual(STORED_MAX_BYTES);
    for (const snapshot of [meters, gaps]) {
      expect(siteDayEvidenceSchema.safeParse(snapshot).success).toBe(true);
      worst([snapshot], 1);
      const out = await read();
      if (!out.ok) throw new Error(`refused: ${out.code}`);
      expect(JSON.stringify(out.value).length).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
      expect(extOf(out).records[0]).toMatchObject({ state: "stored", omitted: 0 });
    }
  });

  it("says what it cut when records together are more than an operation can store, and still serves the answer", async () => {
    worst([largest, largest, largest], 3);
    const out = await read();
    if (!out.ok) throw new Error(`refused: ${out.code}`);
    expect(JSON.stringify(out.value).length).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
    const omitted = extOf(out).records.map((r) => (r.state === "stored" ? r.omitted : 0));
    expect(omitted[0]).toBe(0);
    expect(omitted.some((n) => n > 0)).toBe(true);
  });
});
