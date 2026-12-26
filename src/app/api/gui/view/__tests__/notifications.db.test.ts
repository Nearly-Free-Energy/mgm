/**
 * GET /api/gui/view serves a person's Notifications page,
 * `notifying.subscriptions` (#470), and GET /api/gui/signals runs the
 * `notifying.delivery` watcher, against a live database: the route checks
 * the session, the host resolves the organization through the person's own
 * client and the loader reads through composeNotifyingReader.
 *
 * It holds that, with no topic registered, the page is its empty state with
 * the test send; that it is served while Notifying is off, with the gate's
 * notice and the test send disabled; that another organization's manager and
 * a tenant-only person get a plain 404; and that the watcher runs, and
 * finds nothing to report, while Notifying is on.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[notifications.db] no caller");
    return caller.client;
  },
}));

import { NOTIFYING_DISABLED_MESSAGE } from "@/lib/notifying/errors";
import { GET as signalsRoute } from "../../signals/route";
import { GET } from "../route";

const ORG = "e4710000-0000-4000-8000-000000000001";
const OTHER_ORG = "e4710000-0000-4000-8000-000000000002";
const COMMUNITY = "e4710000-0000-4000-8001-000000000001";
const MG = "e4710000-0000-4000-8002-000000000001";
const TENANT = "e4710000-0000-4000-8004-000000000001";
const EMAILS = {
  manager: "gui-notifications-manager@test.local",
  other: "gui-notifications-other@test.local",
  tenant: "gui-notifications-tenant@test.local",
};

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;

type Model = {
  view: string;
  org: string;
  notice?: { tone: string; text: string };
  entity?: { kind: string; id: string };
  actions: { action: string; enabled: boolean; reason?: string }[];
  body: { rows: unknown[]; empty: { title: string; action?: { action: string; enabled: boolean } } };
};

const HREF = `/organizations/${ORG}/notifications`;
const headers = { "accept-language": "en-GB" };
const view = async (user: TestUser, href = HREF) => {
  caller = user;
  return GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`, { headers }));
};

async function setNotifying(enabled: boolean | null) {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", ORG).eq("plugin_name", "notifying");
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: "notifying", version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[notifications.db] mgm_plugins: ${error.message}`);
}

describe.skipIf(shouldSkip())("GET /api/gui/view: the Notifications page (live database)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAILS) });
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Notifications Org" }],
      ["organizations", { id: OTHER_ORG, name: "Notifications Other Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Notifications Community" }],
      ["microgrids", { id: MG, community_id: COMMUNITY, name: "Notifications Site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["tenants", { id: TENANT, microgrid_id: MG, display_name: "Notifications Tenant", primary_phone: "+256700000471" }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[notifications.db] ${table}: ${error.message}`);
    }
    manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    other = await createTestUser({ email: EMAILS.other, role: "org_manager", scopeId: OTHER_ORG });
    tenantUser = await createTestUser({ email: EMAILS.tenant, role: "tenant", scopeId: TENANT });
  }, 120_000);

  afterAll(async () => {
    caller = null;
    await setNotifying(null);
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAILS) });
  }, 60_000);

  it("serves the empty state with the test send while no topic is registered", async () => {
    await setNotifying(true);
    const res = await view(manager);
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ view: "notifying.subscriptions", org: ORG, entity: { kind: "organization", id: ORG } });
    expect(model.notice).toBeUndefined();
    expect(model.body.rows).toEqual([]);
    expect(model.body.empty.title).toBe("Nothing to subscribe to yet");
    expect(model.body.empty.action).toMatchObject({ action: "notifying.send-test", enabled: true });
    expect(model.actions).toEqual([expect.objectContaining({ action: "notifying.send-test", enabled: true })]);
  });

  it("is served while Notifying is off, with the gate's notice and the test send disabled", async () => {
    await setNotifying(null);
    const res = await view(manager);
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model.notice).toEqual({ tone: "warning", text: NOTIFYING_DISABLED_MESSAGE });
    expect(model.actions).toEqual([expect.objectContaining({ action: "notifying.send-test", enabled: false })]);
  });

  it("is a plain 404 to another organization's manager and to a tenant-only person", async () => {
    await setNotifying(true);
    expect((await view(other)).status).toBe(404);
    expect((await view(tenantUser)).status).toBe(404);
  });

  it("runs the notifying.delivery watcher while Notifying is on, with nothing to report", async () => {
    await setNotifying(true);
    caller = manager;
    const res = await signalsRoute(new NextRequest(`http://localhost/api/gui/signals?org=${ORG}`, { headers }));
    expect(res.status).toBe(200);
    const signals = (await res.json()) as { checked: string[]; unchecked: string[]; top: { source: string }[] };
    expect(signals.checked).toContain("notifying.delivery");
    expect(signals.unchecked).not.toContain("notifying.delivery");
    expect(signals.top.filter((s) => s.source === "notifying.delivery")).toEqual([]);
  });
});
