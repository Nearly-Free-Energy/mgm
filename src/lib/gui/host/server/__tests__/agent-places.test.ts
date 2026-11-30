/**
 * The agent listing (../agent-places.ts; RFC #259 D1, as recorded on #259):
 * only the organizations where the assistant plugin is on, each with its
 * places by id and name and the views and watchers an agent client may read
 * there, and no email or user id. The list, the snapshot, the gate and the
 * client are fakes; agent_role.test.ts reads the same columns with a real
 * agent token, and bearer-session.db.test.ts calls the route end to end.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MgmPluginName } from "@/lib/plugins/bundled";
import type { GateDecision } from "@/lib/runtime/gate";
import type { AssistantRead } from "../../../assistant-reads";
import type { ViewDef } from "../../../surface";
import type { RegisteredSignal, RegisteredView, SurfaceSnapshot } from "../surface-registry";

const checkGate = vi.fn();
vi.mock("@/lib/runtime/gate", async (importOriginal) => ({
  codePrefix: (await importOriginal<typeof import("@/lib/runtime/gate")>()).codePrefix,
  checkGate: (...args: unknown[]) => checkGate(...args),
  resolveTargetOrganization: vi.fn(),
}));
let snapshot: SurfaceSnapshot;
const takeSnapshot = vi.fn(async () => snapshot);
vi.mock("../snapshot", () => ({ surfaceSnapshot: () => takeSnapshot() }));
const reads: AssistantRead[] = vi.hoisted(() => []);
vi.mock("@/lib/gui/assistant-reads", () => ({ ASSISTANT_READS: reads }));

import { MAX_AGENT_PLACES, agentPlaces } from "../agent-places";
import { AGENT_CALLER, ORG_A, ORG_B, contextFor, managerOf, superAdmin, tableClient, tenantOf } from "./host-fakes";

const ORG_C = "e7100000-0000-4000-8000-000000000003";
const OFF = (plugin: string): GateDecision => ({ ok: false, status: 409, code: `${plugin}_disabled`, message: "Off." });
const ids = {
  communityA: "e7100000-0000-4000-8001-0000000000a1",
  communityB: "e7100000-0000-4000-8001-0000000000b1",
  microgridA: "e7100000-0000-4000-8002-0000000000a1",
  microgridB: "e7100000-0000-4000-8002-0000000000b1",
  edgeA: "e7100000-0000-4000-8004-0000000000a1",
  edgeB: "e7100000-0000-4000-8004-0000000000b1",
};

/** Each organization's plugin decisions; anything not named is on. */
let gates: Map<string, GateDecision>;
let tables: Parameters<typeof tableClient>[0];
let roles = [superAdmin()];

function agent(caller = AGENT_CALLER) {
  const newClient = vi.fn(async () => tableClient(tables).client as SupabaseClient);
  return contextFor(roles, newClient, caller);
}

function view(plugin: MgmPluginName, id: string, path: string, agent?: "read"): RegisteredView {
  return { plugin, def: { id, path, kind: "metrics", params: {}, cost: "db", declares: { keys: [] }, examples: [], ...(agent ? { agent } : {}), load: vi.fn() } as unknown as ViewDef };
}
const watcher = (plugin: MgmPluginName, id: string, agent?: "read") => ({ plugin, id, load: vi.fn(), ...(agent ? { agent } : {}) }) as unknown as RegisteredSignal;

