/**
 * The host's reader for the assistant harness (../harness-read.ts; #133
 * A3-6, ADR-009 decisions 3 and 6): ReadPort over readForAssistant, in the
 * person's own session. The list, the snapshot, the gate and the clients are
 * fakes, as in agent-read.test.ts; assistant-read.test.ts covers the read
 * interface's own rules. What is pinned here is what the reader adds: the
 * gate is asked first, for the one organization, on every read; a tenant, an
 * agent client and an unreachable organization are refused; every host
 * refusal is a closed code with nothing of its message; and what comes back
 * is what readForAssistant returned.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { siteDayResultSchema } from "@/lib/operations/site-day-result";
import { createHarness } from "@/lib/assistant/harness/runner";
import { scriptedModel } from "@/lib/assistant/harness/scripted";
import { READ_REFUSALS, type ModelPort, type ReadRow } from "@/lib/assistant/harness/ports";
import { ToolRegistry, type ViewReadTool } from "@/lib/assistant/harness/registry";
import { BUDGETS, CITATION, PROPOSAL, options } from "@/lib/assistant/harness/__tests__/fixtures";
import type { MgmPluginName } from "@/lib/plugins/bundled";
import type { GateDecision } from "@/lib/runtime/gate";
import type { AssistantRead } from "../../../assistant-reads";
import type { ViewDef } from "../../../surface";
import type { RegisteredView, SurfaceSnapshot } from "../surface-registry";

const events: string[] = vi.hoisted(() => []);
/** The organization a view's path resolves to (resolveTargetOrganization), as each case sets it. */
const resolved = vi.hoisted(() => ({ org: "e7100000-0000-4000-8000-000000000001" }));
const checkGate = vi.fn();
vi.mock("@/lib/runtime/gate", async (importOriginal) => ({
  codePrefix: (await importOriginal<typeof import("@/lib/runtime/gate")>()).codePrefix,
  checkGate: (...args: unknown[]) => checkGate(...args),
  resolveTargetOrganization: async () => resolved.org,
}));
let snapshot: SurfaceSnapshot;
/** Run while the surface is looked up (step 4), as a case sets it. */
const onSnapshot = vi.hoisted(() => ({ run: null as null | (() => void) }));
vi.mock("../snapshot", () => ({
  surfaceSnapshot: async () => {
    onSnapshot.run?.();
    return snapshot;
  },
}));
/** The code-owned list, as each case sets it. */
const reads: AssistantRead[] = vi.hoisted(() => []);
vi.mock("@/lib/gui/assistant-reads", () => ({ ASSISTANT_READS: reads }));
vi.mock("../organization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../organization")>();
  return {
    ...actual,
    selectOrganization: vi.fn(async (...args: Parameters<typeof actual.selectOrganization>) => {
      events.push("select");
      return actual.selectOrganization(...args);
    }),
  };
});
vi.mock("../assistant-read", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../assistant-read")>();
  return {
    ...actual,
    readForAssistant: vi.fn(async (...args: Parameters<typeof actual.readForAssistant>) => {
      events.push("readForAssistant");
      return (actual.readForAssistant as (...a: unknown[]) => unknown)(...args);
    }),
  };
});

import { hostReadPort, readRefusalFor, wholeViewProjection } from "../harness-read";
import { WITHHELD_NOTE, readForAssistant } from "../assistant-read";
import { AGENT_CALLER, ORG_A, ORG_B, contextFor, managerOf, superAdmin, tableClient, tenantOf } from "./host-fakes";

const MG = "e7100000-0000-4000-8002-0000000000a1";
const OP = "e7100000-0000-4000-8002-0000000000b2";
const EDGE = "e7100000-0000-4000-8002-0000000000c3";
const TENANT = "e7100000-0000-4000-8009-000000000001";
const CANARY = "CANARY-9c41";
const VIEW = "ops.inv";
const OFF: GateDecision = { ok: false, status: 409, code: "assistant_disabled", message: `The assistant is disabled for this organization. ${CANARY}` };
const GATE_DOWN: GateDecision = { ok: false, status: 503, code: "assistant_gate_unavailable", message: `Could not check. ${CANARY}` };
const TARGET = { view: VIEW, params: { id: MG } };
const signal = () => new AbortController().signal;

