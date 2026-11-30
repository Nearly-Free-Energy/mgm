import "server-only";

/**
 * Examples of the `operations.investigations` view, so every GUI can be
 * tested against it: a microgrid's investigations of each status (a running
 * one offers Cancel), the empty state that owns the start action, and both
 * again while the plugin is off, when stored investigations are still listed
 * and starting or cancelling is disabled. Built at import the way the loader
 * builds them, with a fixed clock.
 */
import type { ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { LoadedModel } from "@/lib/gui/surface";
import { buildInvestigationsModel } from "./investigations-model";
import {
  ANSWERED_RESULT,
  ESCALATION_RESULT,
  EXAMPLE_MICROGRID,
  EXAMPLE_START_DATE,
  IDS,
  hostFields,
  investigation,
  resolveLink,
} from "./examples";
import { INVESTIGATIONS_VIEW } from "./names";

const fmt = createFmt({ locale: "en-GB" });
const { ev } = IDS;

/** The models as the loader returns them, before the host fills its fields. */
export const INVESTIGATIONS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  buildInvestigationsModel({
    microgridId: EXAMPLE_MICROGRID.id,
    startDate: EXAMPLE_START_DATE,
    fmt,
    investigations: [
      investigation(5, { windowDate: "2026-11-24", createdAt: "2026-11-25T05:10:00Z" }),
      investigation(1, {
        windowDate: "2026-11-20",
        status: "completed",
        result: ESCALATION_RESULT(ev(1)),
        endedAt: "2026-11-21T08:30:09Z",
      }),
      investigation(2, {
        windowDate: "2026-11-19",
        status: "completed",
        result: ANSWERED_RESULT(ev(2)),
        endedAt: "2026-11-20T08:30:09Z",
        createdAt: "2026-11-20T08:30:00Z",
      }),
      investigation(6, {
        windowDate: "2026-11-18",
        status: "failed",
        failureCode: "access_refused",
        endedAt: "2026-11-19T07:00:02Z",
        createdAt: "2026-11-19T07:00:00Z",
      }),
      investigation(7, {
        windowDate: "2026-11-17",
        status: "cancelled",
        endedAt: "2026-11-18T07:00:02Z",
        createdAt: "2026-11-18T07:00:00Z",
      }),
    ],
  }),
  buildInvestigationsModel({ microgridId: EXAMPLE_MICROGRID.id, startDate: EXAMPLE_START_DATE, fmt, investigations: [] }),
];

/** A loaded model with the fields the host fills, as a GUI receives it; `disabled` as while the plugin is off. */
function asReceived(loaded: LoadedModel<"collection">, disabled = false): ModelOf<"collection"> {
  const ref = resolveLink(disabled);
  const { empty } = loaded.body;
  return {
    ...loaded,
    ...hostFields(INVESTIGATIONS_VIEW, "collection", loaded, disabled),
    // The host fills the entity from the path when a loader gives none.
    entity: { kind: "microgrid", id: EXAMPLE_MICROGRID.id, label: EXAMPLE_MICROGRID.name },
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: empty.title, ...(empty.text ? { text: empty.text } : {}), ...(empty.action ? { action: ref(empty.action) } : {}) },
    },
  };
}

export const INVESTIGATIONS_EXAMPLES: readonly ModelOf<"collection">[] = [
  asReceived(INVESTIGATIONS_LOADED_EXAMPLES[0]),
  asReceived(INVESTIGATIONS_LOADED_EXAMPLES[1]),
  asReceived(INVESTIGATIONS_LOADED_EXAMPLES[0], true),
  asReceived(INVESTIGATIONS_LOADED_EXAMPLES[1], true),
];
