/**
 * The twice-sent cases of Notifying's "safe" actions (../repeat.db.test.ts),
 * with their fixture: an organization with Notifying turned on (it is off
 * without a state row) and a manager, who subscribes themself.
 *
 * Both cases use Monitoring's incident topic, the one topic a producer
 * registers (MON 5, #472; 20261209140000 adds it to the topic CHECKs). The
 * subscribe case stores the manager's email subscription to it, or finds it
 * as the seed left it and changes its minimum severity, and the unsubscribe
 * case removes it; either order gives the answers below.
 *
 * `notifying.subscribe` is "safe": the first send stores the subscription,
 * and the second, the same body, finds it as it is and changes nothing
 * (20261209120000 header item 3). `notifying.unsubscribe` is "safe": the
 * first send removes the seeded subscription, and the second finds nothing
 * to remove and answers `removed: false`. `notifying.send-test` is "unsafe"
 * and has no case: every send emails the person again.
 */
import { MONITORING_INCIDENT_TOPIC } from "@/lib/monitoring/incident-topic";
import { NOTIFYING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e4700000-0000-4000-8000-000000000001";
const EMAILS = { manager: "repeat-notifying-manager@test.local" };

export const NOTIFYING_CASES: CaseModule = {
  cases: {
    // The same body again: the subscription as it is, 200, nothing written.
    "notifying.subscribe": [
      {
        as: "manager",
        params: { id: ORG },
        body: () => ({ topic: MONITORING_INCIDENT_TOPIC, channel: "email", minimum_severity: "warn" }),
        first: 200,
        second: 200,
      },
    ],
    // Nothing left to remove: 200 with removed false, nothing written.
    "notifying.unsubscribe": [
      {
        as: "manager",
        params: { id: ORG },
        body: () => ({ topic: MONITORING_INCIDENT_TOPIC, channel: "email" }),
        first: 200,
        firstAnswer: { removed: true },
        second: 200,
      },
    ],
  },

  async cleanup() {
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    // The organization's subscriptions go with it (ON DELETE CASCADE).
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
  },

  async seed(): Promise<Fixture> {
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Repeat Notifying Org" }],
      ["mgm_plugins", { org_id: ORG, plugin_name: "notifying", version: NOTIFYING_PLUGIN_VERSION, enabled: true }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[repeat notifying] ${table}: ${error.message}`);
    }
    const manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    // The subscription the unsubscribe case removes, made as a person makes one.
    const held = await manager.client.rpc("fn_notifying_subscribe", {
      _org_id: ORG,
      _topic: MONITORING_INCIDENT_TOPIC,
      _channel: "email",
      _minimum_severity: "critical",
    });
    if (held.error) throw new Error(`[repeat notifying] subscribe: ${held.error.message}`);
    return { orgId: ORG, users: { manager }, people: Object.values(EMAILS) };
  },
};
