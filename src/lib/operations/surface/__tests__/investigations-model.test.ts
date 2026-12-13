/**
 * The investigations list's model (#133 A2-13): a microgrid's investigations,
 * newest first as given, with what each came to, Cancel only while one runs,
 * and the start action beginning at the day the loader passes.
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import { OPERATIONS_SURFACE } from "../../surface";
import type { Investigation } from "../../types";
import { buildInvestigationsModel } from "../investigations-model";
import { ANSWERED_RESULT, ESCALATION_RESULT, investigation as example, IDS } from "../examples";

const fmt = createFmt({ locale: "en-GB" });
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigations")!;
const MICROGRID = "00000000-0000-4000-8000-0000000000a1";

const list = (investigations: Investigation[], startDate = "2026-11-24") =>
  buildInvestigationsModel({ microgridId: MICROGRID, investigations, startDate, fmt });

describe("the investigations list's model", () => {
  const running = example(1, { windowDate: "2026-11-24" });
  const escalated = example(2, { windowDate: "2026-11-20", status: "completed", result: ESCALATION_RESULT(IDS.ev(2)) });
  const answered = example(3, { windowDate: "2026-11-19", status: "completed", result: ANSWERED_RESULT(IDS.ev(3)) });
  const refused = example(4, { windowDate: "2026-11-18", status: "failed", failureCode: "access_refused" });
  const cancelled = example(5, { windowDate: "2026-11-17", status: "cancelled" });
  const unreadable = example(6, { windowDate: "2026-11-16", status: "completed", result: { schema: "nope" } });

  it("lists each investigation in the order given, with its status and what it came to", () => {
    const m = list([running, escalated, answered, refused, cancelled, unreadable]);
    expect(m.body.rows.map((r) => r.id)).toEqual([running, escalated, answered, refused, cancelled, unreadable].map((i) => i.id));
    const cells = m.body.rows.map((r) => [r.cells.status.text, r.cells.outcome.text]);
    expect(cells).toEqual([
      ["Running", "—"],
      ["Completed", "Escalation"],
      ["Completed", "Answered"],
      ["Failed", "Access refused"],
      ["Cancelled", "—"],
      // A stored result that does not parse is not served.
      ["Completed", "—"],
    ]);
    expect(m.body.rows[0].href).toBe(`/microgrids/${MICROGRID}/investigations/${running.id}`);
    expect(m.body.rows[0].entity).toMatchObject({ kind: OPERATION_ENTITY_KIND, id: running.id });
    expect(strictParseModel(VIEW, m).ok).toBe(true);
  });

  it("offers Continue and Cancel on a running investigation only", () => {
    const m = list([running, escalated, refused, cancelled]);
    expect(m.body.rows.map((r) => r.actions.length)).toEqual([2, 0, 0, 0]);
    expect(m.body.rows[0].actions).toEqual([
      { action: "operations.continue-investigation", params: { id: MICROGRID, operationId: running.id } },
      { action: "operations.cancel-investigation", params: { id: MICROGRID, operationId: running.id } },
    ]);
  });

  it("offers starting an investigation at the day given, which the empty state owns at zero", () => {
    const m = list([], "2026-11-24");
    expect(m.actions).toEqual([
      { action: "operations.start-investigation", params: { id: MICROGRID }, prefill: { date: "2026-11-24" } },
    ]);
    expect(m.body.rows).toEqual([]);
    expect(m.body.empty.action).toEqual(m.actions[0]);
    expect(strictParseModel(VIEW, m).ok).toBe(true);
    // With rows the same action is the page's, and the empty state is not shown by the kit.
    expect(list([running]).actions).toHaveLength(1);
  });

  it("shows times in the investigation's window zone, and in UTC for one this installation cannot format", () => {
    const m = list([example(7, { createdAt: "2026-11-25T22:30:00Z" }), example(8, { createdAt: "2026-11-25T22:30:00Z", windowTz: "Mars/Olympus" })]);
    expect(m.body.rows[0].cells.started).toMatchObject({ t: "datetime", tz: "Africa/Kampala" });
    expect(m.body.rows[1].cells.started).toMatchObject({ t: "datetime", tz: "UTC" });
  });
});