const Ext = z.strictObject({ records: z.array(z.strictObject({ evidence: z.string(), n: z.number() })), secret: z.string().nullable() });
const EXT = { schema: "ops.inv@1", data: { records: [{ evidence: "33333333-3333-4333-8333-333333333333", n: 1 }], secret: CANARY } };

function view(id: string, path: string, o: { agent?: "read"; model?: Record<string, unknown>; ext?: boolean; scope?: "tenant"; params?: Record<string, string> } = {}): RegisteredView {
  const model = o.model ?? { title: id, actions: [], body: { tiles: [] }, ext: { schema: EXT.schema, data: { records: EXT.data.records, secret: null } } };
  return {
    plugin: "metering" as MgmPluginName,
    def: {
      id,
      path,
      kind: "metrics",
      params: o.params ?? { id: "microgrid" },
      entity: "id",
      cost: "db",
      declares: { keys: ["soc"] },
      examples: [{ title: `${id} example` }],
      ...(o.agent ? { agent: o.agent } : {}),
      ...(o.scope ? { scope: o.scope } : {}),
      ...(o.ext === false ? {} : { ext: { schema: EXT.schema, zod: Ext } }),
      load: vi.fn(async () => {
        events.push("load");
        return { ok: true, model };
      }),
    } as unknown as ViewDef,
  };
}
const loadOf = (v: RegisteredView) => v.def.load as unknown as ReturnType<typeof vi.fn>;
const viewEntry = (id: string, o: { withhold?: string[]; links?: string[] } = {}): AssistantRead => ({
  kind: "view",
  id,
  declares: { keys: [], ext: null },
  links: o.links ?? [],
  ...(o.withhold ? { withhold: { ext: o.withhold } } : {}),
});
const list = (...entries: AssistantRead[]) => reads.splice(0, reads.length, ...entries);
function snapshotOf(views: RegisteredView[]): SurfaceSnapshot {
  return { views, actions: new Map(), nav: [], signals: [], status: [], search: [], entities: new Map(), guis: [] } as unknown as SurfaceSnapshot;
}

let gates: Map<string, GateDecision>;
let roles = [managerOf(ORG_A)];
let newClient: ReturnType<typeof vi.fn<() => Promise<SupabaseClient>>>;
let tables: Parameters<typeof tableClient>[0];
let inv: RegisteredView;

const ctx = () => contextFor(roles, newClient);
const port = (org = ORG_A, o?: Parameters<typeof hostReadPort>[2]) => hostReadPort(ctx(), org, o);
const askedGates = () => checkGate.mock.calls.map(([, r]) => r as { plugin: string; target: { kind: string; id: string }; access: string });

