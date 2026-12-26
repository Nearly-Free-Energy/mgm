import "server-only";

/**
 * Examples of the site checks plugin's two views (./views-model.ts), so every
 * GUI can be tested against them: a microgrid's runs, in progress and
 * submitted, the empty state that owns Start a run, and one run of each
 * state, each again while the plugin is off, when the host shows the gate's
 * notice and disables the actions. Built at import the way the loaders build
 * them. Fixtures, not data: no id, name or figure here belongs to a real site.
 */
import type { ActionRef, Id, ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel } from "@/lib/gui/surface";
import { RECORD_RESULT_ACTION, START_RUN_ACTION, SUBMIT_RUN_ACTION } from "./names";
import { SITE_CHECKS_DISABLED_MESSAGE } from "./refusals";
import {
  buildRunModel,
  buildRunsModel,
  RUN_VIEW,
  RUNS_VIEW,
  type LineShown,
  type RunShown,
  type StatusCounts,
} from "./views-model";

const fmt = createFmt({ locale: "en-GB" });

export const EXAMPLE_ORG = "00000000-0000-4000-8000-0000000005a0";
export const EXAMPLE_MICROGRID = { id: "00000000-0000-4000-8000-0000000005a1", name: "Example site" };
const TZ = "Africa/Kampala";
const run = (n: number) => `00000000-0000-4000-8000-0000000005b${n}`;
const result = (n: number) => `00000000-0000-4000-8000-0000000005c${n}`;

const counts = (c: Partial<StatusCounts>): StatusCounts => ({
  open: 0,
  meets: 0,
  fails: 0,
  clarify: 0,
  not_applicable: 0,
  monitoring: 0,
  ...c,
});

const IN_PROGRESS: RunShown = {
  id: run(1),
  title: "Before commissioning",
  status: "in_progress",
  startedAt: "2026-12-18T07:40:00Z",
  submittedAt: null,
  checklist: "Site preparation",
  version: "1.0",
  lines: 4,
  counts: counts({ meets: 2, fails: 1, open: 1 }),
};

const SUBMITTED: RunShown = {
  id: run(2),
  title: null,
  status: "submitted",
  startedAt: "2026-12-01T06:10:00Z",
  submittedAt: "2026-12-01T11:55:00Z",
  checklist: "Site preparation",
  version: "1.0",
  lines: 4,
  counts: counts({ meets: 3, not_applicable: 1 }),
};

const line = (n: number, over: Partial<LineShown>): LineShown => ({
  resultId: result(n),
  revision: 0,
  position: n,
  ref: `A.${n}`,
  section: "Earthing",
  title: "Earth electrode resistance",
  what: "Measure the earth electrode's resistance with the test meter.",
  lookFor: "A steady reading within the limit.",
  unit: null,
  min: null,
  max: null,
  status: "open",
  readingValue: null,
  readingUnit: null,
  comment: null,
  photos: 0,
  recordedAt: null,
  ...over,
});

const LINES: LineShown[] = [
  line(1, { unit: "Ω", max: 10, status: "meets", readingValue: 4.2, readingUnit: "Ω", photos: 1, revision: 1, recordedAt: "2026-12-18T08:05:00Z" }),
  line(2, {
    section: "Inverter",
    title: "Inverter mounted on a non-combustible wall",
    status: "fails",
    comment: "Mounted on timber; a fire board is needed.",
    photos: 2,
    revision: 2,
    recordedAt: "2026-12-18T08:20:00Z",
  }),
  line(3, {
    section: "Inverter",
    title: "AC output voltage",
    unit: "V",
    min: 220,
    max: 240,
    status: "meets",
    readingValue: 231,
    readingUnit: "V",
    revision: 1,
    recordedAt: "2026-12-18T08:31:00Z",
  }),
  line(4, { section: "Labels", title: "Isolator labels fitted", what: "", lookFor: "" }),
];

const TITLES: Record<string, string> = {
  [START_RUN_ACTION.id]: START_RUN_ACTION.title,
  [SUBMIT_RUN_ACTION.id]: SUBMIT_RUN_ACTION.title,
  [RECORD_RESULT_ACTION.id]: RECORD_RESULT_ACTION.title,
};

/** A loader's action link as the host resolves it for a person: labelled, enabled unless the plugin is off. */
const resolveLink =
  (disabled: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? TITLES[link.action],
    ...(disabled ? { enabled: false, reason: SITE_CHECKS_DISABLED_MESSAGE } : { enabled: true }),
  });

/** A loaded collection with the fields the host fills, as a GUI receives it; `disabled` as while the plugin is off. */
function asReceived(view: Id, loaded: LoadedModel<"collection">, disabled: boolean): ModelOf<"collection"> {
  const ref = resolveLink(disabled);
  const { empty } = loaded.body;
  return {
    ...loaded,
    type: "view",
    view,
    kind: "collection",
    org: EXAMPLE_ORG,
    // The host fills the entity from the path when a loader gives none.
    entity: loaded.entity ?? { kind: "microgrid", id: EXAMPLE_MICROGRID.id, label: EXAMPLE_MICROGRID.name },
    trail: [{ label: EXAMPLE_MICROGRID.name, href: `/microgrids/${EXAMPLE_MICROGRID.id}` }],
    links: loaded.links ?? [],
    attached: [],
    ...(disabled ? { notice: { tone: "warning" as const, text: SITE_CHECKS_DISABLED_MESSAGE } } : {}),
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: empty.title, ...(empty.text ? { text: empty.text } : {}), ...(empty.action ? { action: ref(empty.action) } : {}) },
    },
  };
}

const runs = (list: RunShown[]) =>
  buildRunsModel({ microgridId: EXAMPLE_MICROGRID.id, timezone: TZ, runs: list, total: list.length, fmt });

export const RUNS_EXAMPLES: readonly ModelOf<"collection">[] = [
  asReceived(RUNS_VIEW, runs([IN_PROGRESS, SUBMITTED]), false),
  asReceived(RUNS_VIEW, runs([]), false),
  asReceived(RUNS_VIEW, runs([IN_PROGRESS, SUBMITTED]), true),
];

const runModel = (r: RunShown, lines: LineShown[]) =>
  buildRunModel({ timezone: TZ, run: r, lines, fmt });

export const RUN_EXAMPLES: readonly ModelOf<"collection">[] = [
  asReceived(RUN_VIEW, runModel(IN_PROGRESS, LINES), false),
  asReceived(
    RUN_VIEW,
    runModel(
      SUBMITTED,
      LINES.map((l) => (l.status === "open" ? { ...l, status: "not_applicable" as const, revision: 1, recordedAt: "2026-12-01T11:50:00Z" } : l.status === "fails" ? { ...l, status: "meets" as const, revision: 3, comment: null } : l)),
    ),
    false,
  ),
  asReceived(RUN_VIEW, runModel(IN_PROGRESS, LINES), true),
];
