/**
 * The twice-sent cases of ERPNext's "safe" actions (../repeat.db.test.ts),
 * with their fixture: an organization with ERPNext turned on (it is off
 * without a state row), a community, two microgrids, a manager, the
 * organization's connection, saved as a person saves it and marked as
 * having passed its test, customers turned on, and one posting the job
 * blocked, written as the database owner since no API role writes
 * postings.
 *
 * `erpnext.save-mapping` is "safe": the first send stores the mapping, and
 * the second, the same body, finds it as it is and changes nothing, not its
 * version, its time or who changed it, nor a cost centre or tier item, and
 * writes no row of the mapping's history (fn_erpnext_save_mapping,
 * 20261214120000). Two cases, in order: a first
 * mapping, with both microgrids' cost centres and two tiers' items, stored
 * where none was; then a changed one on top of it, which drops a tier's
 * item, moves a microgrid's cost centre and drops the other's, so the first
 * send changes and deletes rows that exist and the second leaves them. The
 * route calls no books, so nothing leaves the test.
 *
 * `erpnext.save-selection` is "safe": the first send sets a cut-over date,
 * and the second finds the selection as it is and changes nothing
 * (fn_erpnext_save_selection, 20261214100000).
 *
 * `erpnext.retry-posting` is "safe": the first send moves the blocked
 * posting back to pending, and the second finds it pending and changes
 * nothing (fn_erpnext_retry_posting, 20261215110000).
 */
import { ERPNEXT_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { cleanupTestData, createTestUser, runAsDatabaseOwner, serviceClient } from "@/lib/supabase/__tests__/rls.helpers";
import type { CaseModule, Fixture } from "./harness";

const ORG = "e4940000-0000-4000-8000-000000000001";
const COMMUNITY = "e4940000-0000-4000-8001-000000000001";
const MG_ONE = "e4940000-0000-4000-8002-000000000001";
const MG_TWO = "e4940000-0000-4000-8002-000000000002";
const TENANT = "e4940000-0000-4000-8005-000000000001";
const POSTING = "e4940000-0000-4000-8008-000000000001";
const EMAILS = { manager: "repeat-erpnext-manager@test.local" };

const BASE = {
  receivable_account: "Debtors - EC",
  income_account: "Electricity Sales - EC",
  tax_account: "VAT - EC",
  energy_item: "ELEC",
  service_charge_item: "ELEC-SERVICE",
  line_shape: "quantity",
  customer_group: "Electricity Customers",
  territory: "Uganda",
};

export const ERPNEXT_CASES: CaseModule = {
  cases: {
    "erpnext.save-mapping": [
      // Stored where none was: 200, then the same mapping as it is, 200, nothing written.
      {
        label: "a first mapping",
        as: "manager",
        params: { id: ORG },
        body: () => ({
          ...BASE,
          cost_centers: [
            { microgrid_id: MG_ONE, cost_center: "Site One - EC" },
            { microgrid_id: MG_TWO, cost_center: "Site Two - EC" },
          ],
          tier_items: [
            { tier: 1, item: "ELEC-LIFELINE" },
            { tier: 2, item: "ELEC-T2" },
          ],
        }),
        first: 200,
        firstAnswer: { version: 1, cost_centers: 2, tier_items: 2 },
        second: 200,
      },
      // A change on top of the first: a tier's item dropped, one cost centre moved and
      // the other dropped, contact details on; the second send finds it so already.
      {
        label: "a changed mapping",
        as: "manager",
        params: { id: ORG },
        body: () => ({
          ...BASE,
          customer_contact: true,
          cost_centers: [{ microgrid_id: MG_ONE, cost_center: "Site One (new) - EC" }],
          tier_items: [{ tier: 1, item: "ELEC-LIFELINE" }],
        }),
        first: 200,
        firstAnswer: { version: 2, cost_centers: 1, tier_items: 1 },
        second: 200,
      },
    ],
    "erpnext.save-selection": [
      // The cut-over date the fixture saved, moved; the same selection again changes nothing.
      {
        label: "a cut-over date",
        as: "manager",
        params: { id: ORG },
        body: () => ({ customers_mode: "on", invoices_mode: "off", cutover_date: "2026-12-01" }),
        first: 200,
        firstAnswer: { customers_mode: "on", invoices_mode: "off", cutover_date: "2026-12-01" },
        second: 200,
      },
    ],
    "erpnext.retry-posting": [
      // A posting the books refused, back to pending; the second send finds it pending.
      {
        label: "a blocked posting",
        as: "manager",
        params: { id: ORG, postingId: POSTING },
        body: () => ({}),
        first: 200,
        firstAnswer: { status: "pending", retried: true },
        second: 200,
      },
    ],
  },

  async cleanup() {
    const svc = await serviceClient();
    await svc.from("mgm_plugins").delete().eq("org_id", ORG);
    // The connection, the mapping and the postings go with the organization (ON DELETE CASCADE).
    await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
  },

  async seed(): Promise<Fixture> {
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Repeat ERPNext Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Repeat ERPNext Community" }],
      ["microgrids", { id: MG_ONE, community_id: COMMUNITY, name: "Repeat ERPNext Site One", currency: "UGX", timezone: "Africa/Kampala" }],
      ["microgrids", { id: MG_TWO, community_id: COMMUNITY, name: "Repeat ERPNext Site Two", currency: "UGX", timezone: "Africa/Kampala" }],
      ["mgm_plugins", { org_id: ORG, plugin_name: "erpnext", version: ERPNEXT_PLUGIN_VERSION, enabled: true }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[repeat erpnext] ${table}: ${error.message}`);
    }
    const manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    // The connection the mapping belongs to, saved as a person saves it.
    const saved = await manager.client.rpc("fn_erpnext_save_connection", {
      _org_id: ORG,
      _base_url: "https://books.example.test",
      _company: "Example Company Ltd",
      _api_key: "repeatkey",
      _api_secret: "repeat-secret",
    });
    if (saved.error) throw new Error(`[repeat erpnext] connection: ${saved.error.message}`);
    // Passed its test (as the test route records it, on the service role), so a kind can be turned on.
    const verified = await svc.rpc("fn_erpnext_connection_verified", {
      _org_id: ORG,
      _version: (saved.data as { version: number }).version,
      _ok: true,
      _actor: manager.userId,
    });
    if (verified.error) throw new Error(`[repeat erpnext] verified: ${verified.error.message}`);
    const selected = await manager.client.rpc("fn_erpnext_save_selection", {
      _org_id: ORG,
      _customers_mode: "on",
      _invoices_mode: "off",
      // Customers on need a cut-over date (ADR-012 D2); the case moves it.
      _cutover_date: "2026-11-01",
    });
    if (selected.error) throw new Error(`[repeat erpnext] selection: ${selected.error.message}`);
    // A customer posting the books refused, as the job leaves one.
    const posting = runAsDatabaseOwner(
      `INSERT INTO public.erpnext_postings (id, org_id, kind, source_id, status, last_error_code, attempt_count)
       VALUES ('${POSTING}', '${ORG}', 'customer', '${TENANT}', 'blocked', 'erpnext_rejected', 1)`
    );
    if (!posting.ok) throw new Error(`[repeat erpnext] posting: ${posting.output}`);
    return { orgId: ORG, users: { manager }, people: Object.values(EMAILS) };
  },
};