beforeEach(() => {
  events.length = 0;
  onSnapshot.run = null;
  resolved.org = ORG_A;
  roles = [managerOf(ORG_A)];
  gates = new Map();
  tables = {
    microgrids: { data: [{ id: MG, name: "Kiwumu", community_id: null, timezone: "Africa/Kampala", address_country: "Uganda", lat: 0.3, lng: 32.6 }] },
    organizations: { data: [{ id: ORG_A, name: "Alpha" }, { id: ORG_B, name: "Beta" }] },
  };
  newClient = vi.fn(async () => tableClient(tables).client);
  checkGate.mockReset().mockImplementation(async (_s: unknown, r: { plugin: string; target: { id: string } }) => {
    events.push(`gate:${r.plugin}`);
    return gates.get(r.plugin) ?? { ok: true, organizationId: r.target.id };
  });
  vi.mocked(readForAssistant).mockClear();
  inv = view(VIEW, "/microgrids/[id]/operations", { agent: "read" });
  snapshot = snapshotOf([inv]);
  list(viewEntry(VIEW));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("hostReadPort, a read", () => {
  it("asks the assistant plugin's gate first, as a write, for the one organization, before anything is selected, resolved or loaded", async () => {
    const out = await port().read(TARGET, signal());
    expect(out).toMatchObject({ ok: true });
    expect(events[0]).toBe("gate:assistant");
    // Then the organization check, then the read interface, then the view's own gate and loader.
    expect(events.indexOf("select")).toBeGreaterThan(events.indexOf("gate:assistant"));
    expect(events.indexOf("readForAssistant")).toBeGreaterThan(events.indexOf("select"));
    expect(events.indexOf("load")).toBeGreaterThan(events.indexOf("readForAssistant"));
    expect(askedGates()[0]).toMatchObject({ plugin: "assistant", target: { kind: "organization", id: ORG_A }, access: "write" });
    // Every gate asked, and the read itself, is about that organization alone.
    expect(askedGates().every((g) => g.target.id === ORG_A)).toBe(true);
    expect(vi.mocked(readForAssistant).mock.calls).toEqual([[expect.anything(), { type: "view", href: `/microgrids/${MG}/operations`, org: ORG_A }]]);
  });

  it("asks the gate again on every read, so a plugin switched off between two reads stops the second", async () => {
    const p = port();
    expect(await p.read(TARGET, signal())).toMatchObject({ ok: true });
    gates.set("assistant", OFF);
    events.length = 0;
    expect(await p.read(TARGET, signal())).toEqual({ ok: false, code: "assistant_disabled" });
    expect(events).toEqual(["gate:assistant"]);
  });

  it("returns exactly what readForAssistant returned, as one plain row, and nothing it did not", async () => {
    const answer = await port().read(TARGET, signal());
    const direct = await readForAssistant(ctx(), { type: "view", href: `/microgrids/${MG}/operations`, org: ORG_A });
    if (!answer.ok || !direct.ok) throw new Error("refused");
    expect(answer.rows).toEqual([JSON.parse(JSON.stringify(direct.value))]);
    expect(answer.evidenceIds).toEqual([]);
    expect(Object.keys(answer.rows[0]).sort()).toEqual(["attached", "cost", "ext", "model", "org", "type", "view", "withheld"]);
    expect(JSON.stringify(answer)).not.toContain(TENANT);
    // Plain data that shares nothing with the host: no action survives.
    expect((answer.rows[0] as { model: { actions: unknown[] } }).model.actions).toEqual([]);
  });

  it("serves the real read interface's withholding, which an entry applies on every read", async () => {
    inv = view(VIEW, "/microgrids/[id]/operations", {
      agent: "read",
      model: { title: "x", actions: [], body: { tiles: [] }, ext: { schema: EXT.schema, data: EXT.data } },
    });
    snapshot = snapshotOf([inv]);
    list(viewEntry(VIEW, { withhold: ["secret"] }));
    const answer = await port().read(TARGET, signal());
    if (!answer.ok) throw new Error("refused");
    expect(JSON.stringify(answer)).not.toContain(CANARY);
    expect((answer.rows[0] as { withheld: unknown[] }).withheld).toEqual([{ what: "field", path: "ext.data.secret", note: WITHHELD_NOTE }]);
  });

  it("hands a projection only the answer, and returns what it makes", async () => {
    const seen: unknown[] = [];
    const out = await port(ORG_A, {
      project: (v) => {
        seen.push(v);
        const records = (v.model.ext?.data as { records: { evidence: string }[] }).records;
        return { rows: records.map((r) => ({ ...r })), evidenceIds: records.map((r) => r.evidence) };
      },
    }).read(TARGET, signal());
    expect(out).toEqual({ ok: true, rows: [{ evidence: "33333333-3333-4333-8333-333333333333", n: 1 }], evidenceIds: ["33333333-3333-4333-8333-333333333333"] });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "assistant-view", view: VIEW });
  });

  it("the default projection is the view itself, as one row", () => {
    const answer = { type: "assistant-view", view: VIEW, org: ORG_A, cost: "db", ext: null, model: {}, attached: [], withheld: [] } as never;
    expect(wholeViewProjection(answer)).toEqual({ rows: [answer], evidenceIds: [] });
  });

  it("is refused before the gate when the signal has fired", async () => {
    const aborted = AbortSignal.abort(new Error("stop"));
    await expect(port().read(TARGET, aborted)).rejects.toThrow("stop");
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("checks the signal again just before the read: a run stopped while the surface is looked up runs no loader", async () => {
    const stop = new AbortController();
    onSnapshot.run = () => stop.abort(new Error("stop"));
    await expect(port().read(TARGET, stop.signal)).rejects.toThrow("stop");
    expect(readForAssistant).not.toHaveBeenCalled();
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("checks the signal after the read: a run stopped while the view loads is handed no answer", async () => {
    const stop = new AbortController();
    const real = vi.mocked(readForAssistant).getMockImplementation();
    vi.mocked(readForAssistant).mockImplementationOnce(async (...args) => {
      const out = await real!(...args);
      stop.abort(new Error("stop"));
      return out;
    });
    await expect(port().read(TARGET, stop.signal)).rejects.toThrow("stop");
    expect(readForAssistant).toHaveBeenCalledTimes(1);
  });
});

describe("hostReadPort, refusals", () => {
  it("is refused while the assistant plugin is off (409), with nothing selected, resolved or loaded", async () => {
    gates.set("assistant", OFF);
    expect(await port().read(TARGET, signal())).toEqual({ ok: false, code: "assistant_disabled" });
    expect(events).toEqual(["gate:assistant"]);
    expect(loadOf(inv)).not.toHaveBeenCalled();
    expect(readForAssistant).not.toHaveBeenCalled();
  });

  it.each([
    ["answers 503", () => gates.set("assistant", GATE_DOWN)],
    ["cannot be read at all", () => checkGate.mockRejectedValue(new Error(`db down ${CANARY}`))],
  ])("is refused when the gate %s, with nothing read", async (_label, setup) => {
    setup();
    const out = await port().read(TARGET, signal());
    expect(out).toEqual({ ok: false, code: "gate_unavailable" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
    expect(newClient).toHaveBeenCalledTimes(1);
    expect(events).not.toContain("select");
    expect(events).not.toContain("readForAssistant");
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("refuses an organization the person's roles do not reach, before any gate or read", async () => {
    expect(await port(ORG_B).read(TARGET, signal())).toEqual({ ok: false, code: "no_access" });
    expect(checkGate).not.toHaveBeenCalled();
    expect(newClient).not.toHaveBeenCalled();
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("refuses an organization the roles reach but the session does not see, after the gate and before the read", async () => {
    roles = [superAdmin()];
    tables.organizations = { data: [{ id: ORG_B, name: "Beta" }] };
    expect(await port(ORG_A).read(TARGET, signal())).toEqual({ ok: false, code: "no_access" });
    expect(events).toEqual(["gate:assistant", "select"]);
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("refuses an organization that cannot be read (the organizations read fails) as read_failed", async () => {
    tables.organizations = { data: null, error: { message: `boom ${CANARY}` } };
    const out = await port().read(TARGET, signal());
    expect(out).toEqual({ ok: false, code: "read_failed" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("refuses a person whose rows are all tenant rows, before any gate or read", async () => {
    roles = [tenantOf(TENANT)];
    expect(await port(ORG_A).read(TARGET, signal())).toEqual({ ok: false, code: "no_access" });
    expect(checkGate).not.toHaveBeenCalled();
    expect(newClient).not.toHaveBeenCalled();
    expect(readForAssistant).not.toHaveBeenCalled();
  });

  it("refuses a person who holds a tenant row and no staff row for the organization asked", async () => {
    roles = [tenantOf(TENANT), managerOf(ORG_B)];
    expect(await port(ORG_A).read(TARGET, signal())).toEqual({ ok: false, code: "no_access" });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("refuses an agent client's context when the port is made, and a context hostContext did not issue", () => {
    expect(() => hostReadPort(contextFor(roles, newClient, AGENT_CALLER), ORG_A)).toThrow(/own session/);
    expect(() => hostReadPort(contextFor(roles, newClient, { kind: "operator", clientId: AGENT_CALLER.kind === "agent" ? AGENT_CALLER.clientId : "" }), ORG_A)).not.toThrow();
    expect(() => hostReadPort({ ...ctx() }, ORG_A)).toThrow(/did not issue/);
    expect(() => hostReadPort(ctx(), "alpha")).toThrow(/organization id/);
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("refuses a view that is not listed, a listed one that is not marked, and a tenant view, without loading any", async () => {
    const unmarked = view("ops.unmarked", "/microgrids/[id]/billing");
    const mine = view("ops.mine", "/microgrids/[id]/setup/edges", { agent: "read", scope: "tenant", params: {} });
    snapshot = snapshotOf([inv, unmarked, mine]);
    list(viewEntry("ops.unmarked"), viewEntry("ops.mine"));
    for (const target of [TARGET, { view: "ops.unmarked", params: { id: MG } }, { view: "ops.mine", params: { id: MG } }, { view: "nowhere", params: { id: MG } }]) {
      expect(await port().read(target, signal()), target.view).toEqual({ ok: false, code: "not_listed" });
    }
    for (const v of [inv, unmarked, mine]) expect(loadOf(v)).not.toHaveBeenCalled();
  });

  it("refuses a listed view whose entry has drifted from its ext, with nothing of the ext in the answer", async () => {
    inv = view(VIEW, "/microgrids/[id]/operations", {
      agent: "read",
      model: { title: "x", actions: [], body: { tiles: [] }, ext: { schema: EXT.schema, data: EXT.data } },
    });
    snapshot = snapshotOf([inv]);
    // The entry withholds a path the ext schema does not have.
    list(viewEntry(VIEW, { withhold: ["gone"] }));
    const out = await port().read(TARGET, signal());
    expect(out).toEqual({ ok: false, code: "read_failed" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it("refuses a model that carries a tenant reference, whole", async () => {
    inv = view(VIEW, "/microgrids/[id]/operations", {
      agent: "read",
      model: { title: "x", actions: [], body: { tiles: [] }, entity: { kind: "tenant", id: TENANT, label: CANARY } },
    });
    snapshot = snapshotOf([inv]);
    const out = await port().read(TARGET, signal());
    expect(out).toEqual({ ok: false, code: "refused_reference" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it("refuses a target whose filled path fits a sibling view's path better, before the sibling's loader runs", async () => {
    // "new" is a plain word, so it fills [id]; matchView prefers the fixed segment of the sibling.
    const sibling = view("ops.sibling", "/microgrids/new/operations", { agent: "read", params: {} });
    snapshot = snapshotOf([inv, sibling]);
    list(viewEntry(VIEW), viewEntry("ops.sibling"));
    const out = await port().read({ view: VIEW, params: { id: "new" } }, signal());
    expect(out).toEqual({ ok: false, code: "not_listed" });
    expect(readForAssistant).not.toHaveBeenCalled();
    for (const v of [inv, sibling]) expect(loadOf(v)).not.toHaveBeenCalled();
    // The sibling itself is still read by its own name.
    expect(await port().read({ view: "ops.sibling", params: {} }, signal())).toMatchObject({ ok: true });
  });

  it("refuses an answer that is another view than the target's, whatever the read interface resolved", async () => {
    const real = await readForAssistant(ctx(), { type: "view", href: `/microgrids/${MG}/operations`, org: ORG_A });
    if (!real.ok) throw new Error("refused");
    vi.mocked(readForAssistant).mockResolvedValueOnce({ ok: true, value: { ...real.value, view: "ops.other" } });
    expect(await port().read(TARGET, signal())).toEqual({ ok: false, code: "not_listed" });
  });

  it("refuses an answer the strict schema does not know, even when the read interface served it", async () => {
    const real = await readForAssistant(ctx(), { type: "view", href: `/microgrids/${MG}/operations`, org: ORG_A });
    if (!real.ok) throw new Error("refused");
    vi.mocked(readForAssistant).mockResolvedValueOnce({ ok: true, value: { ...real.value, surprise: CANARY } as never });
    const out = await port().read(TARGET, signal());
    expect(out).toEqual({ ok: false, code: "read_failed" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it("refuses an answer over the size cap", async () => {
    const tiles = Array.from({ length: 100 }, () => ({ key: "soc", label: "x".repeat(200), value: { t: "text", text: "y".repeat(2_500) } }));
    inv = view(VIEW, "/microgrids/[id]/operations", { agent: "read", model: { title: "x", actions: [], body: { tiles } } });
    snapshot = snapshotOf([inv]);
    expect(await port().read(TARGET, signal())).toEqual({ ok: false, code: "output_too_large" });
  });

  it.each([
    ["is off (409)", { ok: false, status: 409, code: "metering_disabled", message: CANARY }, "plugin_disabled"],
    ["cannot be read (503)", { ok: false, status: 503, code: "metering_gate_unavailable", message: CANARY }, "gate_unavailable"],
  ])("maps a vendor view whose own plugin %s to a closed code, without its message or a load", async (_label, decision, code) => {
    const vendor = view("ops.vendor", "/microgrids/[id]/setup/edges", { agent: "read" });
    (vendor.def as { cost: string }).cost = "vendor";
    snapshot = snapshotOf([vendor]);
    list(viewEntry("ops.vendor"));
    gates.set("metering", decision as GateDecision);
    const out = await port().read({ view: "ops.vendor", params: { id: MG } }, signal());
    expect(out).toEqual({ ok: false, code });
    expect(JSON.stringify(out)).not.toContain(CANARY);
    expect(loadOf(vendor)).not.toHaveBeenCalled();
    // The assistant's own gate was still asked first.
    expect(askedGates()[0].plugin).toBe("assistant");
  });

  describe("a target that does not fit the view's path", () => {
    it.each([
      ["a missing parameter", { view: VIEW, params: {} }],
      ["an extra parameter", { view: VIEW, params: { id: MG, operationId: OP } }],
      ["a parameter the path does not have", { view: VIEW, params: { microgrid: MG } }],
      ["a dot segment", { view: VIEW, params: { id: ".." } }],
      ["a slash", { view: VIEW, params: { id: `${MG}/../x` } }],
      ["a query", { view: VIEW, params: { id: `${MG}?org=${ORG_B}` } }],
      ["an empty value", { view: VIEW, params: { id: "" } }],
      ["no params", { view: VIEW }],
    ])("is refused for %s, before the read interface", async (_label, target) => {
      expect(await port().read(target as never, signal())).toEqual({ ok: false, code: "read_failed" });
      expect(readForAssistant).not.toHaveBeenCalled();
      expect(loadOf(inv)).not.toHaveBeenCalled();
    });

    it("fills every bracketed segment, from the target and nothing else", async () => {
      const deep = view("ops.deep", "/microgrids/[id]/setup/edges/[edgeId]", { agent: "read", params: { id: "microgrid", edgeId: "edge" } });
      snapshot = snapshotOf([deep]);
      list(viewEntry("ops.deep"));
      tables.edges = { data: [{ id: EDGE, microgrid_id: MG, name: "Edge" }] };
      await port().read({ view: "ops.deep", params: { id: MG, edgeId: EDGE } }, signal());
      expect(vi.mocked(readForAssistant).mock.calls[0][1]).toEqual({ type: "view", href: `/microgrids/${MG}/setup/edges/${EDGE}`, org: ORG_A });
    });

    it("never reads another organization than the port's, whatever organization the target's microgrid is in", async () => {
      roles = [managerOf(ORG_A), managerOf(ORG_B)];
      resolved.org = ORG_B;
      expect(await port(ORG_A).read(TARGET, signal())).toEqual({ ok: false, code: "not_listed" });
      expect(loadOf(inv)).not.toHaveBeenCalled();
      expect(askedGates().every((g) => g.target.id === ORG_A)).toBe(true);
      expect(vi.mocked(readForAssistant).mock.calls.every(([, r]) => (r as { org: string }).org === ORG_A)).toBe(true);
    });
  });
});

describe("readRefusalFor", () => {
  it.each([
    [{ status: 403, code: "assistant_not_listed" }, "not_listed"],
    [{ status: 500, code: "assistant_reference_refused" }, "refused_reference"],
    [{ status: 500, code: "assistant_output_too_large" }, "output_too_large"],
    [{ status: 409, code: "assistant_disabled" }, "assistant_disabled"],
    [{ status: 409, code: "metering_disabled" }, "plugin_disabled"],
    [{ status: 409, code: "operations_disabled" }, "plugin_disabled"],
    [{ status: 409, code: "gui_conflict" }, "read_failed"],
    [{ status: 503, code: "assistant_gate_unavailable" }, "gate_unavailable"],
    [{ status: 503, code: "operations_gate_unavailable" }, "gate_unavailable"],
    [{ status: 503, code: "gui_unavailable" }, "read_failed"],
    [{ status: 401, code: "gui_unauthenticated" }, "no_access"],
    [{ status: 403, code: "gui_no_access" }, "no_access"],
    [{ status: 404, code: "gui_not_found" }, "not_listed"],
    [{ status: 400, code: "gui_bad_request" }, "read_failed"],
    [{ status: 500, code: "gui_view_failed" }, "read_failed"],
    [{ status: 500, code: "gui_output_invalid" }, "read_failed"],
    [{ status: 429, code: "gui_rate_limited" }, "read_failed"],
  ] as const)("%j is %s", (failure, code) => {
    expect(readRefusalFor(failure)).toBe(code);
    expect(READ_REFUSALS).toContain(code);
  });
});

describe("the harness runner over the host reader", () => {
  const READ_TOOL: ViewReadTool = { kind: "view-read", id: "read_inv", view: VIEW, params: { id: "microgridId" } };
  const SCOPE = { microgridId: MG, operationId: OP };
  const registry = () => ToolRegistry.define([READ_TOOL], new Set([VIEW]));
  const harnessOver = (model: ModelPort, project?: Parameters<typeof hostReadPort>[2]) =>
    createHarness({ registry: registry(), reads: port(ORG_A, project), model });

  it("runs a scripted double to a proposal, the read built from the registered tool and the run's scope", async () => {
    const seen: readonly ReadRow[][] = [];
    const base = scriptedModel({ calls: ["read_inv"], proposal: PROPOSAL });
    const model: ModelPort = {
      async next(input, s) {
        (seen as ReadRow[][]).push(input.observations.flatMap((o) => ("rows" in o.answer ? [...o.answer.rows] : [])));
        return base.next(input, s);
      },
    };
    const outcome = await harnessOver(model).run({ scope: SCOPE }, options());
    expect(outcome.status).toBe("proposed");
    expect(siteDayResultSchema.safeParse(outcome.status === "proposed" ? outcome.proposal : null).success).toBe(true);
    expect(outcome.trace.map((e) => e.kind)).toEqual(["step_start", "tool_call", "step_start", "proposed_result"]);
    // The second model call saw exactly the row the host reader gave.
    expect(seen[1]).toHaveLength(1);
    expect(seen[1][0]).toMatchObject({ view: VIEW, attached: [], withheld: [] });
    expect(vi.mocked(readForAssistant).mock.calls[0][1]).toEqual({ type: "view", href: `/microgrids/${MG}/operations`, org: ORG_A });
  });

  it("records evidence ids from a projection in the trace", async () => {
    const outcome = await harnessOver(scriptedModel({ calls: ["read_inv"], proposal: PROPOSAL }), {
      project: () => ({ rows: [{ n: 1 }], evidenceIds: [CITATION] }),
    }).run({ scope: SCOPE }, options());
    expect(outcome.trace).toContainEqual({ kind: "tool_call", step: 1, tool: "read_inv", evidence: [CITATION] });
  });

  it("stops with read_refused and the closed code when the assistant plugin is off, and the loader never runs", async () => {
    gates.set("assistant", OFF);
    const outcome = await harnessOver(scriptedModel({ calls: ["read_inv"], proposal: PROPOSAL })).run({ scope: SCOPE }, options());
    expect(outcome).toMatchObject({ status: "stopped", reason: "read_refused" });
    expect(outcome.trace.at(-1)).toEqual({ kind: "read_refused", step: 1, tool: "read_inv", code: "assistant_disabled" });
    expect(JSON.stringify(outcome)).not.toContain(CANARY);
    expect(loadOf(inv)).not.toHaveBeenCalled();
  });

  it("stops a run over a tenant-only person with read_refused no_access", async () => {
    roles = [tenantOf(TENANT)];
    const outcome = await harnessOver(scriptedModel({ calls: ["read_inv"], proposal: PROPOSAL })).run({ scope: SCOPE }, options({ budgets: BUDGETS }));
    expect(outcome.trace.at(-1)).toEqual({ kind: "read_refused", step: 1, tool: "read_inv", code: "no_access" });
  });
});
