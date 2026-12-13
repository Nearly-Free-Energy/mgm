/**
 * The investigation views' loaders and the `operations.operation` entity's
 * lookup (#133 A2-13), with the capability and the database replaced:
 *
 *  - they compose the read-only composer and nothing else (the mock of
 *    ../../compose offers no other export, so a loader reaching the writing
 *    composer fails here), and dispose in every outcome;
 *  - a refusal carries the loader's fixed copy by status and code, never the
 *    capability's message;
 *  - an investigation under another microgrid's path is not found;
 *  - the lookup selects `org_id` alone, through the caller's own client.
 *
 * The database-backed half, with the real policies and the plugin off, is
 * ../../__tests__/start.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { InstallationRequest, SurfaceRequest } from "@/lib/gui/surface";
import type { OperationsResult } from "../../repository";
import type { AssistantRunHistory, InvestigationDetail } from "../../types";
import { investigation as example, record } from "../examples";
import { exampleRefusedSnapshot } from "../evidence-examples";

const dispose = vi.fn(async () => {});
const reader = {
  getInvestigation: vi.fn<(id: string) => Promise<OperationsResult<InvestigationDetail>>>(),
  listInvestigations: vi.fn(),
  getAssistantRunHistory: vi.fn<(id: string) => Promise<OperationsResult<AssistantRunHistory>>>(),
};
const compose = vi.fn();
vi.mock("../../compose", () => ({
  // The one composer a loader may use. Any other export is absent on purpose.
  composeOperationsReader: (options: unknown) => compose(options),
}));

// The assistant plugin's state, which the investigation loader reads to offer Ask the assistant.
const pluginOn = vi.fn<(client: unknown, org: string, plugin: string) => Promise<boolean>>();
vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: (client: unknown, org: string, plugin: string) => pluginOn(client, org, plugin),
}));

import { loadInvestigation, operationOrganization } from "../investigation";
import { loadInvestigationRun } from "../investigation-run";
import { run } from "../investigation-run-examples";
import { ASSISTANT_RUN_CAP } from "../../assistant-run";
import { NO_RUN_ASSISTANT_OFF_NEXT_STEP, NO_RUN_NEXT_STEP } from "../../copy";
import { loadInvestigations } from "../investigations";
import { INVESTIGATION_REFUSALS } from "../refusals";

const ORG = "00000000-0000-4000-8000-0000000000a0";
const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";
const failure = (status: 400 | 401 | 403 | 404 | 500 | 503, code: string) => ({
  ok: false as const,
  status,
  code,
  message: "RAW-MESSAGE-FROM-THE-DATABASE",
});

function client(microgrid: unknown, error: unknown = null) {
  const calls: unknown[][] = [];
  const chain = {
    select: (...args: unknown[]) => (calls.push(["select", ...args]), chain),
    eq: (...args: unknown[]) => (calls.push(["eq", ...args]), chain),
    maybeSingle: async () => ({ data: microgrid, error }),
  };
  return { from: (table: string) => (calls.push(["from", table]), chain), calls } as never;
}

const request = (over: Partial<SurfaceRequest> = {}): SurfaceRequest => ({
  supabase: client({ id: MICROGRID, timezone: "Africa/Kampala" }),
  user: { id: "u" } as never,
  roles: [],
  organizationId: ORG,
  params: { id: MICROGRID, operationId: OP },
  search: new URLSearchParams(),
  locale: "en-GB",
  now: new Date("2026-11-25T09:00:00+03:00"),
  fmt: createFmt({ locale: "en-GB" }),
  ...over,
});

const detail = (microgridId = MICROGRID): InvestigationDetail => ({
  investigation: example(1, { microgridId, status: "running" }),
  evidence: [],
});

const history = (over: Partial<AssistantRunHistory> = {}, microgridId = MICROGRID): AssistantRunHistory => ({
  investigation: example(1, { microgridId, status: "running" }),
  run: null,
  startedLast24h: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  compose.mockResolvedValue({ ok: true, data: { operations: reader, scope: {}, dispose } });
  reader.getInvestigation.mockResolvedValue({ ok: true, data: detail() });
  reader.listInvestigations.mockResolvedValue({ ok: true, data: [example(1)] });
  reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history() });
  pluginOn.mockReset().mockResolvedValue(false);
});

describe("loadInvestigation", () => {
  it("reads the stored investigation through the read-only composer for the request's organization, and disposes", async () => {
    const loaded = await loadInvestigation(request());
    expect(loaded).toMatchObject({ ok: true, model: { title: expect.stringContaining("Investigation of") } });
    expect(compose).toHaveBeenCalledWith({ supabase: expect.anything(), organizationId: ORG });
    expect(reader.getInvestigation).toHaveBeenCalledWith(OP);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("offers Ask the assistant on a running investigation only while the assistant plugin is on, reading its state for this organization", async () => {
    const actions = async () => {
      const loaded = await loadInvestigation(request());
      if (!loaded.ok) throw new Error("not loaded");
      return loaded.model.actions.map((a) => a.action);
    };
    pluginOn.mockResolvedValue(true);
    expect(await actions()).toEqual(["operations.assist-investigation", "operations.continue-investigation", "operations.cancel-investigation"]);
    expect(pluginOn).toHaveBeenCalledWith(expect.anything(), ORG, "assistant");
    pluginOn.mockResolvedValue(false);
    expect(await actions()).toEqual(["operations.continue-investigation", "operations.cancel-investigation"]);
    // A state that cannot be read is not on: the action is not offered on a guess.
    pluginOn.mockRejectedValue(new Error("down"));
    expect(await actions()).toEqual(["operations.continue-investigation", "operations.cancel-investigation"]);
  });

  it("offers Ask the assistant only while the investigation has no run and the cap has room, reading the run through the same reader", async () => {
    const actions = async () => {
      const loaded = await loadInvestigation(request());
      if (!loaded.ok) throw new Error("not loaded");
      return loaded.model.actions.map((a) => a.action);
    };
    const kept = ["operations.continue-investigation", "operations.cancel-investigation"];
    pluginOn.mockResolvedValue(true);
    // No run, room under the cap: offered.
    expect(await actions()).toContain("operations.assist-investigation");
    expect(reader.getAssistantRunHistory).toHaveBeenCalledWith(OP);
    // A run that stopped, expired or is in progress: the second try is refused by the database, so it is not offered.
    for (const status of ["stopped_budget", "error", "expired", "running", "completed", "stopped_cancel"] as const) {
      reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ run: run(1, { status }) }) });
      expect(await actions(), status).toEqual(kept);
    }
    // The cap spent, with no run here.
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ startedLast24h: ASSISTANT_RUN_CAP }) });
    expect(await actions()).toEqual(kept);
    // Room just under it.
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ startedLast24h: ASSISTANT_RUN_CAP - 1 }) });
    expect(await actions()).toContain("operations.assist-investigation");
    // A record that cannot be read is not offered on a guess; the page still loads.
    reader.getAssistantRunHistory.mockResolvedValue(failure(503, "operations_unavailable"));
    expect(await actions()).toEqual(kept);
    expect(dispose).toHaveBeenCalled();
  });

  it("reads no run record when the assistant is off or the investigation is not running", async () => {
    pluginOn.mockResolvedValue(false);
    await loadInvestigation(request());
    reader.getInvestigation.mockResolvedValue({ ok: true, data: { investigation: example(1, { status: "completed", result: null }), evidence: [] } });
    pluginOn.mockResolvedValue(true);
    await loadInvestigation(request());
    expect(reader.getAssistantRunHistory).not.toHaveBeenCalled();
  });

  it("does not read the assistant plugin's state for an investigation that is not running", async () => {
    reader.getInvestigation.mockResolvedValue({ ok: true, data: { investigation: example(1, { status: "completed", result: null }), evidence: [] } });
    pluginOn.mockResolvedValue(true);
    const loaded = await loadInvestigation(request());
    expect(loaded).toMatchObject({ ok: true, model: { actions: [] } });
    expect(pluginOn).not.toHaveBeenCalled();
  });

  it("does not find an investigation under another microgrid's path, however it is spelled", async () => {
    reader.getInvestigation.mockResolvedValue({ ok: true, data: detail("00000000-0000-4000-8000-0000000000a2") });
    expect(await loadInvestigation(request())).toEqual(INVESTIGATION_REFUSALS.notFound);
    expect(dispose).toHaveBeenCalledTimes(1);
    // The host lowercases a core id; the capability's is lowercase, so an uppercase path still matches.
    reader.getInvestigation.mockResolvedValue({ ok: true, data: detail() });
    expect(await loadInvestigation(request({ params: { id: MICROGRID.toUpperCase(), operationId: OP } }))).toMatchObject({ ok: true });
  });

  it.each([
    [failure(401, "operations_unauthenticated"), 403],
    [failure(403, "operations_forbidden"), 403],
    [failure(403, "operations_scope_mismatch"), 404],
    [failure(404, "operations_not_found"), 404],
    [failure(400, "operations_invalid_operation_id"), 404],
    [failure(500, "operations_unavailable"), 500],
    [failure(503, "operations_unavailable"), 503],
  ])("answers a capability refusal with fixed copy: %j is %i", async (refusal, status) => {
    reader.getInvestigation.mockResolvedValue(refusal);
    const loaded = await loadInvestigation(request());
    expect(loaded).toMatchObject({ ok: false, status });
    expect(JSON.stringify(loaded)).not.toContain("RAW-MESSAGE");
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("answers a refused composition with fixed copy and has nothing to dispose", async () => {
    compose.mockResolvedValue(failure(403, "operations_forbidden"));
    expect(await loadInvestigation(request())).toEqual(INVESTIGATION_REFUSALS.forbidden);
    expect(reader.getInvestigation).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });

  it("disposes when the read throws", async () => {
    reader.getInvestigation.mockRejectedValue(new Error("boom"));
    await expect(loadInvestigation(request())).rejects.toThrow("boom");
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  const refused = (snapshot: unknown): InvestigationDetail => ({
    investigation: example(1, { microgridId: MICROGRID, status: "running" }),
    evidence: [
      {
        id: record(1).id,
        attemptKey: "00000000-0000-4000-8000-0000000000aa",
        schemaName: "site-day-evidence/1",
        outcome: "refused",
        size: 600,
        capturedAt: "2026-11-25T06:00:04Z",
        snapshot: snapshot as never,
      },
    ],
  });

  it("reduces a stored snapshot to a refusal's closed reason on the page, and to closed codes in the ext", async () => {
    // The page shows the reason in words: its sections carry neither the reason's code nor the stored `from`.
    reader.getInvestigation.mockResolvedValue({ ok: true, data: refused(exampleRefusedSnapshot("provider_unavailable")) });
    const loaded = await loadInvestigation(request());
    if (!loaded.ok) throw new Error("refused");
    expect(JSON.stringify(loaded.model.body)).toContain("The metering source could not be reached.");
    expect(JSON.stringify(loaded.model.body)).not.toMatch(/provider_unavailable|METERING_UNAVAILABLE|502/);
    // The ext holds them as the closed codes they are, for a reader that cites the record's `read` item.
    expect(loaded.model.ext?.data).toMatchObject({
      records: [{ state: "stored", outcome: "refused", rows: [{ row: "read", ptr: "/items/read", reason: "provider_unavailable", code: "METERING_UNAVAILABLE", status: 502 }] }],
    });
  });

  it("serves a snapshot that does not parse as unreadable, with none of its content, page or ext", async () => {
    // A refusal whose stored code is none of §6's: parse-on-read refuses it, whoever handed it over.
    reader.getInvestigation.mockResolvedValue({
      ok: true,
      data: refused({
        items: { read: { c: "unavailable", k: "read", reason: "provider_unavailable", from: { status: 503, code: "SECRET-FROM-CODE" } } },
      }),
    });
    const loaded = await loadInvestigation(request());
    expect(JSON.stringify(loaded)).not.toMatch(/SECRET-FROM-CODE|provider_unavailable/);
    expect(JSON.stringify(loaded)).toContain("This record could not be read as site-day evidence");
    expect(loaded.ok && loaded.model.ext?.data).toMatchObject({ records: [{ state: "unreadable", evidence: record(1).id }] });
  });
});

describe("loadInvestigationRun", () => {
  it("reads the run and the count through the read-only composer for the request's organization, and disposes", async () => {
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ run: run(1, { status: "stopped_budget", stop: "budget_tool_calls" }), startedLast24h: 9 }) });
    const loaded = await loadInvestigationRun(request());
    expect(loaded).toMatchObject({ ok: true, model: { title: "Assistant run" } });
    expect(compose).toHaveBeenCalledWith({ supabase: expect.anything(), organizationId: ORG });
    expect(reader.getAssistantRunHistory).toHaveBeenCalledWith(OP);
    // The run is all it reads: no evidence, and no plugin state for an investigation that has a run.
    expect(reader.getInvestigation).not.toHaveBeenCalled();
    expect(pluginOn).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(loaded)).toContain("9 of 50");
  });

  it("tells a person with no run to ask the assistant only while the assistant is on, the way the investigation offers Ask", async () => {
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ run: null, startedLast24h: 3 }) });
    pluginOn.mockResolvedValue(true);
    const on = JSON.stringify(await loadInvestigationRun(request()));
    expect(pluginOn).toHaveBeenCalledWith(expect.anything(), ORG, "assistant");
    expect(on).toContain(NO_RUN_NEXT_STEP);
    for (const off of [() => pluginOn.mockResolvedValue(false), () => pluginOn.mockRejectedValue(new Error("down"))]) {
      off();
      const said = JSON.stringify(await loadInvestigationRun(request()));
      expect(said).toContain(NO_RUN_ASSISTANT_OFF_NEXT_STEP);
      expect(said).not.toContain(NO_RUN_NEXT_STEP);
    }
    // A spent cap is no reason to say Ask while the assistant is off.
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ run: null, startedLast24h: ASSISTANT_RUN_CAP }) });
    expect(JSON.stringify(await loadInvestigationRun(request()))).toContain(NO_RUN_ASSISTANT_OFF_NEXT_STEP);
  });

  it("does not read the assistant's state for an investigation that has ended", async () => {
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({ investigation: example(1, { microgridId: MICROGRID, status: "cancelled", endedAt: "2026-11-21T08:30:09Z" }) }) });
    await loadInvestigationRun(request());
    expect(pluginOn).not.toHaveBeenCalled();
  });

  it("does not find an investigation under another microgrid's path", async () => {
    reader.getAssistantRunHistory.mockResolvedValue({ ok: true, data: history({}, "00000000-0000-4000-8000-0000000000a2") });
    expect(await loadInvestigationRun(request())).toEqual(INVESTIGATION_REFUSALS.notFound);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [failure(403, "operations_forbidden"), 403],
    [failure(403, "operations_scope_mismatch"), 404],
    [failure(404, "operations_not_found"), 404],
    [failure(503, "operations_unavailable"), 503],
  ])("answers a refusal with fixed copy: %j is %i", async (refusal, status) => {
    reader.getAssistantRunHistory.mockResolvedValue(refusal);
    const loaded = await loadInvestigationRun(request());
    expect(loaded).toMatchObject({ ok: false, status });
    expect(JSON.stringify(loaded)).not.toContain("RAW-MESSAGE");
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("answers a refused composition with fixed copy and has nothing to dispose", async () => {
    compose.mockResolvedValue(failure(403, "operations_forbidden"));
    expect(await loadInvestigationRun(request())).toEqual(INVESTIGATION_REFUSALS.forbidden);
    expect(dispose).not.toHaveBeenCalled();
  });

  it("disposes when the read throws", async () => {
    reader.getAssistantRunHistory.mockRejectedValue(new Error("boom"));
    await expect(loadInvestigationRun(request())).rejects.toThrow("boom");
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe("loadInvestigations", () => {
  it("lists the microgrid's investigations through the read-only composer, and starts at yesterday in the microgrid's zone", async () => {
    const loaded = await loadInvestigations(request());
    expect(loaded).toMatchObject({
      ok: true,
      model: { actions: [{ action: "operations.start-investigation", prefill: { date: "2026-11-24" } }] },
    });
    expect(reader.listInvestigations).toHaveBeenCalledWith(MICROGRID, { limit: 200 });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("starts at yesterday in UTC for a microgrid whose stored zone this installation cannot use", async () => {
    // 22:30 UTC on the 24th is the 25th in Kampala, but still the 24th in UTC.
    const loaded = await loadInvestigations(
      request({ supabase: client({ id: MICROGRID, timezone: "Not/AZone" }), now: new Date("2026-11-24T22:30:00Z") })
    );
    expect(loaded).toMatchObject({ ok: true, model: { actions: [{ prefill: { date: "2026-11-23" } }] } });
  });

  it("refuses a microgrid it cannot read, and one that is not there, before composing anything", async () => {
    expect(await loadInvestigations(request({ supabase: client(null, { message: "RAW" }) }))).toEqual(INVESTIGATION_REFUSALS.unavailable);
    expect(await loadInvestigations(request({ supabase: client(null) }))).toEqual(INVESTIGATION_REFUSALS.microgridNotFound);
    expect(compose).not.toHaveBeenCalled();
  });

  it("answers a refused list with fixed copy and disposes", async () => {
    reader.listInvestigations.mockResolvedValue(failure(503, "operations_unavailable"));
    expect(await loadInvestigations(request())).toEqual(INVESTIGATION_REFUSALS.unavailable);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe("the operations.operation entity's organization lookup", () => {
  const as = (supabase: unknown) => ({ ...request(), organizationId: null, supabase }) as unknown as InstallationRequest;

  it("reads org_id alone, through the caller's own client, and answers it", async () => {
    const supabase = client({ org_id: ORG });
    expect(await operationOrganization(as(supabase), OP)).toBe(ORG);
    expect((supabase as unknown as { calls: unknown[][] }).calls).toEqual([
      ["from", "operations"],
      ["select", "org_id"],
      ["eq", "id", OP],
    ]);
  });

  it("answers null for an investigation the caller's policy hides, and for an id that is not a uuid, reading nothing", async () => {
    expect(await operationOrganization(as(client(null)), OP)).toBeNull();
    const untouched = client({ org_id: ORG });
    expect(await operationOrganization(as(untouched), "not-a-uuid")).toBeNull();
    expect((untouched as unknown as { calls: unknown[][] }).calls).toEqual([]);
  });

  it("throws when the read fails, which the host answers as unavailable and not as a missing page", async () => {
    await expect(operationOrganization(as(client(null, { message: "down" })), OP)).rejects.toThrow("down");
  });
});
