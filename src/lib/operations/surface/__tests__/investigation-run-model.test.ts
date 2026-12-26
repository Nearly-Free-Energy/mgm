/**
 * The assistant-run view's model (#133 A3-10), one state at a time: no run
 * (with room under the cap and with it spent), in progress, a stale
 * reservation read as expired, completed, stopped at a limit, an error, the
 * investigation ending in flight, and the result's source. The view shows
 * closed codes and numbers only: no model prose is stored (ADR-009), so none
 * is shown.
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { Value } from "@/lib/gui/contract";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import { OPERATIONS_SURFACE } from "../../surface";
import { ASSISTANT_RUN_CAP } from "../../assistant-run";
import {
  COMPLETED_RUN_STATUS_WORDS,
  NO_RUN_ASSISTANT_OFF_NEXT_STEP,
  NO_RUN_NEXT_STEP,
  NO_RUN_WORDS,
  RESULT_SOURCE_NOTES,
  RESULT_SOURCE_WORDS,
  RUN_CAP_SPENT_WORDS,
  RUN_ENDED_WHILE_WORKING_WORDS,
  RUN_FIGURES_NOT_RECORDED_WORDS,
  RUN_NEXT_STEP,
  RUN_STATUS_WORDS,
  RUN_STOP_WORDS,
  UNKNOWN_RUN_STATUS_WORDS,
  UNKNOWN_RUN_STOP_WORDS,
} from "../../copy";
import type { AssistantRunHistory, AssistantRunRecord } from "../../types";
import { ANSWERED_RESULT, EXAMPLE_NOW, IDS, investigation } from "../examples";
import { INVESTIGATION_RUN_EXAMPLES, INVESTIGATION_RUN_LOADED_EXAMPLES } from "../investigation-run-examples";
import { buildInvestigationRunModel, INVESTIGATION_RUN_KEYS, RUN_TITLE } from "../investigation-run-model";
import { run } from "../investigation-run-examples";

const fmt = createFmt({ locale: "en-GB" });
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigation-run")!;
const NOW = EXAMPLE_NOW.getTime();
const ended = { endedAt: "2026-11-21T08:30:09Z" } as const;

const textOf = (value: Value | undefined): string => (value && "text" in value ? value.text : "");
const build = (history: AssistantRunHistory, nowMs = NOW, assistant = true) =>
  buildInvestigationRunModel({ history, assistant, nowMs, fmt });
const fields = (model: ReturnType<typeof build>) => model.body.sections.flatMap((section) => section.fields);
const field = (model: ReturnType<typeof build>, key: string) => fields(model).find((f) => f.key === key);
const keys = (model: ReturnType<typeof build>) => fields(model).map((f) => f.key);
const titles = (model: ReturnType<typeof build>) => model.body.sections.map((s) => s.title);
const FIGURE_KEYS = ["run_steps", "run_tool_calls", "run_usage_in", "run_usage_out", "run_cost", "run_latency"];
const hist = (inv: ReturnType<typeof investigation>, record: AssistantRunRecord | null, startedLast24h = 3): AssistantRunHistory => ({
  investigation: inv,
  run: record,
  startedLast24h,
});

describe("no run", () => {
  it("says the assistant has not been asked and, for a running investigation, how to go on", () => {
    const built = build(hist(investigation(1), null));
    expect(textOf(field(built, "run_note")?.value)).toBe(NO_RUN_WORDS);
    expect(textOf(field(built, "run_next")?.value)).toBe(NO_RUN_NEXT_STEP);
    expect(textOf(field(built, "run_cap")?.value)).toBe(`3 of ${ASSISTANT_RUN_CAP}`);
    expect(titles(built)).toEqual(["Assistant run", "Run limit"]);
    // No run, no figures, no source of a result that does not exist.
    expect(keys(built)).not.toContain("run_status");
    expect(keys(built)).not.toContain("result_source");
  });

  it("says a spent cap is why it cannot be asked, and that Continue stores the standard result", () => {
    const built = build(hist(investigation(1), null, ASSISTANT_RUN_CAP));
    expect(textOf(field(built, "run_next")?.value)).toBe(RUN_CAP_SPENT_WORDS);
    expect(textOf(field(built, "run_cap")?.value)).toBe(`${ASSISTANT_RUN_CAP} of ${ASSISTANT_RUN_CAP}`);
  });

  it("does not tell a person to ask the assistant while it is off, whatever the cap: Continue or cancel", () => {
    for (const startedLast24h of [3, ASSISTANT_RUN_CAP]) {
      const built = build(hist(investigation(1), null, startedLast24h), NOW, false);
      expect(textOf(field(built, "run_next")?.value)).toBe(NO_RUN_ASSISTANT_OFF_NEXT_STEP);
      expect(NO_RUN_ASSISTANT_OFF_NEXT_STEP).not.toMatch(/ask/i);
      expect(textOf(field(built, "run_note")?.value)).toBe(NO_RUN_WORDS);
      expect(textOf(field(built, "run_cap")?.value)).toBe(`${startedLast24h} of ${ASSISTANT_RUN_CAP}`);
    }
    // With the assistant on, the three combinations of the page's offer are each said once.
    expect(textOf(field(build(hist(investigation(1), null, 3), NOW, true), "run_next")?.value)).toBe(NO_RUN_NEXT_STEP);
    expect(textOf(field(build(hist(investigation(1), null, ASSISTANT_RUN_CAP), NOW, true), "run_next")?.value)).toBe(RUN_CAP_SPENT_WORDS);
  });

  it("says nothing of what to do next for an investigation that has ended", () => {
    for (const inv of [investigation(2, { status: "cancelled", ...ended }), investigation(3, { status: "failed", failureCode: "access_refused", ...ended })]) {
      expect(keys(build(hist(inv, null)))).not.toContain("run_next");
      expect(keys(build(hist(inv, null), NOW, false))).not.toContain("run_next");
    }
  });

  it("shows where a result came from when the investigator stored it without a run", () => {
    const inv = investigation(4, { status: "completed", result: ANSWERED_RESULT(IDS.ev(4)), resultSize: 300, ...ended });
    const built = build(hist(inv, null, 0));
    expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.investigator);
    expect(textOf(field(built, "result_source_note")?.value)).toBe(RESULT_SOURCE_NOTES.investigator);
  });
});

describe("a run", () => {
  it("shows the harness, the model configuration, the figures and the times of a completed run, and that an assisted run is recorded for the result", () => {
    const inv = investigation(5, { status: "completed", result: ANSWERED_RESULT(IDS.ev(5)), resultSize: 300, ...ended });
    const built = build(hist(inv, run(5, { inputTokens: 1200, outputTokens: 340, costMicro: 15_250, latencyMs: 2_500 })));
    expect(field(built, "run_status")?.value).toMatchObject({ t: "status", v: "completed", text: "Completed" });
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.completed);
    expect(textOf(field(built, "run_harness")?.value)).toBe("scripted 1");
    expect(textOf(field(built, "run_model")?.value)).toBe("scripted-echo");
    expect(field(built, "run_steps")?.value).toMatchObject({ t: "number", v: 3 });
    expect(field(built, "run_tool_calls")?.value).toMatchObject({ t: "number", v: 2 });
    expect(field(built, "run_usage_in")?.value).toMatchObject({ t: "number", v: 1200 });
    expect(field(built, "run_usage_out")?.value).toMatchObject({ t: "number", v: 340 });
    expect(field(built, "run_cost")?.value).toMatchObject({ t: "number", v: 15_250 });
    expect(field(built, "run_latency")?.value).toMatchObject({ t: "number", v: 2.5, unit: "s" });
    expect(field(built, "run_started")?.value).toMatchObject({ t: "datetime", v: "2026-11-21T08:30:05Z", tz: "Africa/Kampala" });
    expect(field(built, "run_ended")?.value).toMatchObject({ t: "datetime", v: "2026-11-21T08:30:07Z" });
    expect(textOf(field(built, "result_source")?.value)).toBe("An assisted run is recorded for this investigation; form and citations checked");
    expect(textOf(field(built, "result_source_note")?.value)).toBe(RESULT_SOURCE_NOTES.assistant);
    expect(keys(built)).not.toContain("run_next");
    expect(titles(built)).toEqual(["Assistant run", "Source of the result", "Run limit"]);
  });

  it("says in progress for a run younger than the margin, with no end and nothing to do but wait", () => {
    const young = run(6, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(NOW - 9 * 60_000).toISOString() });
    const built = build(hist(investigation(6), young));
    expect(field(built, "run_status")?.value).toMatchObject({ v: "running" });
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.running);
    expect(keys(built)).not.toContain("run_ended");
    expect(keys(built)).not.toContain("run_next");
    // The row holds zeros until the run ends: none is shown as a figure.
    expect(keys(built)).toEqual(expect.not.arrayContaining(FIGURE_KEYS));
    expect(textOf(field(built, "run_figures")?.value)).toBe(RUN_FIGURES_NOT_RECORDED_WORDS);
  });

  it("reads a reservation 10 minutes old or more as expired, whatever the row says, and says what is left to do", () => {
    const stale = run(7, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(NOW - 10 * 60_000).toISOString() });
    const built = build(hist(investigation(7), stale));
    expect(field(built, "run_status")?.value).toMatchObject({ v: "expired", text: "Expired" });
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.expired);
    expect(textOf(field(built, "run_next")?.value)).toBe(RUN_NEXT_STEP);
    // It very likely spent tokens before it died, and the row holds none: no zero is shown as what it spent.
    for (const key of FIGURE_KEYS) expect(keys(built), key).not.toContain(key);
    expect(textOf(field(built, "run_figures")?.value)).toBe(RUN_FIGURES_NOT_RECORDED_WORDS);
    expect(keys(built)).toEqual(expect.arrayContaining(["run_harness", "run_model", "run_started"]));
    // The same row, a minute younger, is in progress.
    expect(field(build(hist(investigation(7), stale), NOW - 60_000), "run_status")?.value).toMatchObject({ v: "running" });
  });

  it("says a budget stop in the closed words of the limit, and offers the way on", () => {
    const built = build(hist(investigation(8), run(8, { status: "stopped_budget", steps: 12, toolCalls: 3, stop: "budget_model_calls" })));
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.stopped_budget);
    expect(textOf(field(built, "run_stop")?.value)).toBe(RUN_STOP_WORDS.budget_model_calls);
    expect(textOf(field(built, "run_next")?.value)).toBe(RUN_NEXT_STEP);
    expect(field(built, "run_steps")?.value).toMatchObject({ v: 12 });
    expect(keys(built)).not.toContain("run_figures");
  });

  it("shows the figures of every run that reported an end, and the line about unrecorded ones for none of them", () => {
    for (const status of ["completed", "stopped_budget", "stopped_cancel", "error"] as const) {
      const built = build(hist(investigation(8), run(8, { status })));
      expect(keys(built), status).toEqual(expect.arrayContaining(FIGURE_KEYS));
      expect(keys(built), status).not.toContain("run_figures");
    }
  });

  it("says a run still in flight on a cancelled investigation was cut short, and that its proposal will not be stored", () => {
    const young = run(14, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(NOW - 2 * 60_000).toISOString() });
    const cancelled = investigation(14, { status: "cancelled", ...ended });
    const built = build(hist(cancelled, young));
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_ENDED_WHILE_WORKING_WORDS);
    expect(textOf(field(built, "run_note")?.value)).not.toBe(RUN_STATUS_WORDS.running);
    expect(keys(built)).not.toContain("run_next");
    // No result is stored, so there is no source to name.
    expect(keys(built)).not.toContain("result_source");
    // Still running, on a running investigation, it is the assistant at work.
    expect(textOf(field(build(hist(investigation(14), young)), "run_note")?.value)).toBe(RUN_STATUS_WORDS.running);
    // Stale, the same run reads as expired, on an ended investigation as on any.
    expect(textOf(field(build(hist(cancelled, young), NOW + 10 * 60_000), "run_note")?.value)).toBe(RUN_STATUS_WORDS.expired);
  });

  describe("a completed investigation beside a run that never reported its end", () => {
    const done = (n: number) => investigation(n, { status: "completed", result: ANSWERED_RESULT(IDS.ev(n)), resultSize: 300, ...ended });
    const running = (n: number, ageMinutes: number) =>
      run(n, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(NOW - ageMinutes * 60_000).toISOString() });
    // "will not be stored" and "wrote no result" are said only while a run is working or ended without a result: the stored
    // result here may be the assistant's proposal (the end was refused or lost after the write) or another tab's Continue.
    const NOT_KNOWN = /will not be stored|wrote no result|proposal was not stored/i;

    it("says a young run has not reported an end, and names no source, for a result that may be the assistant's", () => {
      const built = build(hist(done(15), running(15, 2)));
      expect(field(built, "run_status")?.value).toMatchObject({ v: "running" });
      expect(textOf(field(built, "run_note")?.value)).toBe(COMPLETED_RUN_STATUS_WORDS.running);
      expect(textOf(field(built, "run_note")?.value)).not.toMatch(NOT_KNOWN);
      expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.unknown);
      expect(textOf(field(built, "result_source_note")?.value)).toBe(RESULT_SOURCE_NOTES.unknown);
      expect(keys(built)).not.toContain("run_next");
    });

    it("says a stale run did not report an end in time, without saying it wrote no result", () => {
      const built = build(hist(done(16), running(16, 11)));
      expect(field(built, "run_status")?.value).toMatchObject({ v: "expired" });
      expect(textOf(field(built, "run_note")?.value)).toBe(COMPLETED_RUN_STATUS_WORDS.expired);
      expect(textOf(field(built, "run_note")?.value)).not.toMatch(NOT_KNOWN);
      expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.unknown);
    });

    it("says the same of an error whose trace ends at the proposal or says nothing, and shows no stop that claims it was not stored", () => {
      for (const stop of ["proposal_not_stored", null] as const) {
        const built = build(hist(done(17), run(17, { status: "error", stop })));
        expect(textOf(field(built, "run_note")?.value), String(stop)).toBe(COMPLETED_RUN_STATUS_WORDS.error);
        expect(textOf(field(built, "run_note")?.value), String(stop)).not.toMatch(NOT_KNOWN);
        expect(keys(built), String(stop)).not.toContain("run_stop");
        expect(textOf(field(built, "result_source")?.value), String(stop)).toBe(RESULT_SOURCE_WORDS.unknown);
      }
    });

    it("keeps the error's own lines, and the investigator as the source, when its last event is a stop before any proposal", () => {
      const built = build(hist(done(18), run(18, { status: "error", stop: "adapter_failed" })));
      expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.error);
      expect(textOf(field(built, "run_stop")?.value)).toBe(RUN_STOP_WORDS.adapter_failed);
      expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.investigator);
    });

    it("leaves the lines about a run still working or without a result to an investigation that has not completed", () => {
      const open = investigation(19);
      expect(textOf(field(build(hist(open, run(19, { status: "error", stop: "proposal_not_stored" }))), "run_note")?.value)).toBe(RUN_STATUS_WORDS.error);
      expect(textOf(field(build(hist(open, run(19, { status: "error", stop: "proposal_not_stored" }))), "run_stop")?.value)).toBe(
        RUN_STOP_WORDS.proposal_not_stored
      );
      expect(textOf(field(build(hist(open, running(19, 11))), "run_note")?.value)).toBe(RUN_STATUS_WORDS.expired);
    });
  });

  it.each([
    ["adapter_failed", "error"],
    ["aborted", "error"],
    ["read_refused", "error"],
    ["proposal_not_stored", "error"],
    ["gate_denied", "stopped_cancel"],
  ] as const)("says why a run stopped for %s, whatever its status line", (stop, status) => {
    const built = build(hist(investigation(9), run(9, { status, stop })));
    expect(textOf(field(built, "run_stop")?.value)).toBe(RUN_STOP_WORDS[stop]);
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS[status]);
  });

  it("says an error with no recorded stop (a run whose trace is empty) by its status alone", () => {
    const built = build(hist(investigation(10), run(10, { status: "error", steps: 0, toolCalls: 0, stop: null })));
    expect(keys(built)).not.toContain("run_stop");
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.error);
    expect(textOf(field(built, "run_next")?.value)).toBe(RUN_NEXT_STEP);
  });

  it.each(["running", "expired"] as const)("says the source of a stored result is not known while its run is %s (the result is stored before the run's end is recorded)", (status) => {
    const inv = investigation(15, { status: "completed", result: ANSWERED_RESULT(IDS.ev(15)), resultSize: 300, ...ended });
    const built = build(hist(inv, run(15, { status })));
    expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.unknown);
    expect(textOf(field(built, "result_source_note")?.value)).toBe(RESULT_SOURCE_NOTES.unknown);
    // Never credited to either, whichever the run's stored status or age.
    expect(textOf(field(built, "result_source")?.value)).not.toBe(RESULT_SOURCE_WORDS.assistant);
    expect(textOf(field(built, "result_source")?.value)).not.toBe(RESULT_SOURCE_WORDS.investigator);
  });

  it.each([
    ["stopped_cancel", null],
    ["stopped_budget", "budget_model_calls"],
    ["error", "adapter_failed"],
    ["error", "aborted"],
  ] as const)("credits a stored result to the investigator when its run ended %s (stop %s) before it made a proposal", (status, stop) => {
    const inv = investigation(16, { status: "completed", result: ANSWERED_RESULT(IDS.ev(16)), resultSize: 300, ...ended });
    const built = build(hist(inv, run(16, { status, stop })));
    expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.investigator);
  });

  it("names the investigation's ending, not a cancel, for a run another tab's Continue cut short, and the result as the investigator's", () => {
    const inv = investigation(11, { status: "completed", result: ANSWERED_RESULT(IDS.ev(11)), resultSize: 300, ...ended });
    const built = build(hist(inv, run(11, { status: "stopped_cancel", stop: "gate_denied" })));
    expect(textOf(field(built, "run_note")?.value)).toBe(RUN_STATUS_WORDS.stopped_cancel);
    expect(RUN_STATUS_WORDS.stopped_cancel).not.toMatch(/cancel/i);
    expect(textOf(field(built, "result_source")?.value)).toBe(RESULT_SOURCE_WORDS.investigator);
    // The run ended; nothing is left to continue.
    expect(keys(built)).not.toContain("run_next");
  });

  it("reads a status or stop this version does not know with a generic line, and never shows the stop code", () => {
    const built = build(hist(investigation(12), run(12, { status: "paused" as never, stop: "a_new_reason" as never })));
    expect(textOf(field(built, "run_note")?.value)).toBe(UNKNOWN_RUN_STATUS_WORDS);
    expect(textOf(field(built, "run_stop")?.value)).toBe(UNKNOWN_RUN_STOP_WORDS);
    expect(JSON.stringify(built.body)).not.toContain("a_new_reason");
    // The status is the repo's convention, not a generic line: `fmt.status` shows a status it has no map entry for as itself, in a
    // neutral chip, so the chip reads "paused". That is deliberate and differs from the stop, whose code is never shown.
    expect(field(built, "run_status")?.value).toMatchObject({ t: "status", v: "paused", text: "paused", tone: "neutral" });
  });
});

describe("the words about a result's source", () => {
  // ADR-009 decisions 1 and 6: the page says an assisted run is recorded and the form and citations were checked, never that the
  // database checked it, that the assistant produced it or that it was verified (the assist route's test pins the same for its answer).
  const BANNED = /checked by the database|produced by the assistant|verified/i;

  it("says none of what ADR-009 rules out, in the source, the run's status, its stop or its completed-investigation lines", () => {
    const lines = [
      ...Object.values(RESULT_SOURCE_WORDS),
      ...Object.values(RESULT_SOURCE_NOTES),
      ...Object.values(RUN_STATUS_WORDS),
      ...Object.values(COMPLETED_RUN_STATUS_WORDS),
      RUN_ENDED_WHILE_WORKING_WORDS,
    ];
    for (const line of lines) expect(line).not.toMatch(BANNED);
    // The same over every page the examples build.
    for (const example of INVESTIGATION_RUN_EXAMPLES) expect(JSON.stringify(example.body)).not.toMatch(BANNED);
  });

  it("says the assistant's source in the ADR's words, and does not state as fact that its proposal is what was stored", () => {
    expect(RESULT_SOURCE_WORDS.assistant).toBe("An assisted run is recorded for this investigation; form and citations checked");
    expect(RESULT_SOURCE_WORDS.assistant).not.toMatch(/proposed by the assistant/i);
    expect(RUN_STATUS_WORDS.completed).not.toMatch(/\bit was stored\b/);
    expect(RESULT_SOURCE_NOTES.assistant).toMatch(/nothing in the record ties the stored result to the run/);
  });
});

describe("what the view holds", () => {
  const states = INVESTIGATION_RUN_EXAMPLES;

  it("emits only declared keys, once each in a section, and no action or link", () => {
    for (const example of states) {
      const seen = new Set<string>();
      for (const key of example.body.sections.flatMap((s) => s.fields.map((f) => f.key))) {
        expect(INVESTIGATION_RUN_KEYS as readonly string[]).toContain(key);
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
      }
      expect(example.actions).toEqual([]);
      expect(example.links).toEqual([]);
    }
  });

  it("is the model the contribution's own schema accepts, for each example", () => {
    for (const loaded of INVESTIGATION_RUN_LOADED_EXAMPLES) expect(strictParseModel(VIEW, loaded).ok).toBe(true);
    expect(states.length).toBe(INVESTIGATION_RUN_LOADED_EXAMPLES.length + 1);
    expect(states.length).toBeGreaterThanOrEqual(10);
  });

  it("names no person, tenant or free text: only status chips, numbers, dates and fixed lines", () => {
    for (const example of states) {
      for (const f of example.body.sections.flatMap((s) => s.fields)) {
        expect(["status", "number", "datetime", "text"]).toContain(f.value.t);
      }
      expect(JSON.stringify(example)).not.toMatch(/started_by|@|trace|prompt/i);
    }
  });

  it("is titled and keyed for the entity of its path", () => {
    const built = build(hist(investigation(13), null));
    expect(built.title).toBe(RUN_TITLE);
    expect(built.entity).toMatchObject({ kind: OPERATION_ENTITY_KIND, id: investigation(13).id, href: expect.stringMatching(/\/investigations\/.+\/run$/) });
  });
});
