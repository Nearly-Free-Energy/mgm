/**
 * A view and signals for an agent client (../agent-read.ts; RFC #259 D1,
 * ADR-007 decisions 5 to 7): the organization named, then the assistant
 * plugin's gate, then the assistant read interface, with only entries that
 * set `agentClient` served, and the answer parsed. The list, the snapshot,
 * the gate and the clients are fakes, as in assistant-read.test.ts, which
 * covers the read interface's own rules for any caller.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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
vi.mock("../snapshot", () => ({ surfaceSnapshot: async () => snapshot }));
/** The code-owned list, as each case sets it. */
const reads: AssistantRead[] = vi.hoisted(() => []);
vi.mock("@/lib/gui/assistant-reads", () => ({ ASSISTANT_READS: reads }));

import { agentSignals, agentView } from "../agent-read";
import { WITHHELD_NOTE, readForAssistant } from "../assistant-read";
import { WITHHELD_EMBED } from "../view";
import { AGENT_CALLER, ORG_A, ORG_B, contextFor, managerOf, tableClient, tenantHomes, tenantOf } from "./host-fakes";

const TENANT = "e7100000-0000-4000-8009-000000000001";
const CANARY = "CANARY-77f1";
const AT = "2026-11-09T07:00:00Z";
const OFF: GateDecision = { ok: false, status: 409, code: "assistant_disabled", message: "The assistant is disabled for this organization." };

/** A metering view with no path segments, read in the organization `?org=` names. */
function view(id: string, path: string, o: { agent?: "read"; model?: Record<string, unknown>; attach?: unknown } = {}): RegisteredView {
  const model = o.model ?? { title: id, actions: [], body: { tiles: [] } };
  return {
    plugin: "metering" as MgmPluginName,
    def: {
      id,
      path,
      kind: "metrics",
      params: {},
      cost: "db",
      declares: { keys: ["soc"] },
      examples: [{ title: `${id} example` }],
      ...(o.agent ? { agent: o.agent } : {}),
      ...(o.attach ? { attach: o.attach } : {}),
      load: vi.fn(async () => ({ ok: true, model })),
    } as unknown as ViewDef,
  };
}
const loadOf = (v: RegisteredView) => v.def.load as unknown as ReturnType<typeof vi.fn>;
const viewEntry = (id: string, o: { agentClient?: boolean; links?: string[]; withhold?: string[] } = {}): AssistantRead => ({
  kind: "view",
  id,
  declares: { keys: [], ext: null },
  links: o.links ?? [],
  ...(o.withhold ? { withhold: { ext: o.withhold } } : {}),
  ...(o.agentClient === false ? {} : { agentClient: true as const }),
});
const list = (...entries: AssistantRead[]) => reads.splice(0, reads.length, ...entries);

function snapshotOf(views: RegisteredView[], signals: RegisteredSignal[] = []): SurfaceSnapshot {
  return { views, actions: new Map(), nav: [], signals, status: [], search: [], entities: new Map(), guis: [] } as unknown as SurfaceSnapshot;
}

let gates: Map<string, GateDecision>;
let roles = [managerOf(ORG_A)];
function agent(caller = AGENT_CALLER) {
  const newClient = vi.fn(async () => tableClient({ organizations: { data: [{ id: ORG_A, name: "Alpha" }, { id: ORG_B, name: "Beta" }] } }).client as SupabaseClient);
  return contextFor(roles, newClient, caller);
}
const asked = () => checkGate.mock.calls.map(([, r]) => (r as { plugin: string }).plugin);

