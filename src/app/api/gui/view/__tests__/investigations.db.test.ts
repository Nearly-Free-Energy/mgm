/**
 * GET /api/gui/view serves a microgrid's investigations and one stored
 * investigation, `operations.investigations` and `operations.investigation`
 * (#133 A2-13): the proof that a plugin's own entity kind works as a catalog
 * page's segment. The route checks the session, the host resolves the
 * microgrid through the person's own client and the investigation through
 * the `organizationOf` the operations plugin contributes (its own `operations`
 * policy, no plugin gate), and the loaders read through the read-only
 * composer.
 *
 * It holds that a stored investigation is served while the plugin is off,
 * with the gate's notice and its Cancel disabled (evidence § 10); that an
 * investigation under another microgrid's path, another organization's
 * manager's request, a tenant's, an unknown id and a malformed one are all a
 * plain 404; that Cancel is offered on a running investigation only; and that
 * the list is a tab on the microgrid's other views only while the plugin is on.
 *
 * It also holds that an ended investigation, cancelled or failed through
 * `fn_operation_transition` with the manager's own client, is served with
 * its Started and Ended times in the window's zone, matching the stored
 * `created_at` and `ended_at`, no result and no action, while the plugin is
 * on and while it is off. They sit on a microgrid of their own (MG_ENDED),
 * so the list tests' exact rows for MG and MG_OTHER stay as they are.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  mintAgentJwt,
  serviceClient,
  shouldSkip,
  TEST_AGENT_CLIENT_ID,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { recordCaller } from "@/lib/runtime/caller";

let caller: TestUser | null = null;
/** An agent client's, when the request is an assistant's: built on the person's agent token (mgm_agent). */
let agentClient: ReturnType<typeof clientAs> | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (agentClient) return agentClient;
    if (!caller) throw new Error("[investigations.db] no caller");
    return caller.client;
  },
}));

import { createFmt } from "@/lib/gui/fmt";
import { formatLocale } from "@/lib/locale";
import { FAILURE_WORDS } from "@/lib/operations/copy";
import { OPERATIONS_DISABLED_MESSAGE } from "@/lib/operations/errors";
import { GET } from "../route";

const ORG = "e7b00000-0000-4000-8000-000000000001";
const OTHER_ORG = "e7b00000-0000-4000-8000-000000000002";
const COMMUNITY = "e7b00000-0000-4000-8001-000000000001";
const OTHER_COMMUNITY = "e7b00000-0000-4000-8001-000000000002";
const MG = "e7b00000-0000-4000-8002-000000000001";
const MG_OTHER = "e7b00000-0000-4000-8002-000000000002";
const OTHER_MG = "e7b00000-0000-4000-8002-000000000003";
const MG_ENDED = "e7b00000-0000-4000-8002-000000000004";
const TENANT = "e7b00000-0000-4000-8004-000000000001";
const EMAIL = "gui-inv-manager@test.local";
const OTHER_EMAIL = "gui-inv-other@test.local";
const TENANT_EMAIL = "gui-inv-tenant@test.local";

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;
let operation: string;
let otherMicrogridOperation: string;
let cancelledRow: EndedRow;
let failedRow: EndedRow;

type EndedRow = { id: string; created_at: string; ended_at: string };

type Model = {
  type: string;
  view: string;
  org: string;
  title: string;
  notice?: { tone: string; text: string };
  entity?: { kind: string; id: string };
  trail: { label: string; href: string }[];
  actions: { action: string; enabled: boolean; reason?: string; params: Record<string, string>; prefill?: unknown }[];
  attached: { view: string; hint: string; href: string }[];
  links: { id: string; href: string }[];
  body: {
    sections?: { title?: string; fields: { key: string; label: string; value: { t?: string; v?: string; tz?: string; text: string } }[] }[];
    rows?: { id: string; actions: { action: string }[] }[];
  };
};

