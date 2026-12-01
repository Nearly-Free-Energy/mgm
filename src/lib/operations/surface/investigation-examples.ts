import "server-only";

/**
 * Examples of the `operations.investigation` view, so every GUI can be tested
 * against it: a completed investigation that escalates, with findings, causes
 * and what limits the answer; one that is answered with a single finding;
 * one with nothing to explain; one whose read was refused; one still
 * running, which offers Cancel; one that failed because metering refused the
 * person; a cancelled one with a refused record; a stored record that no
 * longer parses; a day read in UTC because the microgrid had no zone saved;
 * and, while the plugin is off, a completed investigation and a running one,
 * under the gate's notice with the running one's Cancel disabled, since
 * stored investigations stay readable then. Built at import the way the
 * loader builds them.
 */
import type { ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { LoadedModel } from "@/lib/gui/surface";
import { buildInvestigationModel } from "./investigation-model";
import {
  ANSWERED_RESULT,
  ESCALATION_RESULT,
  EXAMPLE_MICROGRID,
  QUIET_RESULT,
  REFUSED_RESULT,
  IDS,
  hostFields,
  investigation,
  record,
  resolveLink,
} from "./examples";
import { INVESTIGATION_VIEW } from "./names";

const fmt = createFmt({ locale: "en-GB" });
const { ev } = IDS;
const ended = { endedAt: "2026-11-21T08:30:09Z" } as const;

const build = buildInvestigationModel;

/** The models as the loader returns them, before the host fills its fields. */
export const INVESTIGATION_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  build({
    investigation: investigation(1, { status: "completed", result: ESCALATION_RESULT(ev(1)), resultSize: 1_900, ...ended }),
    evidence: [record(1)],
    fmt,
  }),
  build({
    investigation: investigation(2, { status: "completed", result: ANSWERED_RESULT(ev(2)), resultSize: 300, ...ended }),
    evidence: [record(2)],
    fmt,
  }),
  build({
    investigation: investigation(3, { status: "completed", result: QUIET_RESULT, resultSize: 140, ...ended }),
    evidence: [record(3)],
    fmt,
  }),
  build({
    investigation: investigation(4, { status: "completed", result: REFUSED_RESULT(ev(4)), resultSize: 330, ...ended }),
    evidence: [record(4, { outcome: "refused", size: 612, refusal: "provider_unavailable" })],
    fmt,
  }),
  build({ investigation: investigation(5), evidence: [], fmt }),
  // Running with a record and the assistant on: the assistant may not have been asked, may be running or may have stopped; Ask the assistant, Continue, Cancel.
  build({ investigation: investigation(0, { status: "running" }), evidence: [record(0)], fmt, assistant: true }),
  build({
    investigation: investigation(6, { status: "failed", failureCode: "access_refused", ...ended }),
    evidence: [],
    fmt,
  }),
  build({
    investigation: investigation(7, { status: "cancelled", ...ended }),
    evidence: [record(7, { outcome: "refused", size: 598, refusal: "metering_disabled" })],
    fmt,
  }),
  build({
    investigation: investigation(8, { status: "running" }),
    evidence: [record(8, { readable: false })],
    fmt,
  }),
  build({
    investigation: investigation(9, {
      status: "completed",
      windowTz: "UTC",
      windowZone: "fallback",
      result: ANSWERED_RESULT(ev(9)),
      resultSize: 300,
      ...ended,
    }),
    evidence: [record(9, { zone: "fallback" })],
    fmt,
  }),
];

/** Each loaded model with the fields the host fills, as a GUI receives it; `disabled` as while the plugin is off. */
function asReceived(loaded: LoadedModel<"record">, disabled = false): ModelOf<"record"> {
  const ref = resolveLink(disabled);
  return {
    ...loaded,
    ...hostFields(INVESTIGATION_VIEW, "record", loaded, disabled),
    actions: loaded.actions.map(ref),
    entity: loaded.entity ?? { kind: "microgrid", id: EXAMPLE_MICROGRID.id, label: EXAMPLE_MICROGRID.name },
  };
}

export const INVESTIGATION_EXAMPLES: readonly ModelOf<"record">[] = [
  ...INVESTIGATION_LOADED_EXAMPLES.map((loaded) => asReceived(loaded)),
  // A completed investigation read while the plugin is off, and a running one, whose Cancel is disabled.
  asReceived(INVESTIGATION_LOADED_EXAMPLES[0], true),
  asReceived(INVESTIGATION_LOADED_EXAMPLES[4], true),
];