let day: RegisteredView;
let savings: RegisteredView;
beforeEach(() => {
  roles = [managerOf(ORG_A)];
  gates = new Map();
  checkGate.mockReset().mockImplementation(async (_s: unknown, r: { plugin: string; target: { id: string } }) => gates.get(r.plugin) ?? { ok: true, organizationId: r.target.id });
  day = view("metering.day", "/organizations", {
    agent: "read",
    model: {
      title: "The day",
      actions: [],
      body: { tiles: [] },
      links: [
        { id: "metering.kept", label: "Kept", href: "/organizations" },
        { id: "metering.dropped", label: "Dropped", href: "/organizations" },
      ],
    },
  });
  // Attached to the day as a section, and not on the list.
  savings = view("metering.savings", "/billing", { attach: { to: { view: "metering.day" }, order: 1, hint: "section" } });
  snapshot = snapshotOf([day, savings]);
  list(viewEntry("metering.day", { links: ["metering.kept"] }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const read = (org: string | null = ORG_A, href = `/organizations?org=${org ?? ORG_A}`) => agentView(agent(), href, org);

describe("agentView", () => {
  it("is refused while the assistant plugin is off for the organization, before the view's gate or loader", async () => {
    gates.set("assistant", OFF);
    expect(await read()).toEqual(OFF);
    expect(loadOf(day)).not.toHaveBeenCalled();
    expect(asked()).toEqual(["assistant"]);
  });

  it("reads a listed view, with an unlisted attached view withheld with its note and only the entry's links", async () => {
    const out = await read();
    expect(out).toMatchObject({
      ok: true,
      value: {
        type: "assistant-view",
        view: "metering.day",
        org: ORG_A,
        attached: [],
        withheld: [{ what: "view", view: "metering.savings", hint: "section", note: WITHHELD_NOTE }],
        model: { title: "The day", actions: [], links: [{ id: "metering.kept" }] },
      },
    });
    expect(loadOf(savings)).not.toHaveBeenCalled();
    expect(JSON.stringify(out)).not.toContain("metering.dropped");
    // The assistant's gate first, as a write, before the view's own.
    expect(checkGate.mock.calls[0][1]).toMatchObject({ plugin: "assistant", target: { kind: "organization", id: ORG_A }, access: "write" });
  });

  it.each([
    ["listed without agentClient", () => list(viewEntry("metering.day", { agentClient: false }))],
    ["not listed", () => list()],
  ])("answers a marked view %s as a path that names no view, without loading it", async (_label, setup) => {
    setup();
    const nowhere = await agentView(agent(), `/nowhere?org=${ORG_A}`, ORG_A);
    expect(nowhere).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(await read()).toEqual(nowhere);
    expect(loadOf(day)).not.toHaveBeenCalled();
  });

  it("answers an unmarked view as a path that names no view, without loading it", async () => {
    list(viewEntry("metering.savings"));
    const nowhere = await agentView(agent(), `/nowhere?org=${ORG_A}`, ORG_A);
    expect(await agentView(agent(), `/billing?org=${ORG_A}`, ORG_A)).toEqual(nowhere);
    expect(nowhere).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(loadOf(savings)).not.toHaveBeenCalled();
  });

  it.each(["tenant", "billingPeriod", "paymentAttempt"])("refuses a model carrying a %s reference whole", async (kind) => {
    day = view("metering.day", "/organizations", {
      agent: "read",
      model: { title: "The day", actions: [], body: { tiles: [] }, entity: { kind, id: TENANT, label: CANARY } },
    });
    snapshot = snapshotOf([day]);
    const out = await read();
    expect(out).toMatchObject({ ok: false, status: 500, code: "assistant_reference_refused" });
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it("withholds a feed's embed of an unlisted view with its note, without loading it", async () => {
    const other = view("metering.other", "/communities");
    const feed: RegisteredView = {
      plugin: "metering" as MgmPluginName,
      def: {
        id: "metering.day",
        path: "/organizations",
        kind: "feed",
        params: {},
        cost: "db",
        declares: { keys: [] },
        examples: [{ title: "feed example" }],
        agent: "read",
        load: vi.fn(async () => ({
          ok: true,
          model: {
            title: "Feed",
            actions: [],
            body: { entries: [{ id: "e1", at: AT, author: { kind: "system", name: "MGM" }, text: [{ p: ["x"] }], embed: { type: "view", href: "/communities" } }] },
          },
        })),
      } as unknown as ViewDef,
    };
    snapshot = snapshotOf([feed, other]);
    list(viewEntry("metering.day"));
    const out = await read();
    if (!out.ok || out.value.model.kind !== "feed") throw new Error("refused");
    expect(out.value.model.body.entries[0].embed).toEqual(WITHHELD_EMBED);
    expect(out.value.withheld).toEqual([{ what: "embed", entry: "e1", note: WITHHELD_NOTE }]);
    expect(loadOf(other)).not.toHaveBeenCalled();
  });

  it("empties the ext paths the entry withholds and names them in withheld", async () => {
    const Ext = z.strictObject({ shown: z.string(), secret: z.string().nullable() });
    day = view("metering.day", "/organizations", {
      agent: "read",
      model: { title: "The day", actions: [], body: { tiles: [] }, ext: { schema: "metering.day@1", data: { shown: "yes", secret: CANARY } } },
    });
    (day.def as unknown as { ext: unknown }).ext = { schema: "metering.day@1", zod: Ext };
    snapshot = snapshotOf([day]);
    list(viewEntry("metering.day", { withhold: ["secret"] }));
    const out = await read();
    if (!out.ok) throw new Error("refused");
    expect(out.value.model.ext?.data).toEqual({ shown: "yes", secret: null });
    expect(out.value.withheld).toEqual([{ what: "field", path: "ext.data.secret", note: WITHHELD_NOTE }]);
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it.each([
    ["no org", null, { ok: false, status: 400, code: "gui_bad_request" }],
    ["an org that is not an id", "alpha", { ok: false, status: 400, code: "gui_bad_request" }],
    ["an org the person cannot see", ORG_B, { ok: false, status: 404, code: "gui_not_found" }],
  ])("refuses %s before any gate is asked", async (_label, org, expected) => {
    expect(await read(org, `/organizations?org=${ORG_A}`)).toMatchObject(expected);
    expect(checkGate).not.toHaveBeenCalled();
    expect(loadOf(day)).not.toHaveBeenCalled();
  });

  it("reads the view in the organization named, whatever its href's own org", async () => {
    roles = [managerOf(ORG_A), managerOf(ORG_B)];
    expect(await agentView(agent(), `/organizations?org=${ORG_B}`, ORG_A)).toMatchObject({ ok: true, value: { org: ORG_A } });
    expect(loadOf(day)).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_A }));
    expect(asked().filter((p) => p === "assistant")).not.toHaveLength(0);
    expect(checkGate.mock.calls.every(([, r]) => (r as { target: { id: string } }).target.id === ORG_A)).toBe(true);
  });

  it("answers a person whose rows are all tenant rows as a page that does not exist", async () => {
    roles = [tenantOf(TENANT)];
    expect(await read()).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("serves only an agent client", async () => {
    await expect(agentView(agent({ kind: "browser" } as never), `/organizations?org=${ORG_A}`, ORG_A)).rejects.toThrow(/agent client/);
  });
});

// RFC #259 § 5, ADR-007 decision 10: a tenant view, read only by an agent
// client signed in as that tenant, about one of their own units, while the
// assistant and the tenant app are both on for the unit's organization. No
// real tenant view is marked yet, so the view here is a test one, listed
// with agentClient.
describe("agentView, a tenant view", () => {
  const UNIT = TENANT;
  const OTHER_UNIT = "e7100000-0000-4000-8009-000000000002";
  /** Another tenant's unit, which this person holds no row for. */
  const STRANGER = "e7100000-0000-4000-8009-000000000003";
  /** Whether `gates` has `plugin` off (409). */
  const off = (plugin: string) => {
    const d = gates.get(plugin);
    return d?.ok === false && d.status === 409;
  };
  /**
   * fn_tenant_home as it answers an agent token (20261130100000): no row
   * while the assistant or the tenant app is off, which `gates` sets here for
   * every organization. `racing` makes it answer as if the plugins were on,
   * as when one is turned off after the function read them.
   */
  let racing = false;
  const homes = tenantHomes(
    [
      { id: UNIT, name: "Renter", unitLabel: "A1", orgId: ORG_A },
      { id: OTHER_UNIT, name: "Renter", unitLabel: "B2", orgId: ORG_B },
      { id: STRANGER, name: "Someone else", unitLabel: "C3", orgId: ORG_A },
    ],
    () => racing || (!off("assistant") && !off("tenant-app")),
  );
  const TENANT_OFF: GateDecision = { ok: false, status: 409, code: "tenant_app_disabled", message: "The tenant app is disabled for this organization." };
  let home: RegisteredView;
  let model: Record<string, unknown>;

  function tenantAgent(caller = AGENT_CALLER) {
    const newClient = vi.fn(async () => tableClient({}, homes).client as SupabaseClient);
    return contextFor(roles, newClient, caller);
  }
  const loadHome = () => home.def.load as unknown as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    racing = false;
    roles = [tenantOf(UNIT)];
    model = { title: "A1", entity: { kind: "tenant", id: UNIT, label: "A1" }, actions: [], body: { tiles: [] } };
    home = {
      plugin: "tenant-app" as MgmPluginName,
      def: {
        id: "tenant.home",
        path: "/my",
        kind: "metrics",
        scope: "tenant",
        params: {},
        cost: "db",
        declares: { keys: ["x"] },
        examples: [{ title: "Home" }],
        agent: "read",
        load: vi.fn(async () => ({ ok: true, model })),
      } as unknown as ViewDef,
    };
    snapshot = snapshotOf([day, home]);
    list(viewEntry("metering.day"), viewEntry("tenant.home"));
  });

  it("reads the tenant's own unit, naming the tenant as its entity, with org null", async () => {
    const out = await agentView(tenantAgent(), "/my", null);
    expect(out).toMatchObject({
      ok: true,
      value: { type: "assistant-view", view: "tenant.home", org: null, unit: UNIT, attached: [], withheld: [], model: { entity: { kind: "tenant", id: UNIT } } },
    });
    expect(loadHome()).toHaveBeenCalledWith(expect.objectContaining({ tenantId: UNIT, organizationId: null }));
    // Every gate asked was about the unit's organization, as fn_tenant_home names it, the assistant's first.
    expect(asked()[0]).toBe("assistant");
    expect(asked()).toContain("tenant-app");
    expect(checkGate.mock.calls.every(([, r]) => (r as { target: { id: string } }).target.id === ORG_A)).toBe(true);
  });

  it("reads the unit its href names, among several", async () => {
    roles = [tenantOf(UNIT), tenantOf(OTHER_UNIT)];
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 400, code: "gui_unit_required" });
    model = { ...model, entity: { kind: "tenant", id: OTHER_UNIT, label: "B2" } };
    const out = await agentView(tenantAgent(), `/my?unit=${OTHER_UNIT}`, null);
    expect(out).toMatchObject({ ok: true, value: { unit: OTHER_UNIT } });
    expect(checkGate.mock.calls.every(([, r]) => (r as { target: { id: string } }).target.id === ORG_B)).toBe(true);
  });

  // fn_tenant_home answers an agent token no row there, so the unit is a page
  // that does not exist before any gate is asked, as the agent listing leaves
  // it out (bearer-session.db.test.ts sends a real agent token through it).
  it.each([
    ["the assistant", "assistant", OFF],
    ["the tenant app", "tenant-app", TENANT_OFF],
  ])("answers a unit as a page that does not exist while %s is off for its organization", async (_name, plugin, decision) => {
    gates.set(plugin, decision);
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(await agentView(tenantAgent(), `/my?unit=${UNIT}`, null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(loadHome()).not.toHaveBeenCalled();
    expect(checkGate).not.toHaveBeenCalled();
  });

  // Turned off after fn_tenant_home read the plugins on: the gates read it
  // off, and the answer is the one the function would now give.
  it.each([
    ["the assistant", "assistant", OFF],
    ["the tenant app", "tenant-app", TENANT_OFF],
  ])("answers the same while %s is turned off during the read, without loading", async (_name, plugin, decision) => {
    racing = true;
    gates.set(plugin, decision);
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(asked()).toContain(plugin);
    expect(loadHome()).not.toHaveBeenCalled();
  });

  it.each(["assistant", "tenant-app"])("passes on the %s gate's 503, without loading", async (plugin) => {
    const unavailable: GateDecision = { ok: false, status: 503, code: `${plugin.replace("-", "_")}_gate_unavailable`, message: "?" };
    gates.set(plugin, unavailable);
    expect(await agentView(tenantAgent(), "/my", null)).toEqual(unavailable);
    expect(loadHome()).not.toHaveBeenCalled();
  });

  it("answers another tenant's unit as a page that does not exist, asking no gate", async () => {
    expect(await agentView(tenantAgent(), `/my?unit=${STRANGER}`, null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(loadHome()).not.toHaveBeenCalled();
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("gives a staff member's assistant no tenant view", async () => {
    roles = [managerOf(ORG_A)];
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(await agentView(tenantAgent(), `/my?unit=${UNIT}`, null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(loadHome()).not.toHaveBeenCalled();
    // Nor through an organization's read, which serves organization views only.
    expect(await readForAssistant(tenantAgent(), { type: "view", href: "/my", org: ORG_A })).toMatchObject({ ok: false, status: 404 });
    expect(loadHome()).not.toHaveBeenCalled();
  });

  it("takes no org: a tenant view names its unit, never an organization", async () => {
    expect(await agentView(tenantAgent(), "/my", ORG_A)).toMatchObject({ ok: false, status: 400, code: "gui_bad_request" });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("answers a tenant view not listed for an agent client as a path that names no view", async () => {
    list(viewEntry("tenant.home", { agentClient: false }));
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    expect(loadHome()).not.toHaveBeenCalled();
  });

  it("is never read in the person's own session, only by an agent client", async () => {
    const browser = tenantAgent({ kind: "browser" } as never);
    expect(await readForAssistant(browser, { type: "view", href: "/my", unit: UNIT })).toMatchObject({ ok: false, status: 403, code: "assistant_not_listed" });
    expect(loadHome()).not.toHaveBeenCalled();
  });

  it.each([
    ["another tenant as its entity", () => (model.entity = { kind: "tenant", id: STRANGER, label: "C3" })],
    ["its own tenant anywhere but its entity", () => (model.body = { tiles: [{ key: "x", label: "x", value: { t: "ref", text: "A1", ref: { kind: "tenant", id: UNIT, label: "A1" } } }] })],
    ["a link to a tenant view", () => (model.links = [{ id: "tenant.month", label: "Month", href: "/my" }])],
  ])("refuses a model naming %s", async (_name, change) => {
    change();
    expect(await agentView(tenantAgent(), "/my", null)).toMatchObject({ ok: false, status: 500, code: "assistant_reference_refused" });
  });

  it("refuses the unit's id through a read with another unit", async () => {
    // The read interface's caller asked the gates of `unit`; an href naming another unit is not that read.
    roles = [tenantOf(UNIT), tenantOf(OTHER_UNIT)];
    expect(await readForAssistant(tenantAgent(), { type: "view", href: `/my?unit=${OTHER_UNIT}`, unit: UNIT })).toMatchObject({ ok: false, status: 404 });
    expect(loadHome()).not.toHaveBeenCalled();
  });
});

describe("agentSignals", () => {
  const base = { severity: "warn", title: "Kiwumu", href: "/microgrids/e7100000-0000-4000-8002-0000000000a1/setup/openems-backend", at: AT };
  const watcher = (id: string, o: { agent?: "read" } = { agent: "read" }) => {
    const load = vi.fn(async () => [{ ...base, id: "a", kind: "alarm" }]);
    return { registered: { plugin: "metering", id, load, ...o } as unknown as RegisteredSignal, load };
  };

  it("is refused while the assistant plugin is off, running no watcher", async () => {
    const w = watcher("metering.connection");
    snapshot = snapshotOf([], [w.registered]);
    list({ kind: "watcher", id: "metering.connection", agentClient: true });
    gates.set("assistant", OFF);
    expect(await agentSignals(agent(), ORG_A)).toEqual(OFF);
    expect(w.load).not.toHaveBeenCalled();
  });

  it("runs only the watchers listed for an agent client, and counts over them alone", async () => {
    const served = watcher("metering.served");
    const operatorOnly = watcher("metering.operator-only");
    const unlisted = watcher("metering.unlisted");
    const unmarked = watcher("metering.unmarked", {});
    snapshot = snapshotOf([], [served.registered, operatorOnly.registered, unlisted.registered, unmarked.registered]);
    list(
      { kind: "watcher", id: "metering.served", agentClient: true },
      { kind: "watcher", id: "metering.operator-only" },
      { kind: "watcher", id: "metering.unmarked", agentClient: true },
    );
    const out = await agentSignals(agent(), ORG_A);
    expect(out).toMatchObject({
      ok: true,
      value: { type: "assistant-signals", org: ORG_A, count: 1, checked: ["metering.served"], unchecked: [], off: [] },
    });
    expect(served.load).toHaveBeenCalledOnce();
    for (const w of [operatorOnly, unlisted, unmarked]) expect(w.load).not.toHaveBeenCalled();
  });

  it("leaves out, as unchecked, a watcher whose signal names a tenant", async () => {
    const leaky = {
      plugin: "metering",
      id: "metering.leaky",
      agent: "read",
      load: vi.fn(async () => [{ ...base, id: "t", kind: "alarm", entity: { kind: "tenant", id: TENANT, label: CANARY } }]),
    } as unknown as RegisteredSignal;
    snapshot = snapshotOf([], [leaky]);
    list({ kind: "watcher", id: "metering.leaky", agentClient: true });
    const out = await agentSignals(agent(), ORG_A);
    expect(out).toMatchObject({ ok: true, value: { count: 0, top: [], checked: [], unchecked: ["metering.leaky"] } });
    expect(JSON.stringify(out)).not.toContain(CANARY);
  });

  it("refuses a missing org, and answers a tenant-only person with no organization", async () => {
    expect(await agentSignals(agent(), null)).toMatchObject({ ok: false, status: 400, code: "gui_bad_request" });
    roles = [tenantOf(TENANT)];
    expect(await agentSignals(agent(), ORG_A)).toMatchObject({ ok: false, status: 403, code: "gui_no_access" });
    expect(checkGate).not.toHaveBeenCalled();
  });
});
