/**
 * The agent listing (../agent-places.ts; RFC #259 D1, as recorded on #259):
 * only the organizations where the assistant plugin is on, each with its
 * places by id and name and the views and watchers an agent client may read
 * there, and no email or user id; and, for an agent client signed in as a
 * tenant (RFC #259 § 5), the person's own units where the tenant app and the
 * assistant are both on, with the tenant views it may read. The list, the
 * snapshot, the gate and the client are fakes; agent_role.test.ts reads the same columns with a real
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
import { AGENT_CALLER, ORG_A, ORG_B, contextFor, managerOf, superAdmin, tableClient, tenantHomes, tenantOf } from "./host-fakes";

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
const UNIT_1 = "e7100000-0000-4000-8009-000000000001";
const UNIT_2 = "e7100000-0000-4000-8009-000000000002";
/** Another tenant's unit, in an organization where both plugins are on. */
const UNIT_OTHER = "e7100000-0000-4000-8009-000000000003";
/** Whether `gates` has `plugin` off (409) for `org`. */
const off = (org: string, plugin: string) => {
  const d = gates.get(`${org} ${plugin}`);
  return d?.ok === false && d.status === 409;
};
/**
 * Set to answer fn_tenant_home as if the plugins were on, as when one is
 * turned off after the function read them.
 */
let racing = false;
/**
 * What fn_tenant_home answers an agent token (20261130100000): each unit's
 * organization, and no row where `gates` has the assistant or the tenant
 * app off there.
 */
const HOMES = tenantHomes(
  [
    { id: UNIT_1, name: "Renter", unitLabel: "A1", orgId: ORG_A },
    { id: UNIT_2, name: "Renter", unitLabel: "B2", orgId: ORG_B },
    { id: UNIT_OTHER, name: "Someone else", unitLabel: "C3", orgId: ORG_A },
  ],
  (org) => racing || (!off(org, "assistant") && !off(org, "tenant-app")),
);

function agent(caller = AGENT_CALLER) {
  const newClient = vi.fn(async () => tableClient(tables, HOMES).client as SupabaseClient);
  return contextFor(roles, newClient, caller);
}

function view(plugin: MgmPluginName, id: string, path: string, agent?: "read", scope?: "tenant"): RegisteredView {
  return {
    plugin,
    def: { id, path, kind: "metrics", params: {}, cost: "db", declares: { keys: [] }, examples: [], ...(agent ? { agent } : {}), ...(scope ? { scope } : {}), load: vi.fn() } as unknown as ViewDef,
  };
}
const watcher = (plugin: MgmPluginName, id: string, agent?: "read") => ({ plugin, id, load: vi.fn(), ...(agent ? { agent } : {}) }) as unknown as RegisteredSignal;

beforeEach(() => {
  racing = false;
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
      view("tenant-app", "tenant.home", "/my", "read", "tenant"),
      view("tenant-app", "tenant.unlisted", "/my/usage", "read", "tenant"),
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
    { kind: "view", id: "tenant.home", declares: { keys: [], ext: null }, links: [], agentClient: true },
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
        // A staff member who rents nothing: no unit, and no tenant view in any organization.
        units: [],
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
    expect(await agentPlaces(agent())).toEqual({ ok: true, value: { type: "agent-places", organizations: [], units: [] } });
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
    roles = [tenantOf(UNIT_1)];
    gates.set(`${ORG_A} assistant`, OFF("assistant"));
    expect(await agentPlaces(agent())).toEqual({ ok: true, value: { type: "agent-places", organizations: [], units: [] } });
    // fn_tenant_home answers no row there, so no gate is asked and nothing of an organization read.
    expect(checkGate).not.toHaveBeenCalled();
  });

  describe("a tenant's own units (RFC #259 § 5)", () => {
    beforeEach(() => {
      roles = [tenantOf(UNIT_1), tenantOf(UNIT_2)];
    });

    it("lists each unit where the tenant app and the assistant are on, by id, with the tenant views it may read", async () => {
      const out = await agentPlaces(agent());
      expect(out).toEqual({
        ok: true,
        value: {
          type: "agent-places",
          organizations: [],
          units: [
            { id: UNIT_1, views: [{ id: "tenant.home", path: "/my" }] },
            { id: UNIT_2, views: [{ id: "tenant.home", path: "/my" }] },
          ],
        },
      });
      // Asked about each unit's organization, as fn_tenant_home names it: the assistant first, then the tenant app.
      const asked = checkGate.mock.calls.map(([, r]) => `${r.target.id} ${r.plugin}`);
      expect([...asked].sort()).toEqual([`${ORG_A} assistant`, `${ORG_A} tenant-app`, `${ORG_B} assistant`, `${ORG_B} tenant-app`]);
      for (const org of [ORG_A, ORG_B]) expect(asked.indexOf(`${org} assistant`)).toBeLessThan(asked.indexOf(`${org} tenant-app`));
      // No unit label, no tenant name, no organization.
      const text = JSON.stringify(out);
      for (const absent of ["A1", "B2", "Renter", ORG_A, ORG_B]) expect(text).not.toContain(absent);
    });

    it.each(["assistant", "tenant-app"])("leaves out a unit whose organization has %s off", async (plugin) => {
      gates.set(`${ORG_B} ${plugin}`, OFF(plugin));
      const out = await agentPlaces(agent());
      expect(out).toMatchObject({ ok: true, value: { units: [{ id: UNIT_1 }] } });
      if (out.ok) expect(out.value.units).toHaveLength(1);
      expect(JSON.stringify(out)).not.toContain(UNIT_2);
      // fn_tenant_home left it out, before any gate was asked about it.
      expect(checkGate.mock.calls.some(([, r]) => r.target.id === ORG_B)).toBe(false);
    });

    it.each(["assistant", "tenant-app"])("leaves it out as well when %s is turned off during the read", async (plugin) => {
      racing = true;
      gates.set(`${ORG_B} ${plugin}`, OFF(plugin));
      const out = await agentPlaces(agent());
      expect(out).toMatchObject({ ok: true, value: { units: [{ id: UNIT_1 }] } });
      expect(JSON.stringify(out)).not.toContain(UNIT_2);
    });

    it("never lists another tenant's unit", async () => {
      const out = await agentPlaces(agent());
      expect(JSON.stringify(out)).not.toContain(UNIT_OTHER);
    });

    it("refuses when a unit's plugin state cannot be read, rather than guess", async () => {
      gates.set(`${ORG_B} tenant-app`, { ok: false, status: 503, code: "tenant_app_gate_unavailable", message: "?" });
      expect(await agentPlaces(agent())).toMatchObject({ ok: false, status: 503, code: "gui_unavailable" });
    });

    it("lists a staff member who also rents both their organizations and their units", async () => {
      roles = [managerOf(ORG_C), tenantOf(UNIT_1)];
      const out = await agentPlaces(agent());
      expect(out).toMatchObject({
        ok: true,
        value: { organizations: [{ id: ORG_C, views: [{ id: "metering.day" }] }], units: [{ id: UNIT_1, views: [{ id: "tenant.home" }] }] },
      });
    });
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
