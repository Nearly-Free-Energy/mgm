import "server-only";

/**
 * What the two investigation views' examples share: the example organization,
 * microgrid and clock, the investigations and records they are built from,
 * and the step from a loader's model to the one a GUI receives, with the
 * gate's copy while the plugin is off. Built at import the way the loaders
 * build them, with a fixed clock. Fixtures, not data: no id, zone or figure
 * here belongs to a real site.
 */
import type { ActionRef, Id, ModelBase, ViewKind } from "@/lib/gui/contract";
import type { ActionLink } from "@/lib/gui/surface";
import { OPERATIONS_DISABLED_MESSAGE } from "../errors";
import type { SiteDayResult } from "../site-day-result";
import type { Investigation } from "../types";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "./evidence-examples";
import {
  ASSIST_INVESTIGATION_ACTION,
  CANCEL_INVESTIGATION_ACTION,
  CONTINUE_INVESTIGATION_ACTION,
  START_INVESTIGATION_ACTION,
} from "./names";
import { evidenceShown, type EvidenceShown } from "./investigation-model";

export const EXAMPLE_ORG = "00000000-0000-4000-8000-0000000000a0";
export const EXAMPLE_MICROGRID = { id: "00000000-0000-4000-8000-0000000000a1", name: "Example site" };
export const EXAMPLE_TZ = "Africa/Kampala";
/** The examples' "now": 25 November 2026 in Kampala, so the start form begins at the 24th. */
export const EXAMPLE_NOW = new Date("2026-11-25T09:00:00+03:00");
export const EXAMPLE_START_DATE = "2026-11-24";

const op = (n: number) => `00000000-0000-4000-8000-0000000000c${n}`;
const ev = (n: number) => `00000000-0000-4000-8000-0000000000e${n}`;

export const investigation = (n: number, over: Partial<Investigation> = {}): Investigation => ({
  id: op(n),
  microgridId: EXAMPLE_MICROGRID.id,
  organizationId: EXAMPLE_ORG,
  windowDate: "2026-11-20",
  windowTz: EXAMPLE_TZ,
  windowZone: "microgrid",
  status: "running",
  failureCode: null,
  result: null,
  resultSize: null,
  createdAt: "2026-11-21T08:30:00Z",
  endedAt: null,
  ...over,
});

/**
 * A stored record as the view shows it, built the way the loader builds one
 * (evidenceShown): a read shaped like the evidence document's example, a
 * refused read for `refusal`, or, with `readable: false`, content that does
 * not parse.
 */
export const record = (
  n: number,
  over: { outcome?: EvidenceShown["outcome"]; size?: number; readable?: boolean; refusal?: string; zone?: "microgrid" | "fallback" } = {}
): EvidenceShown =>
  evidenceShown({
    id: ev(n),
    attemptKey: "00000000-0000-4000-8000-0000000000aa",
    schemaName: "site-day-evidence/1",
    outcome: over.outcome ?? "read",
    size: over.size ?? 41_286,
    capturedAt: "2026-11-21T08:30:04Z",
    snapshot:
      over.readable === false
        ? null
        : over.refusal !== undefined
          ? exampleRefusedSnapshot(over.refusal)
          : exampleReadSnapshot(over.zone === "fallback" ? { tz: "UTC", zone: "fallback" } : {}),
  });

