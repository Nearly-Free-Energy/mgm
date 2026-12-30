import "server-only";

/**
 * What the site checks plugin contributes to GUIs (src/lib/gui/surface.ts;
 * RFC #525): a navigation entry to its microgrid page, its five write
 * routes as actions (RFC #259 § 3), and its two entity kinds, so a path or
 * an action can name a run (`checks.run`) or a result (`checks.result`) and
 * the host resolves it to its organization.
 *
 * Its pages are page.tsx pages under microgrids/[id]/: the run page is a
 * phone form that saves each line as it changes and shrinks photos in the
 * browser before it sends them, which the kit's form does not draw. So the
 * navigation entry is `legacy: true`, and a browser is served those pages.
 *
 * It also contributes two views at the same paths (#525, ./views-model.ts),
 * which the host serves to GET /api/gui/view and so to `mgm view`: a
 * microgrid's runs (`checks.runs`) and one run, line by line (`checks.run`).
 * Their catalog pages keep their page.tsx (no `servedBy`), so a browser
 * still gets the pages and the views are reached by their paths. Neither is
 * attached to the microgrid, whose tab is the page's. They carry no photo,
 * photo link or storage path (ADR-013 decision 7) and no person, and a
 * run's title and a line's comment and revision only in their exts. Both are marked
 * `agent: "read"` with their entries in src/lib/gui/assistant-reads.ts,
 * which withhold those three and set `agentClient`: an assistant reads
 * them, an agent client only while the assistant and Site checks are both
 * on for the organization (20261221120000's RESTRICTIVE policies, and
 * dispatchView refuses an agent client a view whose plugin is off).
 *
 * Every action is `humanOnly` and `targeted: false`: no other plugin's view
 * is the place to record a site's checks, and each starts from this
 * plugin's own pages. The catalog serves them to other clients, such as the
 * CLI, which may start each by id (`startsFrom: "any"`): none needs a
 * view's prefill (recording a line sends the whole result, and a file
 * action's file is its only input). Record a line started from the run's
 * view does get one: the line's revision, so a save over a newer change is
 * refused (#531). Started by id it has none, and `revision` is optional.
 *
 * `repeat`: recording a line and submitting a run are "safe": a second
 * identical send finds the result or the run as it is and writes nothing
 * (fn_site_checks_record, fn_site_checks_submit_run, 20261221100000), as
 * src/lib/gui/__tests__/repeat/site-checks.ts sends them to show. Importing
 * is "unsafe" only in that its first send makes rows; a second send of the
 * same file is refused, 409 site_checks_version_exists. Starting a run and
 * adding a photo are "unsafe": each send makes another.
 */
