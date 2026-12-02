/**
 * The pure rules the investigation page reads an assisted run by (#133
 * A3-10), and their tie to the database: the cap, the window and the stale
 * margin are `fn_operation_agent_run_reserve`'s constants, mirrored here, and
 * this reads the newest migration that defines the function and fails while
 * they differ.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGET_KINDS } from "@/lib/assistant/harness/budgets";
import { STOP_REASONS } from "@/lib/assistant/harness/ports";
import type { TraceEvent } from "@/lib/assistant/harness/trace";
import type { OperationAgentRunStatus } from "@/lib/types/domain";
import {
  ASSISTANT_RUN_CAP,
  ASSISTANT_RUN_STALE_MINUTES,
  ASSISTANT_RUN_WINDOW_HOURS,
  askStateOf,
  capReached,
  effectiveRunStatus,
  resultSource,
  runWindowStart,
  stopOf,
} from "../assistant-run";
import { RUN_STATUS_WORDS, RUN_STOP_WORDS } from "../copy";

const FUNCTION = "fn_operation_agent_run_reserve";
const MIGRATIONS = path.resolve(__dirname, "../../../../supabase/migrations");

function newestReserve(): string {
  for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort().reverse()) {
    const text = readFileSync(path.join(MIGRATIONS, name), "utf8");
    const start = text.indexOf(`CREATE OR REPLACE FUNCTION public.${FUNCTION}(`);
    if (start >= 0) return text.slice(start, text.indexOf("$$;", text.indexOf("$$", start) + 2));
  }
  throw new Error(`no migration defines ${FUNCTION}`);
}

describe("the constants mirror the reserve function", () => {
  const body = newestReserve();
  const constant = (name: string) => new RegExp(`${name}\\s+CONSTANT\\s+\\w+\\s*:=\\s*([^;]+);`).exec(body)?.[1].trim();

  it("holds the same cap, window and stale margin", () => {
    expect(constant("c_cap")).toBe(String(ASSISTANT_RUN_CAP));
    expect(constant("c_cap_span")).toBe(`INTERVAL '${ASSISTANT_RUN_WINDOW_HOURS} hours'`);
    expect(constant("c_stale")).toBe(`INTERVAL '${ASSISTANT_RUN_STALE_MINUTES} minutes'`);
  });

  it("counts a run past the window's start and reads a stale one at or before the margin, as the function does", () => {
    expect(body).toMatch(/r\.started_at <= now\(\) - c_stale/);
    expect(body).toMatch(/r\.started_at > now\(\) - c_cap_span/);
    expect(body).toMatch(/v_count >= c_cap/);
  });
});

describe("effectiveRunStatus", () => {
  const NOW = Date.parse("2026-11-25T06:00:00Z");
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

  it("reads a running reservation at or past the margin as expired, and a younger one as running", () => {
    expect(effectiveRunStatus({ status: "running", startedAt: at(9.99) }, NOW)).toBe("running");
    // The function expires a run whose start is at or before now() - 10 minutes.
    expect(effectiveRunStatus({ status: "running", startedAt: at(10) }, NOW)).toBe("expired");
    expect(effectiveRunStatus({ status: "running", startedAt: at(600) }, NOW)).toBe("expired");
  });

  it.each<OperationAgentRunStatus>(["completed", "stopped_budget", "stopped_cancel", "error", "expired"])(
    "leaves %s as stored, however old",
    (status) => {
      expect(effectiveRunStatus({ status, startedAt: at(6_000) }, NOW)).toBe(status);
    }
  );

  it("reads a start it cannot parse as running, not as expired", () => {
    expect(effectiveRunStatus({ status: "running", startedAt: "not a time" }, NOW)).toBe("running");
  });
});

describe("the window and the cap", () => {
  it("starts the window 24 hours back", () => {
    expect(runWindowStart(Date.parse("2026-11-25T06:00:00Z"))).toBe("2026-11-24T06:00:00.000Z");
  });

  it("is reached at the cap and not before", () => {
    expect(capReached(ASSISTANT_RUN_CAP - 1)).toBe(false);
    expect(capReached(ASSISTANT_RUN_CAP)).toBe(true);
    expect(capReached(ASSISTANT_RUN_CAP + 5)).toBe(true);
  });

  it("says whether the assistant can be asked: no run with room, a run, a spent cap, or no record to go by", () => {
    expect(askStateOf({ run: null, startedLast24h: 0 })).toBe("none");
    expect(askStateOf({ run: null, startedLast24h: ASSISTANT_RUN_CAP })).toBe("spent");
    // A run wins over the cap: it is the investigation's own answer.
    expect(askStateOf({ run: {}, startedLast24h: ASSISTANT_RUN_CAP })).toBe("exists");
    expect(askStateOf({ run: {}, startedLast24h: 0 })).toBe("exists");
    expect(askStateOf(null)).toBe("unknown");
  });
});

describe("stopOf", () => {
  const step: TraceEvent = { kind: "step_start", step: 1 };

  it.each(BUDGET_KINDS)("reads a budget stop on %s as the harness's budget reason", (budget) => {
    expect(stopOf([step, { kind: "budget_stop", step: 2, budget }], "stopped_budget")).toBe(`budget_${budget}`);
  });

  it("reads each other closing event as its own reason", () => {
    expect(stopOf([step, { kind: "aborted", step: 1 }], "error")).toBe("aborted");
    expect(stopOf([step, { kind: "gate_denied", step: 2 }], "stopped_cancel")).toBe("gate_denied");
    expect(stopOf([step, { kind: "adapter_failed", step: 1 }], "error")).toBe("adapter_failed");
    expect(stopOf([step, { kind: "proposal_invalid", step: 1 }], "error")).toBe("proposal_invalid");
    expect(stopOf([step, { kind: "tool_refused", step: 1, reason: "unknown_tool" }], "error")).toBe("tool_refused");
    expect(stopOf([step, { kind: "read_refused", step: 1, tool: "read_investigation", code: "no_access" }], "error")).toBe("read_refused");
  });

  it("reads a proposal as stored only for a completed run: another status means it was not stored", () => {
    const proposed = [step, { kind: "proposed_result", step: 3 }];
    expect(stopOf(proposed, "completed")).toBeNull();
    expect(stopOf(proposed, "error")).toBe("proposal_not_stored");
    // The investigation ending in flight is the status's own line, not a refusal of the proposal.
    expect(stopOf(proposed, "stopped_cancel")).toBeNull();
  });

  it("says nothing for an empty trace, one that is not a list, an event it does not know, or a last event that is not a stop", () => {
    expect(stopOf([], "error")).toBeNull();
    expect(stopOf(null, "error")).toBeNull();
    expect(stopOf({ kind: "aborted", step: 1 }, "error")).toBeNull();
    expect(stopOf([step, { kind: "something_new", step: 1 }], "error")).toBeNull();
    expect(stopOf([step], "error")).toBeNull();
    expect(stopOf([step, { kind: "tool_call", step: 1, tool: "x", evidence: [] }], "error")).toBeNull();
  });

  it("gives every closed stop a sentence, and every status one", () => {
    for (const reason of STOP_REASONS) expect(RUN_STOP_WORDS[reason], reason).toMatch(/\.$/);
    expect(RUN_STOP_WORDS.proposal_not_stored).toMatch(/\.$/);
    for (const status of ["running", "completed", "stopped_budget", "stopped_cancel", "error", "expired"] as const) {
      expect(RUN_STATUS_WORDS[status], status).toMatch(/\.$/);
    }
  });
});

describe("resultSource", () => {
  it("is the assistant's only for a run that completed, and unknown for one that has not reported its end", () => {
    expect(resultSource({ status: "completed", stop: null })).toBe("assistant");
    // The step stores the result before it records the run's end, so these leave the source open.
    for (const status of ["running", "expired"] as const) expect(resultSource({ status, stop: null }), status).toBe("unknown");
  });

  it("is unknown for an error whose trace ends at the proposal or says nothing: the step stored it and the end was recorded as an error", () => {
    expect(resultSource({ status: "error", stop: null })).toBe("unknown");
    expect(resultSource({ status: "error", stop: "proposal_not_stored" })).toBe("unknown");
  });

  it("is unknown for a status this version does not know, since it cannot vouch for the source", () => {
    expect(resultSource({ status: "paused" as never, stop: null })).toBe("unknown");
  });

  it("is the investigator's with no run, and for a run that ended before it made a proposal", () => {
    for (const stop of ["adapter_failed", "aborted", "read_refused", "tool_refused", "gate_denied", "proposal_invalid", "budget_cost"] as const) {
      expect(resultSource({ status: "error", stop }), stop).toBe("investigator");
    }
    expect(resultSource({ status: "stopped_budget", stop: "budget_model_calls" })).toBe("investigator");
    // A run another tab's Continue cut short made no proposal that was stored, whatever its stop.
    expect(resultSource({ status: "stopped_cancel", stop: null })).toBe("investigator");
    expect(resultSource({ status: "stopped_cancel", stop: "gate_denied" })).toBe("investigator");
    expect(resultSource(null)).toBe("investigator");
  });
});
