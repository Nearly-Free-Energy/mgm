import "server-only";

/**
 * What the ERPNext plugin contributes to GUIs (src/lib/gui/surface.ts; RFC
 * #494 § 4.3, § 6.3, § 7, § 14 amendment 10; the decisions of 14 December
 * 2026 on #494, item 5; ADR-012 D19 to D25): one page under the
 * organization's settings, its two attached views, a watcher, five actions
 * and the plugin's own entity kind.
 *
 * Views:
 *   - `erpnext.setup` at /organizations/[id]/erpnext, reached from a
 *     navigation entry in the configure group, beside the OpenEMS backend
 *     and the payment accounts, the other connections to outside systems:
 *     the connection, what MGM records, a summary of the mapping, the job's
 *     last run and the postings' counts.
 *   - `erpnext.mapping`, a tab of the setup page: the account mapping, with
 *     the books' own lists read live (`cost: "vendor"`), which the save
 *     action's bespoke Gridtop form picks from (the `erpnext.mapping@1`
 *     ext).
 *   - `erpnext.postings`, a section of the setup page: what MGM owes the
 *     books and where each stands, by filter, with Retry now and Open in
 *     ERPNext on each row where they apply.
 * The setup page, the postings and the watcher read stored rows through
 * `composeErpnextReader`, which asks no plugin gate, so they stay readable
 * while ERPNext is off; the host shows the gate's notice and the actions
 * disabled then, and leaves out the mapping tab, whose loader is gated and
 * calls the books. The postings are attached as a section, which the host
 * lists while the plugin is off.
 *
 * The watcher, `erpnext.attention`, reads stored rows only: postings that
 * need attention, postings of a kind that is on waiting more than a day, a
 * kind on with an untested connection, and the last run stopped by the
 * books or the mapping. The host runs it only while ERPNext is on.
 *
 * Nothing carries `agent: "read"`: no ERPNext view or watcher is on the
 * assistant read list (src/lib/gui/assistant-reads.ts), decided with the
 * pages' pull request.
 *
 * Actions, all human only and `targeted: false`:
 *   - `erpnext.save-connection` (PUT …/connection): write, no confirmation,
 *     repeat "unsafe" (any save that passes a secret makes the connection
 *     unverified, the same secret included, 20261214100000), `startsFrom:
 *     "any"`: the person types every value, and the setup page's prefill of
 *     the address, company and key only saves retyping; the secret is never
 *     prefilled, so a save without one keeps the connection tested.
 *   - `erpnext.test-connection` (POST …/test): write (it records whether
 *     the connection is verified, and calls the books read only), no
 *     confirmation, repeat "unsafe" (every test calls the books again and
 *     may record a different result), `startsFrom: "any"`.
 *   - `erpnext.save-mapping` (PUT …/mapping): write, no confirmation,
 *     repeat "safe" (the same mapping again changes nothing,
 *     20261214120000), `startsFrom: "view"`: a PUT that replaces the whole
 *     mapping, an empty list removing every cost centre, so it starts from
 *     the mapping page's prefill.
 *   - `erpnext.save-selection` (PUT …/selection): write, one confirmation
 *     prepared with the form's values (what the change will record, stop or
 *     backfill), repeat "safe" (the same selection again changes nothing,
 *     fn_erpnext_save_selection), `startsFrom: "view"`: it replaces the
 *     whole selection, a missing cut-over date clearing the saved one.
 *   - `erpnext.retry-posting` (POST …/postings/[postingId]/retry): write,
 *     one prepared confirmation (why the posting stopped and what the job
 *     will do and wait for), repeat "safe" (the second send finds the
 *     posting pending and changes nothing, 20261215110000), target the
 *     posting, `startsFrom: "any"`: its ids are its path, and its prepare
 *     explains it. Offered on a postings row only where the function would
 *     take it (./surface/postings-model.ts).
 * src/lib/gui/__tests__/repeat/erpnext.ts sends each safe action twice.
 *
 * None declares `whilePluginOff`: each route refuses while the plugin is
 * off, as the database functions it calls do.
 */
