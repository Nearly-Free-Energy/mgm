/**
 * The twice-sent cases of Site checks' "safe" actions (../repeat.db.test.ts),
 * with their fixture: an organization with Site checks turned on (it is off
 * without a state row), a community, a microgrid, a manager, a two-line
 * checklist imported as a person imports it, and two runs of it started at
 * the microgrid. The second run has both lines recorded, so it can be
 * submitted.
 *
 * `checks.record-result` is "safe": the whole result is sent each time, so
 * the first send records the line, adds one to its revision and writes one
 * change row, and the second finds the result as it is and changes nothing,
 * not its revision, its time or who recorded it, and writes no change row
 * (fn_site_checks_record, 20261221100000). Both carry the revision the line
 * was read at (0), as the run page sends it: the second names a revision
 * the first has passed, and is still answered, because it changes nothing.
 *
 * `checks.submit-run` is "safe": the first send submits the run, and the
 * second finds it submitted and changes nothing, not the time or who
 * submitted it (fn_site_checks_submit_run, 20261221100000).
 */
import { SITE_CHECKS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e5250000-0000-4000-8000-000000000001";
const COMMUNITY = "e5250000-0000-4000-8001-000000000001";
const MICROGRID = "e5250000-0000-4000-8002-000000000001";
const EMAILS = { manager: "repeat-site-checks-manager@test.local" };

const CHECKLIST = {
  name: "Repeat checks",
  version: "1",
  lines: [
    { ref: "1", section: "Tests", title: "Supply voltage", what: "Measure.", look_for: "In range.", reading: { unit: "V", min: 376, max: 424 } },
    { ref: "2", section: "Tests", title: "Earth", what: "Look.", look_for: "Present." },
  ],
};

/** Filled by seed, read when a case is sent. */
const RECORD = { resultId: "" };
const SUBMIT = { runId: "" };

export const SITE_CHECKS_CASES: CaseModule = {
  cases: {
    "checks.record-result": [
      // An open line recorded with a reading and a comment; the same result again changes nothing.
      {
        label: "an open line",
        as: "manager",
        params: RECORD,
        body: () => ({ status: "meets", reading: 401.5, comment: "Measured at the isolator.", revision: 0 }),
        first: 200,
        firstAnswer: { status: "meets", reading_value: 401.5, revision: 1 },
        second: 200,
      },
    ],
    "checks.submit-run": [
      // A run with no open line, submitted; the second send finds it submitted.
      {
        label: "a run with every line recorded",
        as: "manager",
        params: SUBMIT,
        body: () => ({}),
        first: 200,
        firstAnswer: { status: "submitted" },
        second: 200,
      },
    ],
  },

  async cleanup() {
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    // Checklists, runs, results, changes and photos go with the organization and the microgrid (ON DELETE CASCADE).
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
  },

  async seed(): Promise<Fixture> {
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Repeat Site Checks Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Repeat Site Checks Community" }],
      ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Repeat Site Checks Site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["mgm_plugins", { org_id: ORG, plugin_name: "site-checks", version: SITE_CHECKS_PLUGIN_VERSION, enabled: true }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[repeat site-checks] ${table}: ${error.message}`);
    }
    const manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    const imported = await manager.client.rpc("fn_site_checks_import", { _org_id: ORG, _checklist: CHECKLIST });
    if (imported.error) throw new Error(`[repeat site-checks] import: ${imported.error.message}`);
    const version = imported.data as string;
    const start = async (title: string) => {
      const run = await manager.client.rpc("fn_site_checks_start_run", { _microgrid_id: MICROGRID, _version_id: version, _title: title });
      if (run.error) throw new Error(`[repeat site-checks] start ${title}: ${run.error.message}`);
      const results = await svc.from("check_results").select("id").eq("run_id", run.data as string);
      if (results.error) throw new Error(`[repeat site-checks] results: ${results.error.message}`);
      return { runId: run.data as string, results: (results.data ?? []).map((r) => r.id as string) };
    };
    const recording = await start("Recording");
    RECORD.resultId = recording.results[0];
    const submitting = await start("Submitting");
    for (const resultId of submitting.results) {
      const recorded = await manager.client.rpc("fn_site_checks_record", { _result_id: resultId, _status: "not_applicable", _reading: null, _comment: null });
      if (recorded.error) throw new Error(`[repeat site-checks] record: ${recorded.error.message}`);
    }
    SUBMIT.runId = submitting.runId;
    return { orgId: ORG, users: { manager }, people: Object.values(EMAILS) };
  },
};