/** A result shaped like docs/investigation-evidence.md § 5's first example: findings, causes and what limits the answer. */
export const ESCALATION_RESULT = (evidenceId: string): SiteDayResult => ({
  schema: "site-day-result/1",
  outcome: "escalation",
  escalateTo: "field_technician",
  findings: [
    { cat: "dark_low_battery", cites: [`${evidenceId}#/items/dark_lowbat`] },
    { cat: "no_data", cites: [`${evidenceId}#/items/no_data`] },
    { cat: "meter_backwards", cites: [`${evidenceId}#/items/meter_outcomes/00000000-0000-4000-8000-0000000000d2`] },
    { cat: "meter_no_reading", cites: [`${evidenceId}#/items/meter_outcomes/00000000-0000-4000-8000-0000000000d3`] },
  ],
  hypotheses: [
    {
      code: "gateway_or_link_down",
      finding: 1,
      supports: [`${evidenceId}#/items/no_data/ruledOut/0`],
      against: [],
      confirmBy: "provider_history",
    },
    {
      code: "meter_counter_reset_or_replaced",
      finding: 2,
      supports: [`${evidenceId}#/items/meter_readings/00000000-0000-4000-8000-0000000000d2`],
      against: [],
      confirmBy: "field_check",
    },
    {
      code: "meter_comms_loss",
      finding: 3,
      supports: [`${evidenceId}#/items/meter_readings/00000000-0000-4000-8000-0000000000d1/end`],
      against: [`${evidenceId}#/items/no_data`],
      confirmBy: "field_check",
    },
  ],
  unavailable: [{ cites: [`${evidenceId}#/items/m_unreadable`] }],
});

/** A day that only needed a word about the battery. */
export const ANSWERED_RESULT = (evidenceId: string): SiteDayResult => ({
  schema: "site-day-result/1",
  outcome: "answered",
  escalateTo: null,
  findings: [{ cat: "dark_low_battery", cites: [`${evidenceId}#/items/dark_lowbat`] }],
  hypotheses: [],
  unavailable: [],
});

/** A day with nothing to explain. */
export const QUIET_RESULT: SiteDayResult = {
  schema: "site-day-result/1",
  outcome: "answered",
  escalateTo: null,
  findings: [],
  hypotheses: [],
  unavailable: [],
};

/** What a refused read comes to: the refusal itself, and what it leaves unanswered. */
export const REFUSED_RESULT = (evidenceId: string): SiteDayResult => ({
  schema: "site-day-result/1",
  outcome: "evidence_limited",
  escalateTo: null,
  findings: [{ cat: "refusal", cites: [`${evidenceId}#/items/read`] }],
  hypotheses: [],
  unavailable: [{ cites: [`${evidenceId}#/items/read`] }],
});

export const IDS = { op, ev };

const TITLES: Record<string, string> = {
  [START_INVESTIGATION_ACTION.id]: START_INVESTIGATION_ACTION.title,
  [CONTINUE_INVESTIGATION_ACTION.id]: CONTINUE_INVESTIGATION_ACTION.title,
  [CANCEL_INVESTIGATION_ACTION.id]: CANCEL_INVESTIGATION_ACTION.title,
  [ASSIST_INVESTIGATION_ACTION.id]: ASSIST_INVESTIGATION_ACTION.title,
};

/** A loader's action link as the host resolves it for a person: labelled, enabled unless the plugin is off. */
export const resolveLink =
  (disabled: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? TITLES[link.action],
    ...(disabled ? { enabled: false, reason: OPERATIONS_DISABLED_MESSAGE } : { enabled: true }),
  });

/** The fields the host fills on every model, shared by both views. */
export function hostFields<K extends ViewKind>(
  view: Id,
  kind: K,
  loaded: { links?: ModelBase<K, ActionLink, unknown>["links"]; notice?: ModelBase<K, ActionLink, unknown>["notice"] },
  disabled: boolean
) {
  return {
    type: "view" as const,
    view,
    kind,
    org: EXAMPLE_ORG,
    trail: [{ label: EXAMPLE_MICROGRID.name, href: `/microgrids/${EXAMPLE_MICROGRID.id}` as const }],
    links: loaded.links ?? [],
    attached: [] as [],
    // The gate's notice, then the view's own, as shownNotice in src/lib/gui/host/server/view.ts joins them.
    ...(disabled
      ? { notice: { tone: "warning" as const, text: loaded.notice ? `${OPERATIONS_DISABLED_MESSAGE} ${loaded.notice.text}` : OPERATIONS_DISABLED_MESSAGE } }
      : {}),
  };
}