beforeEach(() => {
  roles = [superAdmin()];
  gates = new Map();
  checkGate.mockReset().mockImplementation(async (_s: unknown, r: { plugin: string; target: { id: string } }) => gates.get(`${r.target.id} ${r.plugin}`) ?? { ok: true, organizationId: r.target.id });
  takeSnapshot.mockClear();
  tables = {
    organizations: { data: [{ id: ORG_A, name: "Alpha" }, { id: ORG_B, name: "Beta" }, { id: ORG_C, name: "Gamma" }] },
    communities: {
      data: [
        { id: ids.communityA, name: "Kiwumu", org_id: ORG_A },
        { id: ids.communityB, name: "Beta community", org_id: ORG_B },
      ],
    },
    microgrids: {
      data: [
        { id: ids.microgridA, name: "Kiwumu grid", community_id: ids.communityA, communities: { org_id: ORG_A } },
        { id: ids.microgridB, name: "Beta grid", community_id: ids.communityB, communities: { org_id: ORG_B } },
      ],
    },
    edges: {
      data: [
        { id: ids.edgeA, name: "Kiwumu edge", microgrid_id: ids.microgridA },
        { id: ids.edgeB, name: "Beta edge", microgrid_id: ids.microgridB },
      ],
    },
  };
  snapshot = {
    views: [
      view("metering", "metering.day", "/microgrids/[id]/operations", "read"),
      view("metering", "metering.operator-only", "/organizations", "read"),
      view("metering", "metering.unmarked", "/billing"),
    ],
    actions: new Map(),
    nav: [],
    signals: [watcher("metering", "metering.connection", "read"), watcher("metering", "metering.unlisted", "read")],
    status: [],
    search: [],
    entities: new Map(),
    guis: [],
  } as unknown as SurfaceSnapshot;
  reads.splice(
    0,
    reads.length,
    { kind: "view", id: "metering.day", declares: { keys: [], ext: null }, links: [], agentClient: true },
    { kind: "view", id: "metering.operator-only", declares: { keys: [], ext: null }, links: [] },
    { kind: "watcher", id: "metering.connection", agentClient: true },
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("agentPlaces", () => {
  it("lists only the organizations where the assistant is on, each with its places, views and watchers", async () => {
    gates.set(`${ORG_B} assistant`, OFF("assistant"));
    const out = await agentPlaces(agent());
    expect(out).toEqual({
      ok: true,
      value: {
        type: "agent-places",
        organizations: [
          {
            id: ORG_A,
            name: "Alpha",
            communities: [
              {
                id: ids.communityA,
                name: "Kiwumu",
                microgrids: [{ id: ids.microgridA, name: "Kiwumu grid", edges: [{ id: ids.edgeA, name: "Kiwumu edge" }] }],
              },
            ],
            views: [{ id: "metering.day", path: "/microgrids/[id]/operations" }],
            watchers: ["metering.connection"],
            truncated: false,
          },
          { id: ORG_C, name: "Gamma", communities: [], views: [{ id: "metering.day", path: "/microgrids/[id]/operations" }], watchers: ["metering.connection"], truncated: false },
        ],
      },
    });
    // Beta, where the assistant is off, is not named anywhere in the answer.
    expect(JSON.stringify(out)).not.toMatch(/Beta/);
  });

  it("carries no email and no user id", async () => {
    const ctx = agent();
    const text = JSON.stringify(await agentPlaces(ctx));
    expect(text).not.toContain(ctx.access.user.id);
    expect(text).not.toContain("@");
  });

  it("leaves out a view or watcher whose plugin is off for the organization", async () => {
    gates.set(`${ORG_A} metering`, OFF("metering"));
    const out = await agentPlaces(agent());
    if (!out.ok) throw new Error("refused");
    const alpha = out.value.organizations.find((o) => o.id === ORG_A)!;
    expect(alpha).toMatchObject({ views: [], watchers: [] });
    expect(out.value.organizations.find((o) => o.id === ORG_C)).toMatchObject({ watchers: ["metering.connection"] });
  });

  it("lists nothing, and reads no place, when the assistant is off everywhere", async () => {
    for (const org of [ORG_A, ORG_B, ORG_C]) gates.set(`${org} assistant`, OFF("assistant"));
    expect(await agentPlaces(agent())).toEqual({ ok: true, value: { type: "agent-places", organizations: [] } });
    expect(takeSnapshot).not.toHaveBeenCalled();
  });

  it("lists only the organizations a manager reaches", async () => {
    roles = [managerOf(ORG_A)];
    const out = await agentPlaces(agent());
    expect(out).toMatchObject({ ok: true, value: { organizations: [{ id: ORG_A }] } });
    if (out.ok) expect(out.value.organizations).toHaveLength(1);
  });

  it("refuses anyone but an agent client, reading nothing", async () => {
    const out = await agentPlaces(agent({ kind: "operator", clientId: "e7100000-0000-4000-8fff-0000000000c2" }));
    expect(out).toMatchObject({ ok: false, status: 403, code: "gui_agent_only" });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("gives a person whose rows are all tenant rows no organization", async () => {
    roles = [tenantOf("e7100000-0000-4000-8009-000000000001")];
    expect(await agentPlaces(agent())).toEqual({ ok: true, value: { type: "agent-places", organizations: [] } });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("refuses when the assistant's state cannot be read for an organization, rather than guess", async () => {
    gates.set(`${ORG_B} assistant`, { ok: false, status: 503, code: "assistant_gate_unavailable", message: "?" });
    expect(await agentPlaces(agent())).toMatchObject({ ok: false, status: 503, code: "gui_unavailable" });
  });

  it("says truncated when a kind reaches the cap", async () => {
    tables.edges = {
      data: Array.from({ length: MAX_AGENT_PLACES + 1 }, (_, i) => ({ id: `e${i}`, name: `Edge ${i}`, microgrid_id: ids.microgridA })),
    };
    const out = await agentPlaces(agent());
    if (!out.ok) throw new Error("refused");
    expect(out.value.organizations.every((o) => o.truncated)).toBe(true);
    expect(out.value.organizations[0].communities[0].microgrids[0].edges).toHaveLength(MAX_AGENT_PLACES);
  });

  // The database API returns at most its own row cap (max_rows), which can be
  // lower than the limit asked for: the exact count tells the cut apart.
  it("says truncated when the count is larger than the rows the database API returned", async () => {
    tables.communities = { ...tables.communities, count: 1500 };
    const out = await agentPlaces(agent());
    if (!out.ok) throw new Error("refused");
    expect(out.value.organizations.every((o) => o.truncated)).toBe(true);
  });

  it("is not truncated when every kind's count matches its rows, and asks for each count", async () => {
    tables.communities = { ...tables.communities, count: 2 };
    tables.microgrids = { ...tables.microgrids, count: 2 };
    tables.edges = { ...tables.edges, count: 2 };
    const fake = tableClient(tables);
    const ctx = contextFor(roles, vi.fn(async () => fake.client), AGENT_CALLER);
    const out = await agentPlaces(ctx);
    if (!out.ok) throw new Error("refused");
    expect(out.value.organizations.every((o) => !o.truncated)).toBe(true);
    for (const table of ["communities", "microgrids", "edges"]) {
      const ops = fake.calls.find((c) => c.table === table)!.ops;
      expect(ops.find(([op]) => op === "select")![1][1], table).toEqual({ count: "exact" });
      expect(ops.find(([op]) => op === "limit")![1][0], table).toBe(MAX_AGENT_PLACES);
    }
  });
});