import type { Contribution, InstallationRequest } from "@/lib/gui/surface";
import { SITE_CHECKS_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { CHECKLIST_FILE, PHOTO_FILE } from "./files";
import { RUN_EXAMPLES, RUNS_EXAMPLES } from "./views-examples";
import { loadRunsView, loadRunView } from "./views";
import { RUN_EXT_SCHEMA, RUN_KEYS, RUN_VIEW, RunExt, RUNS_EXT_SCHEMA, RUNS_KEYS, RUNS_VIEW, RunsExt } from "./views-model";
import {
  ADD_PHOTO_ACTION,
  IMPORT_CHECKLIST_ACTION,
  RECORD_RESULT_ACTION,
  RESULT_ENTITY_KIND,
  RUN_ENTITY_KIND,
  START_RUN_ACTION,
  SUBMIT_RUN_ACTION,
} from "./names";
import {
  ADD_PHOTO_BODY_VERSION,
  AddPhotoBody,
  IMPORT_CHECKLIST_BODY_VERSION,
  ImportChecklistBody,
  RECORD_RESULT_BODY_VERSION,
  RecordResultBody,
  START_RUN_BODY_VERSION,
  StartRunBody,
  SUBMIT_RUN_BODY_VERSION,
  SubmitRunBody,
} from "./schemas";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A run's organization, read with the person's own client under the runs'
 * staff read policy, so a run the caller cannot see, or an id that is not
 * one, resolves to nothing.
 */
export async function runOrganization(req: InstallationRequest, runId: string): Promise<string | null> {
  if (!UUID_RE.test(runId)) return null;
  const { data, error } = await req.supabase.from("check_runs").select("org_id").eq("id", runId).maybeSingle<{ org_id: string }>();
  if (error) throw new Error("site checks: the run could not be read");
  return data?.org_id ?? null;
}

/** A result's organization, read as runOrganization reads a run's. */
export async function resultOrganization(req: InstallationRequest, resultId: string): Promise<string | null> {
  if (!UUID_RE.test(resultId)) return null;
  const { data, error } = await req.supabase.from("check_results").select("org_id").eq("id", resultId).maybeSingle<{ org_id: string }>();
  if (error) throw new Error("site checks: the result could not be read");
  return data?.org_id ?? null;
}

export const SITE_CHECKS_SURFACE: Contribution = {
  plugin: SITE_CHECKS_PLUGIN_NAME,
  nav: [
    // After Operations (10) and the other operate entries of a microgrid; a page.tsx page.
    {
      id: "checks.runs",
      title: "Site checks",
      icon: "readings",
      group: "operate",
      order: 70,
      href: "/microgrids/[id]/checks",
      needs: ["microgrid"],
      legacy: true,
    },
  ],
  views: [
    {
      // The page.tsx page at this path is what a browser gets; GET /api/gui/view serves this.
      id: RUNS_VIEW,
      kind: "collection",
      path: "/microgrids/[id]/checks",
      params: { id: "microgrid" },
      entity: "id",
      cost: "db",
      agent: "read",
      declares: { keys: RUNS_KEYS },
      // Each run's title, by its id: kept out of the cells (./views-model.ts).
      ext: { schema: RUNS_EXT_SCHEMA, zod: RunsExt },
      examples: RUNS_EXAMPLES,
      load: loadRunsView,
    },
    {
      id: RUN_VIEW,
      kind: "collection",
      path: "/microgrids/[id]/checks/[runId]",
      params: { id: "microgrid", runId: RUN_ENTITY_KIND },
      entity: "runId",
      cost: "db",
      agent: "read",
      declares: { keys: RUN_KEYS },
      // The run's title and each line's comment and revision, by its ref: kept out of the cells (./views-model.ts).
      ext: { schema: RUN_EXT_SCHEMA, zod: RunExt },
      examples: RUN_EXAMPLES,
      load: loadRunView,
    },
  ],
  actions: [
    {
      ...IMPORT_CHECKLIST_ACTION,
      target: "organization",
      input: ImportChecklistBody,
      inputVersion: IMPORT_CHECKLIST_BODY_VERSION,
      file: CHECKLIST_FILE,
      method: "POST",
      path: "/api/checks/organizations/[id]/checklists",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      // The file is its only input.
      startsFrom: "any",
    },
    {
      ...START_RUN_ACTION,
      target: "microgrid",
      input: StartRunBody,
      inputVersion: START_RUN_BODY_VERSION,
      method: "POST",
      path: "/api/checks/microgrids/[id]/runs",
      bind: { path: { id: "microgrid" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...RECORD_RESULT_ACTION,
      target: RESULT_ENTITY_KIND,
      input: RecordResultBody,
      inputVersion: RECORD_RESULT_BODY_VERSION,
      method: "PUT",
      path: "/api/checks/results/[resultId]",
      bind: { path: { resultId: RESULT_ENTITY_KIND } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...ADD_PHOTO_ACTION,
      target: RESULT_ENTITY_KIND,
      input: AddPhotoBody,
      inputVersion: ADD_PHOTO_BODY_VERSION,
      file: PHOTO_FILE,
      method: "POST",
      path: "/api/checks/results/[resultId]/photos",
      bind: { path: { resultId: RESULT_ENTITY_KIND } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
    {
      ...SUBMIT_RUN_ACTION,
      target: RUN_ENTITY_KIND,
      input: SubmitRunBody,
      inputVersion: SUBMIT_RUN_BODY_VERSION,
      method: "POST",
      path: "/api/checks/runs/[runId]/submit",
      bind: { path: { runId: RUN_ENTITY_KIND } },
      risk: "write",
      confirm: "confirm",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "any",
    },
  ],
  entities: [
    { kind: RUN_ENTITY_KIND, organizationOf: runOrganization },
    { kind: RESULT_ENTITY_KIND, organizationOf: resultOrganization },
  ],
};
