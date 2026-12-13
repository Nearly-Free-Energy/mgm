/**
 * investigations-model.ts — a microgrid's investigations, newest first, as a
 * `collection` view model (`operations.investigations`, #133 A2-13).
 *
 * Pure: no server-only import, no clock, no I/O. A row is one investigation:
 * its day, its status, what it came to (the result's outcome, or why it
 * failed) and when it started, leading to its own page, with Continue and Cancel while it
 * runs. The one action the list offers is starting an investigation, which
 * starts at yesterday in the microgrid's zone, the last whole day. It shows
 * what is stored and nothing live, as the investigation view does
 * (./investigation-model.ts).
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import { isSupportedTimezone } from "@/lib/validation/timezone";
import { siteDayResultSchema } from "../site-day-result";
import type { Investigation } from "../types";
import {
  CANCEL_INVESTIGATION_ACTION,
  CONTINUE_INVESTIGATION_ACTION,
  START_INVESTIGATION_ACTION,
  investigationHref,
} from "./names";

/** Every cell key the view emits. */
export const INVESTIGATIONS_KEYS = ["day", "status", "outcome", "started"] as const;

export const INVESTIGATIONS_TITLE = "Investigations";

/**
 * At most this many, newest first: the capability's own cap on a list
 * (LIST_LIMIT_MAX in ../reader.ts), under the host's row cap (MODEL_CAPS.rows).
 * A microgrid with more shows its newest; if that matters, page with `next`.
 */
export const INVESTIGATIONS_LIMIT = 200;

type Row = LoadedModel<"collection">["body"]["rows"][number];

const zoneOf = (tz: string) => (isSupportedTimezone(tz) ? tz : "UTC");

/** What an investigation came to, as a Value: its result's outcome, why it failed, or nothing yet. */
function cameTo(inv: Investigation, fmt: Fmt) {
  if (inv.status === "failed" && inv.failureCode !== null) return fmt.status("investigationFailure", inv.failureCode);
  if (inv.status === "completed") {
    const parsed = siteDayResultSchema.safeParse(inv.result);
    // A stored result that does not parse is not served, as in the investigation view.
    return parsed.success ? fmt.status("investigationOutcome", parsed.data.outcome) : fmt.empty();
  }
  return fmt.empty();
}

export function buildInvestigationsModel({
  microgridId,
  investigations,
  startDate,
  fmt,
}: {
  microgridId: string;
  /** Newest first, as the capability lists them. */
  investigations: readonly Investigation[];
  /** The start form's day: yesterday in the microgrid's zone. */
  startDate: string;
  fmt: Fmt;
}): LoadedModel<"collection"> {
  // The host checks the prefill against StartInvestigationBody's fields; the
  // route and the database check that the day has ended in the zone.
  const start = { action: START_INVESTIGATION_ACTION.id, params: { id: microgridId }, prefill: { date: startDate } };
  const rows: Row[] = investigations.map((inv) => {
    const day = fmt.date(inv.windowDate);
    return {
      id: inv.id,
      entity: { kind: OPERATION_ENTITY_KIND, id: inv.id, label: `Investigation of ${day.text}` },
      href: investigationHref(microgridId, inv.id),
      cells: {
        day,
        status: fmt.status("investigationStatus", inv.status),
        outcome: cameTo(inv, fmt),
        started: fmt.datetime(inv.createdAt, zoneOf(inv.windowTz)),
      },
      actions:
        inv.status === "running"
          ? [
              { action: CONTINUE_INVESTIGATION_ACTION.id, params: { id: microgridId, operationId: inv.id } },
              { action: CANCEL_INVESTIGATION_ACTION.id, params: { id: microgridId, operationId: inv.id } },
            ]
          : [],
    };
  });
  return {
    title: INVESTIGATIONS_TITLE,
    actions: [start],
    body: {
      columns: [
        { key: "day", label: "Day", type: "date", priority: 1 },
        { key: "status", label: "Status", type: "status", priority: 1 },
        { key: "outcome", label: "Outcome", type: "status", priority: 1 },
        { key: "started", label: "Started", type: "datetime", priority: 2 },
      ],
      rows,
      empty: {
        title: "Investigate the first day",
        text: "An investigation reads one finished day of this microgrid from its metering source, keeps what it read, and answers from it with a pointer to the figures behind every finding.",
        action: start,
      },
    },
  };
}
