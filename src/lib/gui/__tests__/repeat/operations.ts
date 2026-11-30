/**
 * The twice-sent case of the operations plugin's "safe" action
 * (../repeat.db.test.ts), with its fixture: an organization with the
 * operations plugin turned on (it is off without a state row), a community
 * and a microgrid, a manager, and one running investigation, created the way
 * a person creates one, through `fn_operation_create` with the manager's own
 * client: no API role can write the table any other way.
 *
 * `operations.cancel-investigation` is "safe": the first send cancels the
 * running investigation, and the second finds it ended and is refused
 * (409 `operation_not_running`), writing nothing. `operations.start-
 * investigation` is "unsafe" and has no case here (src/lib/operations/
 * surface.ts says why): its route takes no request key, so a second send is
 * a second investigation.
 */
import { OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e27a0000-0000-4000-8000-000000000001";
const COMMUNITY = "e27a0000-0000-4000-8001-000000000001";
const MG = "e27a0000-0000-4000-8002-000000000001";
const EMAILS = { manager: "repeat-operations-manager@test.local" };

/** Before the seed has run, the case's params name this; the cases test only reads their keys then. */
const UNSEEDED = "00000000-0000-4000-8000-000000000000";
/** The running investigation the seed creates, which the case cancels. */
let running = UNSEEDED;

export const OPERATIONS_CASES: CaseModule = {
  cases: {
    // The investigation is ended: 409 operation_not_running, nothing written.
    "operations.cancel-investigation": [
      {
        as: "manager",
        get params() {
          return { id: MG, operationId: running };
        },
        body: () => ({}),
        first: 200,
        second: 409,
      },
    ],
  },

  async cleanup() {
    running = UNSEEDED;
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
  },

  async seed(): Promise<Fixture> {
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Repeat Operations Org" }],
      [
        "mgm_plugins",
        { org_id: ORG, plugin_name: "operations", version: OPERATIONS_PLUGIN_VERSION, enabled: true },
      ],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Repeat Operations Community" }],
      ["microgrids", { id: MG, community_id: COMMUNITY, name: "Repeat Operations Site", currency: "UGX", timezone: "Africa/Kampala" }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[repeat operations] ${table}: ${error.message}`);
    }
    const manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    const created = await manager.client.rpc("fn_operation_create", {
      _microgrid_id: MG,
      _window_date: "2026-09-01",
      _window_tz: "Africa/Kampala",
      _window_zone: "microgrid",
    });
    if (created.error || !created.data) throw new Error(`[repeat operations] create: ${created.error?.message ?? "no row"}`);
    running = (created.data as { id: string }).id;
    return { orgId: ORG, users: { manager } };
  },
};
