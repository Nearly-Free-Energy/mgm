/**
 * The twice-sent cases of Monitoring's "safe" action (../repeat.db.test.ts),
 * with their fixture: an organization with Monitoring turned on (it is off
 * without a state row), a community, a microgrid and a manager.
 *
 * `monitoring.set-rule` is "safe": the first send stores the rule, and the
 * second, the same body, finds it as it is and changes nothing, not even
 * who changed it last or when (20261212180000). Four cases: a grid outage
 * rule, with its two voltages, stored where none was; the gateway check
 * turned off where the seed stored it on, so the first send changes a row
 * that exists and the second leaves it; a battery charge rule with its warn
 * levels as a list, and a battery voltage rule (MON 7, #474), each stored
 * where none was. The site has no battery device, so both battery answers
 * say so, the same each time (the route reads the devices, not the site).
 */
import { MONITORING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e4730000-0000-4000-8000-000000000001";
const COMMUNITY = "e4730000-0000-4000-8001-000000000001";
const MG = "e4730000-0000-4000-8002-000000000001";
const EMAILS = { manager: "repeat-monitoring-manager@test.local" };

export const MONITORING_CASES: CaseModule = {
  cases: {
    "monitoring.set-rule": [
      // Stored where none was: 200, then the same rule as it is, 200, nothing written.
      {
        as: "manager",
        params: { id: MG },
        body: () => ({ detector: "grid-outage", enabled: true, confirmations: 4, quiet_minutes: 45, floor_v: 60, restore_v: 120 }),
        first: 200,
        second: 200,
      },
      // An existing rule turned off: the first send changes it, the second finds it off already.
      {
        as: "manager",
        params: { id: MG },
        body: () => ({ detector: "gateway-offline", enabled: false, confirmations: 3, quiet_minutes: 30 }),
        first: 200,
        firstAnswer: { enabled: false },
        second: 200,
      },
      // Battery charge's levels, its warn levels a list: stored, then the same list again, nothing written.
      {
        as: "manager",
        params: { id: MG },
        body: () => ({
          detector: "battery-charge",
          enabled: true,
          confirmations: 2,
          quiet_minutes: 30,
          warn_levels: [{ level_pct: 60 }, { level_pct: 40 }, { level_pct: 30 }],
          reserve_pct: 20,
          cutoff_pct: 10,
          margin_pct: 5,
        }),
        first: 200,
        firstAnswer: { detector: "battery-charge", enabled: true },
        second: 200,
      },
      // Battery voltage's levels, with fractions: stored, then the same again, nothing written.
      {
        as: "manager",
        params: { id: MG },
        body: () => ({ detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 48.5, critical_v: 46, cutoff_v: 44 }),
        first: 200,
        firstAnswer: { detector: "battery-voltage", enabled: true },
        second: 200,
      },
      // Meter voltage's levels (#474), sharing warn_v, critical_v and restore_v: stored, then the same again, nothing written.
      {
        as: "manager",
        params: { id: MG },
        body: () => ({ detector: "meter-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 207, critical_v: 196, restore_v: 216 }),
        first: 200,
        firstAnswer: { detector: "meter-voltage", enabled: true },
        second: 200,
      },
    ],
  },

  async cleanup() {
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    // The microgrid's rules go with it (ON DELETE CASCADE).
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
  },

  async seed(): Promise<Fixture> {
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Repeat Monitoring Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Repeat Monitoring Community" }],
      ["microgrids", { id: MG, community_id: COMMUNITY, name: "Repeat Monitoring Site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["mgm_plugins", { org_id: ORG, plugin_name: "monitoring", version: MONITORING_PLUGIN_VERSION, enabled: true }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[repeat monitoring] ${table}: ${error.message}`);
    }
    const manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    // The rule the second case turns off, set as a person sets one.
    const held = await manager.client.rpc("fn_monitoring_set_rule", {
      _microgrid_id: MG,
      _detector: "gateway-offline",
      _enabled: true,
      _params: { confirmations: 3, quietMinutes: 30 },
    });
    if (held.error) throw new Error(`[repeat monitoring] set rule: ${held.error.message}`);
    return { orgId: ORG, users: { manager }, people: Object.values(EMAILS) };
  },
};
