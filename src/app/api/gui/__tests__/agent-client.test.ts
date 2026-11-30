/**
 * The GUI host's routes and an agent client (RFC #259 § 2 and D1): every
 * route but the four of AGENT_ROUTES refuses it, after the session check and
 * before it reads its query, body or the GUI surface; the catalog, the view
 * route, the signals route and the agent listing take it in and give it less
 * (src/lib/gui/host/server/__tests__/agent.test.ts, agent-read.test.ts and
 * agent-places.test.ts). This is the host's own fence: middleware refuses
 * the same requests first (middleware.test.ts).
 *
 * The client is stood in, recorded as the caller each case names, as
 * createClient records a client built on a bearer token, and so are the GUI
 * surface and the code-owned list. End to end, with a real agent token
 * running as `mgm_agent`, src/lib/runtime/__tests__/bearer-session.db.test.ts
 * calls the view route, the catalog and the agent listing.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordCaller, type Caller } from "@/lib/runtime/caller";

const ORG = "e7100000-0000-4000-8003-000000000001";
let caller: Caller;
let getUserCalls: number;
/** What each table answers: the person's role rows and the organization they manage. */
const ROWS: Record<string, unknown[]> = {
  user_roles: [{ role: "org_manager", scope_type: "org", scope_id: ORG }],
  organizations: [{ id: ORG, name: "Org" }],
};
const client = () => {
  const chainFor = (table: string) => {
    const chain: Record<string, unknown> = {
      then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: ROWS[table] ?? [], error: null }).then(resolve),
    };
    for (const op of ["select", "eq", "in", "limit", "returns", "order"]) chain[op] = () => chain;
    return chain;
  };
  const made = {
    auth: {
      getUser: async () => {
        getUserCalls += 1;
        return { data: { user: { id: "e7100000-0000-4000-8003-0000000000aa", email: "m@test.local" } } };
      },
    },
    from: (table: string) => chainFor(table),
  };
  recordCaller(made, caller);
  return made;
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
/** The code-owned list: the marked view, served to an agent client. */
vi.mock("@/lib/gui/assistant-reads", () => ({
  ASSISTANT_READS: [{ kind: "view", id: "metering.marked", declares: { keys: [], ext: null }, links: [], agentClient: true }],
}));
const surfaceSnapshot = vi.fn();
vi.mock("@/lib/gui/host/server/snapshot", () => ({ surfaceSnapshot: () => surfaceSnapshot() }));
// The plugin gate answers on for every plugin, so a view's own gate never
// refuses: any refusal below is the agent's.
const checkGate = vi.fn();
vi.mock("@/lib/runtime/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/gate")>()),
  checkGate: (...args: unknown[]) => checkGate(...args),
}));

import { GET as places } from "../agent/places/route";
import { GET as catalog } from "../catalog/route";
import { GET as manifest } from "../manifest/route";
import { POST as prepare } from "../prepare/route";
import { GET as search } from "../search/route";
import { GET as signals } from "../signals/route";
import { GET as view } from "../view/route";

const AGENT: Caller = { kind: "agent", clientId: "e7100000-0000-4000-8fff-0000000000c1" };
const OPERATOR: Caller = { kind: "operator", clientId: "e7100000-0000-4000-8fff-0000000000c2" };
const at = (path: string, init?: { method: string; body: string }) => new NextRequest(`http://localhost${path}`, init);

/** A metrics view of the metering plugin on `path`, marked for an assistant when `agent` is "read". */
function viewOn(id: string, path: string, agent?: "read") {
  return {
    plugin: "metering",
    def: {
      id,
      path,
      kind: "metrics",
      params: {},
      cost: "db",
      declares: { keys: ["soc"] },
      examples: [{ title: `${id} example` }],
      ...(agent ? { agent } : {}),
      load: vi.fn(async () => ({ ok: true, model: { title: "Today", actions: [], body: { tiles: [] } } })),
    },
  };
}
const unmarked = viewOn("metering.unmarked", "/billing");
const marked = viewOn("metering.marked", "/organizations", "read");

beforeEach(() => {
  caller = AGENT;
  getUserCalls = 0;
  checkGate.mockReset().mockResolvedValue({ ok: true, organizationId: ORG });
  unmarked.def.load.mockClear();
  marked.def.load.mockClear();
  surfaceSnapshot.mockReset().mockResolvedValue({
    views: [unmarked, marked],
    actions: new Map(),
    nav: [],
    signals: [],
    status: [],
    search: [],
    entities: new Map(),
    guis: [],
  });
});

