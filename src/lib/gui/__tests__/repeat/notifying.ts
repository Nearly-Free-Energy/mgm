/**
 * The twice-sent cases of Notifying's "safe" actions (../repeat.db.test.ts),
 * with their fixture: an organization with Notifying turned on (it is off
 * without a state row) and a manager, who subscribes themself.
 *
 * No producer registers a topic yet, so the topic CHECK on
 * notifying_subscriptions lists none and no subscription can be stored
 * (20261208150000 header item 2). The seed therefore adds two test topics to
 * that CHECK, as the database owner, and the cleanup takes them out again,
 * leaving the topics it found, written as the migrations write them
 * (ARRAY[...]::TEXT[]), so notifying_records.test.ts still reads the
 * migrations' list. The rls project runs its files one at a time
 * (fileParallelism: false in vitest.config.ts), so no other file sees the
 * test topics; the seed's first cleanup takes out any a stopped run left.
 * The routes check no topic against the runtime's registry, only the
 * database does, so nothing is registered in the runtime. Once a producer
 * registers a topic (MON 5, #472), these cases can use it instead.
 *
 * `notifying.subscribe` is "safe": the first send stores the subscription,
 * and the second, the same body, finds it as it is and changes nothing
 * (20261209120000 header item 3). `notifying.unsubscribe` is "safe": the
 * first send removes the seeded subscription, and the second finds nothing
 * to remove and answers `removed: false`. `notifying.send-test` is "unsafe"
 * and has no case: every send emails the person again.
 */
import { NOTIFYING_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, runAsDatabaseOwner, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e4700000-0000-4000-8000-000000000001";
const EMAILS = { manager: "repeat-notifying-manager@test.local" };

/** The test topics: a namespace no plugin has, so no registered topic can match them. */
const SUBSCRIBED = "zzrepeat.subscribe";
const UNSUBSCRIBED = "zzrepeat.unsubscribe";
const TEST_TOPICS = [SUBSCRIBED, UNSUBSCRIBED];

/**
 * Re-issues the topic CHECK on notifying_subscriptions with the test topics
 * added, or taken out, keeping every topic it already lists. One command, as
 * runAsDatabaseOwner runs each query as one prepared statement.
 */
function setTestTopics(present: boolean): void {
  const tests = `ARRAY[${TEST_TOPICS.map((t) => `'${t}'`).join(", ")}]::text[]`;
  const result = runAsDatabaseOwner(
    `DO $$
     DECLARE v_def text; v_found text[]; v_next text[]; v_list text;
     BEGIN
       SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
        WHERE conname = 'notifying_subscriptions_topic_known' AND conrelid = 'public.notifying_subscriptions'::regclass;
       SELECT coalesce(array_agg(m[1]), ARRAY[]::text[]) INTO v_found FROM regexp_matches(v_def, '''([^'']+)''', 'g') m;
       v_next := ${
         present
           ? `ARRAY(SELECT DISTINCT t FROM unnest(v_found || ${tests}) t ORDER BY t)`
           : `ARRAY(SELECT t FROM unnest(v_found) WITH ORDINALITY AS u(t, n) WHERE t <> ALL (${tests}) ORDER BY n)`
       };
       IF v_next = v_found THEN RETURN; END IF;
       SELECT 'ARRAY[' || coalesce(string_agg(quote_literal(t), ', '), '') || ']::TEXT[]' INTO v_list FROM unnest(v_next) t;
       ALTER TABLE public.notifying_subscriptions DROP CONSTRAINT notifying_subscriptions_topic_known;
       EXECUTE format('ALTER TABLE public.notifying_subscriptions ADD CONSTRAINT notifying_subscriptions_topic_known CHECK (topic = ANY (%s))', v_list);
     END $$`,
  );
  if (!result.ok) throw new Error(`[repeat notifying] topic CHECK: ${result.output}`);
}

export const NOTIFYING_CASES: CaseModule = {
  cases: {
    // The same body again: the subscription as it is, 200, nothing written.
    "notifying.subscribe": [
      {
        as: "manager",
        params: { id: ORG },
        body: () => ({ topic: SUBSCRIBED, channel: "email", minimum_severity: "warn" }),
        first: 200,
        second: 200,
      },
    ],
    // Nothing left to remove: 200 with removed false, nothing written.
    "notifying.unsubscribe": [
      {
        as: "manager",
        params: { id: ORG },
        body: () => ({ topic: UNSUBSCRIBED, channel: "email" }),
        first: 200,
        firstAnswer: { removed: true },
        second: 200,
      },
    ],
  },

  async cleanup() {
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    // The organization's subscriptions go with it (ON DELETE CASCADE), so the CHECK can drop the test topics after.
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
    setTestTopics(false);
  },

  async seed(): Promise<Fixture> {
    setTestTopics(true);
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
      _topic: UNSUBSCRIBED,
      _channel: "email",
      _minimum_severity: "critical",
    });
    if (held.error) throw new Error(`[repeat notifying] subscribe: ${held.error.message}`);
    return { orgId: ORG, users: { manager }, people: Object.values(EMAILS) };
  },
};