const view = (href: string, org?: string) =>
  GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}${org ? `&org=${org}` : ""}`));
const as = async (user: TestUser | null, href: string) => {
  caller = user;
  return view(href);
};
/** The same request as an agent client of `user`, the way createClient builds one from a client's token. */
const asAgent = async (user: TestUser, href: string) => {
  caller = user;
  agentClient = clientAs(await mintAgentJwt(user.userId));
  recordCaller(agentClient, { kind: "agent", clientId: TEST_AGENT_CLIENT_ID });
  try {
    // An assistant names the organization it reads in (`org`).
    return await view(href, ORG);
  } finally {
    agentClient = null;
  }
};
const investigationHref = (op = operation, microgrid = MG) => `/microgrids/${microgrid}/investigations/${op}`;
const runHref = (op = operation, microgrid = MG) => `${investigationHref(op, microgrid)}/run`;

async function setOperations(enabled: boolean | null) {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", ORG).eq("plugin_name", "operations");
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: "operations", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[investigations.db] mgm_plugins: ${error.message}`);
}

/** The assistant plugin, off without a state row. */
async function setAssistant(enabled: boolean | null) {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", ORG).eq("plugin_name", "assistant");
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: "assistant", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[investigations.db] mgm_plugins: ${error.message}`);
}

async function cleanup() {
  const svc = await serviceClient();
  await svc.from("mgm_plugins").delete().in("org_id", [ORG, OTHER_ORG]);
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OTHER_EMAIL, TENANT_EMAIL] });
}

/** A running investigation, created the way a person creates one: through the write function, with their own client. */
async function create(user: TestUser, microgrid: string): Promise<string> {
  const made = await user.client.rpc("fn_operation_create", {
    _microgrid_id: microgrid,
    _window_date: "2026-09-01",
    _window_tz: "Africa/Kampala",
    _window_zone: "microgrid",
  });
  if (made.error || !made.data) throw new Error(`[investigations.db] create: ${made.error?.message ?? "no row"}`);
  return (made.data as { id: string }).id;
}

/** Ends a running investigation the way a person does: through the write function, with their own client. It returns the row as stored. */
async function end(user: TestUser, op: string, to: "cancelled" | "failed"): Promise<EndedRow> {
  const ended = await user.client.rpc("fn_operation_transition", {
    _operation_id: op,
    _to: to,
    ...(to === "failed" ? { _failure_code: "access_refused" as const } : {}),
  });
  if (ended.error || !ended.data) throw new Error(`[investigations.db] end: ${ended.error?.message ?? "no row"}`);
  return ended.data as EndedRow;
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  await cleanup();
  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[investigations.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG, name: "GUI Investigations Org" },
    { id: OTHER_ORG, name: "GUI Investigations Other Org" },
  ]);
  await insert("communities", [
    { id: COMMUNITY, org_id: ORG, name: "Community" },
    { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Other community" },
  ]);
  await insert("microgrids", [
    { id: MG, community_id: COMMUNITY, name: "Investigated site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: MG_OTHER, community_id: COMMUNITY, name: "Second site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: OTHER_MG, community_id: OTHER_COMMUNITY, name: "Other organization's site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: MG_ENDED, community_id: COMMUNITY, name: "Site with ended investigations", currency: "UGX", timezone: "Africa/Kampala" },
  ]);
  await insert("tenants", { id: TENANT, microgrid_id: MG, display_name: "Unit T", primary_phone: "+000000000001" });
  await setOperations(true);
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  other = await createTestUser({ email: OTHER_EMAIL, role: "org_manager", scopeId: OTHER_ORG });
  tenantUser = await createTestUser({ email: TENANT_EMAIL, role: "tenant", scopeId: TENANT });
  operation = await create(manager, MG);
  otherMicrogridOperation = await create(manager, MG_OTHER);
  cancelledRow = await end(manager, await create(manager, MG_ENDED), "cancelled");
  failedRow = await end(manager, await create(manager, MG_ENDED), "failed");
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  caller = null;
  await cleanup();
}, 120_000);

const desc = describe.skipIf(shouldSkip());

desc("the investigation view through the host", () => {
  it("serves a stored investigation at its own path: the organization, the microgrid's trail, its entity and its Continue and Cancel", async () => {
    const res = await as(manager, investigationHref());
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({
      type: "view",
      view: "operations.investigation",
      org: ORG,
      entity: { kind: "operations.operation", id: operation },
    });
    expect(model.notice).toBeUndefined();
    expect(model.trail.map((t) => t.label)).toEqual(["Investigated site"]);
    // A running investigation is continued or cancelled by the actions its routes describe, bound to the microgrid and the investigation.
    expect(model.actions).toEqual([
      expect.objectContaining({
        action: "operations.continue-investigation",
        enabled: true,
        params: { id: MG, operationId: operation },
      }),
      expect.objectContaining({
        action: "operations.cancel-investigation",
        enabled: true,
        params: { id: MG, operationId: operation },
      }),
    ]);
    expect(model.links).toEqual([expect.objectContaining({ id: "operations.investigations-list", href: `/microgrids/${MG}/investigations` })]);
    const fields = model.body.sections!.flatMap((s) => s.fields);
    expect(fields.find((f) => f.key === "status")?.value.text).toBe("Running");
    // Plugin-kind segments are not lowercased by the host; a lowercase uuid is the same page.
    expect((await as(manager, investigationHref(operation.toUpperCase()))).status).toBe(200);
  });

  it("offers Ask the assistant first on a running investigation only while the assistant plugin is on, as an enabled action bound to it", async () => {
    await setAssistant(true);
    try {
      const model = (await (await as(manager, investigationHref())).json()) as Model;
      expect(model.actions.map((a) => [a.action, a.enabled])).toEqual([
        ["operations.assist-investigation", true],
        ["operations.continue-investigation", true],
        ["operations.cancel-investigation", true],
      ]);
      expect(model.actions[0]).toMatchObject({ label: "Ask the assistant", params: { id: MG, operationId: operation } });
      // The same page with the assistant off, or with no state row (off), is as it was.
      for (const state of [false, null] as const) {
        await setAssistant(state);
        const without = (await (await as(manager, investigationHref())).json()) as Model;
        expect(without.actions.map((a) => a.action), String(state)).toEqual([
          "operations.continue-investigation",
          "operations.cancel-investigation",
        ]);
      }
    } finally {
      await setAssistant(null);
    }
  });

  it("disables Ask the assistant with the rest while Investigations is off, even with the assistant on", async () => {
    await setAssistant(true);
    await setOperations(false);
    try {
      const model = (await (await as(manager, investigationHref())).json()) as Model;
      expect(model.actions.map((a) => [a.action, a.enabled])).toEqual([
        ["operations.assist-investigation", false],
        ["operations.continue-investigation", false],
        ["operations.cancel-investigation", false],
      ]);
    } finally {
      await setOperations(true);
      await setAssistant(null);
    }
  });

  it("serves it while the plugin is off, under the gate's notice with Continue and Cancel disabled", async () => {
    await setOperations(false);
    try {
      const res = await as(manager, investigationHref());
      expect(res.status).toBe(200);
      const model = (await res.json()) as Model;
      expect(model.notice?.text).toBe(OPERATIONS_DISABLED_MESSAGE);
      expect(model.actions).toEqual([
        expect.objectContaining({ action: "operations.continue-investigation", enabled: false, reason: OPERATIONS_DISABLED_MESSAGE }),
        expect.objectContaining({ action: "operations.cancel-investigation", enabled: false, reason: OPERATIONS_DISABLED_MESSAGE }),
      ]);
      expect(model.body.sections!.flatMap((s) => s.fields).find((f) => f.key === "status")?.value.text).toBe("Running");
    } finally {
      await setOperations(true);
    }
  });

  it("serves it the same where the plugin has no state row at all, which is off, and offers Cancel to nobody", async () => {
    await setOperations(null);
    try {
      const model = (await (await as(manager, investigationHref())).json()) as Model;
      expect(model.notice?.text).toBe(OPERATIONS_DISABLED_MESSAGE);
      expect(model.actions.every((a) => !a.enabled)).toBe(true);
    } finally {
      await setOperations(true);
    }
  });

  it.each([
    ["an investigation under another microgrid's path", "manager", () => investigationHref(otherMicrogridOperation, MG)],
    ["another organization's manager", "other", () => investigationHref()],
    ["a tenant", "tenant", () => investigationHref()],
    ["an id no investigation has", "manager", () => investigationHref("e7b00000-0000-4000-8006-0000000000ff")],
    ["an id that is not a uuid", "manager", () => investigationHref("not-a-uuid")],
    ["another organization's microgrid in the path", "manager", () => investigationHref(operation, OTHER_MG)],
  ] as const)("is a plain 404 for %s", async (_name, who, href) => {
    const user = { manager, other, tenant: tenantUser }[who];
    expect((await as(user, href())).status).toBe(404);
  });
});

desc("the assistant's run view through the host (A3-10)", () => {
  it("serves the run at its own path to the organization's manager, as a section of the investigation, and lists it under the investigation's page", async () => {
    const res = await as(manager, runHref());
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ view: "operations.investigation-run", org: ORG, entity: { kind: "operations.operation", id: operation } });
    expect(model.body.sections!.map((s) => s.title)).toEqual(["Assistant run", "Run limit"]);
    const page = (await (await as(manager, investigationHref())).json()) as Model;
    expect(page.attached.filter((a) => a.view === "operations.investigation-run").map((a) => [a.hint, a.href])).toEqual([["section", runHref()]]);
  });

  it.each([
    ["a tenant-only person", "tenant"],
    ["another organization's manager", "other"],
  ] as const)("is a plain 404 for %s, at the run's path and at a path under another microgrid", async (_name, who) => {
    const user = { other, tenant: tenantUser }[who];
    expect((await as(user, runHref())).status).toBe(404);
    expect((await as(user, runHref(operation, MG_OTHER))).status).toBe(404);
  });

  it("is a plain 404 under another microgrid's path and for an id that is not an investigation, for the manager", async () => {
    expect((await as(manager, runHref(otherMicrogridOperation, MG))).status).toBe(404);
    expect((await as(manager, runHref("e7b00000-0000-4000-8006-0000000000ff"))).status).toBe(404);
    expect((await as(manager, runHref("not-a-uuid"))).status).toBe(404);
  });

  it("is a 404 for an agent client, the organization's manager's own included, with the assistant on: the view is not one an assistant reads", async () => {
    await setAssistant(true);
    try {
      const res = await asAgent(manager, runHref());
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(404);
      expect(await res.json()).toMatchObject({ ok: false, code: "gui_not_found" });
      // A tenant-only person's agent client reaches no more.
      expect((await asAgent(tenantUser, runHref())).status).toBe(404);
    } finally {
      await setAssistant(null);
    }
  });
});

/** The fields of a record page, by key. */
const fieldsOf = (model: Model) => new Map(model.body.sections!.flatMap((s) => s.fields).map((f) => [f.key, f] as const));

desc("an ended investigation through the host", () => {
  // `view()` sends no Accept-Language, so the host formats in formatLocale(null).
  const fmt = createFmt({ locale: formatLocale(null) });

  it.each([
    ["cancelled", "Cancelled", () => cancelledRow],
    ["failed", "Failed", () => failedRow],
  ] as const)("serves a %s investigation with when it started and ended in the window's zone, no result and no action", async (to, status, rowOf) => {
    const row = rowOf();
    const res = await as(manager, investigationHref(row.id, MG_ENDED));
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({
      type: "view",
      view: "operations.investigation",
      org: ORG,
      entity: { kind: "operations.operation", id: row.id },
    });
    expect(model.notice).toBeUndefined();
    // Only a running investigation is continued or cancelled.
    expect(model.actions).toEqual([]);
    expect(model.links).toEqual([expect.objectContaining({ id: "operations.investigations-list", href: `/microgrids/${MG_ENDED}/investigations` })]);

    const fields = fieldsOf(model);
    expect(fields.get("status")?.value.text).toBe(status);
    // Started and Ended are the stored created_at and ended_at, in the microgrid's zone (the window's, Africa/Kampala).
    for (const [key, label, stored] of [
      ["started", "Started", row.created_at],
      ["ended", "Ended", row.ended_at],
    ] as const) {
      const shown = fields.get(key);
      expect(shown?.label, key).toBe(label);
      expect(shown?.value, key).toMatchObject({ t: "datetime", tz: "Africa/Kampala" });
      expect(Date.parse(shown!.value.v!), key).toBe(Date.parse(stored));
      expect(shown!.value.text, key).toBe(fmt.datetime(shown!.value.v!, "Africa/Kampala").text);
    }
    expect(Date.parse(fields.get("ended")!.value.v!)).toBeGreaterThanOrEqual(Date.parse(fields.get("started")!.value.v!));
    expect(fields.get("result_note")?.value.text).toBe("None: the investigation ended without a result.");
    if (to === "failed") {
      expect(fields.get("failure")?.value.text).toBe("Access refused");
      expect(fields.get("failure_note")?.value.text).toBe(FAILURE_WORDS.access_refused);
    } else {
      expect(fields.has("failure")).toBe(false);
      expect(fields.has("failure_note")).toBe(false);
    }
  });

  it("serves an ended investigation while the plugin is off, under the gate's notice and still with no action", async () => {
    await setOperations(false);
    try {
      const res = await as(manager, investigationHref(cancelledRow.id, MG_ENDED));
      expect(res.status).toBe(200);
      const model = (await res.json()) as Model;
      expect(model.notice?.text).toBe(OPERATIONS_DISABLED_MESSAGE);
      expect(model.actions).toEqual([]);
      const fields = fieldsOf(model);
      for (const [key, stored] of [
        ["started", cancelledRow.created_at],
        ["ended", cancelledRow.ended_at],
      ] as const) {
        expect(fields.get(key)?.value, key).toMatchObject({ t: "datetime", tz: "Africa/Kampala" });
        expect(Date.parse(fields.get(key)!.value.v!), key).toBe(Date.parse(stored));
      }
      expect(fields.get("result_note")?.value.text).toBe("None: the investigation ended without a result.");
    } finally {
      await setOperations(true);
    }
  });

  it("lists the ended investigations with no Continue or Cancel on either", async () => {
    const model = (await (await as(manager, `/microgrids/${MG_ENDED}/investigations`)).json()) as Model;
    expect(model.body.rows!.map((r) => r.id).sort()).toEqual([cancelledRow.id, failedRow.id].sort());
    expect(model.body.rows!.every((r) => r.actions.length === 0)).toBe(true);
  });
});

desc("the investigations list through the host", () => {
  it("lists the microgrid's investigations only, with Continue and Cancel on the running ones and the start action at yesterday", async () => {
    const res = await as(manager, `/microgrids/${MG}/investigations`);
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ view: "operations.investigations", org: ORG });
    expect(model.body.rows!.map((r) => r.id)).toEqual([operation]);
    expect(model.body.rows![0].actions.map((a) => a.action)).toEqual([
      "operations.continue-investigation",
      "operations.cancel-investigation",
    ]);
    expect(model.actions).toEqual([
      expect.objectContaining({
        action: "operations.start-investigation",
        enabled: true,
        params: { id: MG },
        prefill: { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      }),
    ]);
    // The other microgrid's investigation is on its own list.
    const second = (await (await as(manager, `/microgrids/${MG_OTHER}/investigations`)).json()) as Model;
    expect(second.body.rows!.map((r) => r.id)).toEqual([otherMicrogridOperation]);
  });

  it("lists while the plugin is off, with the start action and Cancel disabled", async () => {
    await setOperations(false);
    try {
      const model = (await (await as(manager, `/microgrids/${MG}/investigations`)).json()) as Model;
      expect(model.notice?.text).toBe(OPERATIONS_DISABLED_MESSAGE);
      expect(model.body.rows!.map((r) => r.id)).toEqual([operation]);
      expect(model.actions.every((a) => !a.enabled)).toBe(true);
    } finally {
      await setOperations(true);
    }
  });

  it("is a 404 for another organization's manager and a tenant", async () => {
    expect((await as(other, `/microgrids/${MG}/investigations`)).status).toBe(404);
    expect((await as(tenantUser, `/microgrids/${MG}/investigations`)).status).toBe(404);
  });

  it("is a tab on the microgrid's other views while the plugin is on, and not while it is off", async () => {
    const tabs = async () =>
      ((await (await as(manager, `/microgrids/${MG}/billing`)).json()) as Model).attached
        .filter((a) => a.view === "operations.investigations")
        .map((a) => [a.hint, a.href]);
    expect(await tabs()).toEqual([["tab", `/microgrids/${MG}/investigations`]]);
    await setOperations(false);
    try {
      expect(await tabs()).toEqual([]);
    } finally {
      await setOperations(true);
    }
  });
});