describe("the GUI host's routes and an agent client", () => {
  it.each([
    ["POST /api/gui/prepare", () => prepare(at("/api/gui/prepare", { method: "POST", body: JSON.stringify({ action: "a.b", params: {} }) }))],
    ["GET /api/gui/search", () => search(at("/api/gui/search?q=ki"))],
    ["GET /api/gui/manifest", () => manifest(at("/api/gui/manifest?path=%2F"))],
  ])("%s refuses it after the session check, before the surface is read", async (_label, call) => {
    const res = await call();
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(await res.json()).toMatchObject({ ok: false, status: 403, code: "gui_agent_refused" });
    expect(getUserCalls).toBe(1);
    expect(surfaceSnapshot).not.toHaveBeenCalled();
  });

  it("lets it into the catalog, which refuses entity= before the surface is read", async () => {
    const res = await catalog(at(`/api/gui/catalog?entity=microgrid:${ORG}`));
    expect(await res.json()).toMatchObject({ status: 403, code: "gui_agent_refused" });
    expect(surfaceSnapshot).not.toHaveBeenCalled();
  });

  it("lets it into the view route, which answers a view not listed for an assistant as a path that names no view, without loading it", async () => {
    const res = await view(at(`/api/gui/view?href=${encodeURIComponent(`/billing?org=${ORG}`)}&org=${ORG}`));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toMatchObject({ code: "gui_not_found" });
    const nowhere = await view(at(`/api/gui/view?href=${encodeURIComponent(`/nowhere?org=${ORG}`)}&org=${ORG}`));
    expect(nowhere.status).toBe(404);
    expect(await nowhere.json()).toEqual(body);
    expect(unmarked.def.load).not.toHaveBeenCalled();
  });

  it("refuses it a view when it does not name the organization, before any gate", async () => {
    const res = await view(at(`/api/gui/view?href=${encodeURIComponent(`/organizations?org=${ORG}`)}`));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "gui_bad_request" });
    expect(checkGate).not.toHaveBeenCalled();
  });

  it("refuses it a listed view at the assistant gate while the assistant is off, before the view's gate or loader", async () => {
    checkGate.mockImplementation(async (_s: unknown, r: { plugin: string }) =>
      r.plugin === "assistant" ? { ok: false, status: 409, code: "assistant_disabled", message: "Off." } : { ok: true, organizationId: ORG },
    );
    const res = await view(at(`/api/gui/view?href=${encodeURIComponent(`/organizations?org=${ORG}`)}&org=${ORG}`));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, status: 409, code: "assistant_disabled" });
    expect(marked.def.load).not.toHaveBeenCalled();
    expect(checkGate.mock.calls.map(([, r]) => r.plugin)).toEqual(["assistant"]);
  });

  it("gives it a listed view, read for an assistant, while the assistant is on", async () => {
    const res = await view(at(`/api/gui/view?href=${encodeURIComponent(`/organizations?org=${ORG}`)}&org=${ORG}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ type: "assistant-view", view: "metering.marked", org: ORG, withheld: [] });
    expect(marked.def.load).toHaveBeenCalledOnce();
  });

  it("lets it into the signals route, which needs the organization and answers from the watchers it may read", async () => {
    const missing = await signals(at("/api/gui/signals"));
    expect(missing.status).toBe(400);
    const res = await signals(at(`/api/gui/signals?org=${ORG}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ type: "assistant-signals", org: ORG, count: 0, checked: [], off: [] });
  });

  it("lets it into the agent listing, which carries no email", async () => {
    const res = await places(at("/api/gui/agent/places"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ type: "agent-places", organizations: [{ id: ORG, name: "Org", views: [{ id: "metering.marked" }] }] });
    expect(JSON.stringify(body)).not.toContain("m@test.local");
    expect((await places(at("/api/gui/agent/places?org=x"))).status).toBe(400);
  });

  it("refuses the agent listing to anyone but an agent client", async () => {
    caller = OPERATOR;
    const res = await places(at("/api/gui/agent/places"));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "gui_agent_only" });
    expect(surfaceSnapshot).not.toHaveBeenCalled();
  });

  it("loads the same views for an operator client, which holds the person's access", async () => {
    caller = OPERATOR;
    for (const [href, def] of [
      [`/billing?org=${ORG}`, unmarked.def],
      [`/organizations?org=${ORG}`, marked.def],
    ] as const) {
      const res = await view(at(`/api/gui/view?href=${encodeURIComponent(href)}`));
      expect(res.status, href).toBe(200);
      expect(def.load).toHaveBeenCalledOnce();
    }
  });

  it("gives an operator client, which holds the person's access, the person's signals", async () => {
    caller = OPERATOR;
    const res = await signals(at(`/api/gui/signals?org=${ORG}`));
    expect(await res.json()).toMatchObject({ type: "signals", org: ORG });
  });
});