import type { Contribution } from "@/lib/gui/surface";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import {
  RETRY_POSTING_BODY_VERSION,
  RetryPostingBody,
  SAVE_CONNECTION_BODY_VERSION,
  SAVE_MAPPING_BODY_VERSION,
  SAVE_SELECTION_BODY_VERSION,
  SaveConnectionBody,
  SaveMappingBody,
  SaveSelectionBody,
  TEST_CONNECTION_BODY_VERSION,
  TestConnectionBody,
} from "./schemas";
import { loadAttentionSignals } from "./surface/attention-signals";
import { postingOrganization } from "./surface/entities";
import { ATTENTION_EXAMPLES, MAPPING_EXAMPLES, POSTINGS_EXAMPLES, SETUP_EXAMPLES } from "./surface/examples";
import { loadMapping } from "./surface/mapping";
import { MappingExt, MAPPING_EXT_SCHEMA } from "./surface/mapping-ext";
import { COST_CENTER_PREFIX, MAPPING_KEYS } from "./surface/mapping-model";
import {
  ATTENTION_SIGNAL,
  MAPPING_VIEW,
  POSTING_ENTITY_KIND,
  POSTINGS_VIEW,
  RETRY_POSTING_ACTION,
  SAVE_CONNECTION_ACTION,
  SAVE_MAPPING_ACTION,
  SAVE_SELECTION_ACTION,
  SETUP_VIEW,
  TEST_CONNECTION_ACTION,
} from "./surface/names";
import { loadPostings } from "./surface/postings";
import { POSTINGS_KEYS } from "./surface/postings-model";
import { prepareRetryPosting } from "./surface/prepare-retry";
import { prepareSaveSelection } from "./surface/prepare-selection";
import { loadSetup } from "./surface/setup";
import { SETUP_KEYS, SETUP_TITLE } from "./surface/setup-model";

export { SAVE_CONNECTION_ACTION, SAVE_MAPPING_ACTION, SAVE_SELECTION_ACTION, TEST_CONNECTION_ACTION, RETRY_POSTING_ACTION };

export const ERPNEXT_SURFACE: Contribution = {
  plugin: ERPNEXT_PLUGIN_NAME,
  nav: [
    // After the OpenEMS backend (20) and the payment accounts (40), the other outside systems.
    { id: "erpnext.books", title: SETUP_TITLE, icon: "accounts", group: "configure", order: 50, view: SETUP_VIEW },
  ],
  views: [
    {
      id: SETUP_VIEW,
      kind: "record",
      path: "/organizations/[id]/erpnext",
      params: { id: "organization" },
      entity: "id",
      cost: "db",
      declares: { keys: SETUP_KEYS },
      examples: SETUP_EXAMPLES,
      load: loadSetup,
    },
    {
      id: MAPPING_VIEW,
      kind: "record",
      path: "/organizations/[id]/erpnext/mapping",
      params: { id: "organization" },
      entity: "id",
      attach: { to: { view: SETUP_VIEW }, order: 10, hint: "tab" },
      // It reads the books' lists on every load.
      cost: "vendor",
      // One field per microgrid, `cost_center_<microgrid id>`.
      declares: { keys: MAPPING_KEYS, prefixes: [COST_CENTER_PREFIX] },
      ext: { schema: MAPPING_EXT_SCHEMA, zod: MappingExt },
      examples: MAPPING_EXAMPLES,
      load: loadMapping,
    },
    {
      id: POSTINGS_VIEW,
      kind: "collection",
      path: "/organizations/[id]/erpnext/postings",
      params: { id: "organization" },
      entity: "id",
      attach: { to: { view: SETUP_VIEW }, order: 20, hint: "section" },
      query: ["show", "after"],
      cost: "db",
      declares: { keys: POSTINGS_KEYS },
      examples: POSTINGS_EXAMPLES,
      load: loadPostings,
    },
  ],
  actions: [
    {
      ...SAVE_CONNECTION_ACTION,
      target: "organization",
      input: SaveConnectionBody,
      inputVersion: SAVE_CONNECTION_BODY_VERSION,
      method: "PUT",
      path: "/api/organizations/[id]/erpnext/connection",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...TEST_CONNECTION_ACTION,
      target: "organization",
      input: TestConnectionBody,
      inputVersion: TEST_CONNECTION_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/erpnext/test",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...SAVE_MAPPING_ACTION,
      target: "organization",
      input: SaveMappingBody,
      inputVersion: SAVE_MAPPING_BODY_VERSION,
      method: "PUT",
      path: "/api/organizations/[id]/erpnext/mapping",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      // Its form starts at the stored mapping, which the mapping page supplies.
      startsFrom: "view",
    },
    {
      ...SAVE_SELECTION_ACTION,
      target: "organization",
      input: SaveSelectionBody,
      inputVersion: SAVE_SELECTION_BODY_VERSION,
      method: "PUT",
      path: "/api/organizations/[id]/erpnext/selection",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "confirm",
      prepare: prepareSaveSelection,
      prepareWithValues: true,
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      // Its form starts at the stored selection, which the setup page supplies.
      startsFrom: "view",
    },
    {
      ...RETRY_POSTING_ACTION,
      target: POSTING_ENTITY_KIND,
      input: RetryPostingBody,
      inputVersion: RETRY_POSTING_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/erpnext/postings/[postingId]/retry",
      bind: { path: { id: "organization", postingId: POSTING_ENTITY_KIND } },
      risk: "write",
      confirm: "confirm",
      prepare: prepareRetryPosting,
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
  ],
  signals: [{ id: ATTENTION_SIGNAL, load: loadAttentionSignals, examples: ATTENTION_EXAMPLES }],
  entities: [{ kind: POSTING_ENTITY_KIND, organizationOf: postingOrganization }],
};
