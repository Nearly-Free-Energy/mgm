/**
 * The rules every detector keeps (step.ts), exactly at their limits (#456's
 * review note 7): a gap of MAX_GAP_MS continues a run and one millisecond
 * more resets it; a reading MAX_GAP_MS behind the last is a repeat and one
 * millisecond further starts the counting again; a value STALE_MS old (or
 * MAX_SKEW_MS ahead) is used and one millisecond more is not; and the quiet
 * period holds a condition back until exactly `quietMs` after it resolved.
 */
import { describe, expect, it } from "vitest";
import { gridOutage } from "../detectors/grid-outage";
import { EMPTY_STATE, MAX_GAP_MS, MAX_SKEW_MS, STALE_MS, isFresh, step, type StepRules } from "../step";
import type { DetectorState } from "../types";
import { T0, answered } from "./helpers";

const RULES: StepRules = {
  confirmations: 2,
  quietMs: 30 * 60_000,
  severityOf: () => "warn",
  facts: () => ({}),
};

const DOWN = { depth: 1, recovered: false };
const UP = { depth: 0, recovered: true };

/** One reading toward opening, taken at T0. */
const afterOne = (): DetectorState => step(null, T0, DOWN, RULES).state;

describe("step at its limits", () => {
  it("continues a run across a gap of exactly MAX_GAP_MS", () => {
    const result = step(afterOne(), T0 + MAX_GAP_MS, DOWN, RULES);
    expect(result.transition?.kind).toBe("opened");
    expect(result.transition?.since).toBe(T0);
  });

  it("resets a run across a gap one millisecond longer than MAX_GAP_MS", () => {
    const result = step(afterOne(), T0 + MAX_GAP_MS + 1, DOWN, RULES);
    expect(result.transition).toBeNull();
    expect(result.state.run).toEqual({ toward: "open", count: 1, depth: 1, since: T0 + MAX_GAP_MS + 1 });
  });

  it("measures the gap from the last usable reading, not the last reading", () => {
    // A reading with no usable value in between does not shorten the gap.
    const between = step(afterOne(), T0 + MAX_GAP_MS / 2, null, RULES).state;
    expect(step(between, T0 + MAX_GAP_MS, DOWN, RULES).transition?.kind).toBe("opened");
    expect(step(between, T0 + MAX_GAP_MS + 1, DOWN, RULES).transition).toBeNull();
  });

  it("treats a reading exactly MAX_GAP_MS behind the last as a repeat that changes nothing", () => {
    const last = step(afterOne(), T0 + MAX_GAP_MS, null, RULES).state;
    const result = step(last, T0, DOWN, RULES);
    expect(result).toEqual({ state: last, transition: null });
  });

  it("starts the counting again for a reading one millisecond further back than MAX_GAP_MS", () => {
    const last = step(afterOne(), T0 + MAX_GAP_MS, null, RULES).state;
    const result = step(last, T0 - 1, DOWN, RULES);
    expect(result.transition).toBeNull();
    expect(result.state.lastAt).toBe(T0 - 1);
    expect(result.state.run).toEqual({ toward: "open", count: 1, depth: 1, since: T0 - 1 });
  });

  describe("the quiet period", () => {
    /** Opened at T0 + 1 min and resolved at T0 + 3 min; `resolvedAt` is the resolving reading's time. */
    function resolved(): DetectorState {
      let state = step(null, T0, DOWN, RULES).state;
      state = step(state, T0 + 60_000, DOWN, RULES).state;
      state = step(state, T0 + 120_000, UP, RULES).state;
      const result = step(state, T0 + 180_000, UP, RULES);
      expect(result.transition?.kind).toBe("resolved");
      return result.state;
    }

    it("holds a condition back until the quiet period has passed", () => {
      const end = T0 + 180_000;
      let state = step(resolved(), end + RULES.quietMs - 2, DOWN, RULES).state;
      const held = step(state, end + RULES.quietMs - 1, DOWN, RULES);
      expect(held.transition).toBeNull();
      expect(held.state.run?.count).toBe(2);
      state = held.state;
      // Exactly quietMs after the resolve, the confirmed run opens.
      const opened = step(state, end + RULES.quietMs, DOWN, RULES);
      expect(opened.transition?.kind).toBe("opened");
      expect(opened.transition?.since).toBe(end + RULES.quietMs - 2);
    });

    it("opens at exactly quietMs, and not a millisecond before", () => {
      const end = T0 + 180_000;
      const first = step(resolved(), end + RULES.quietMs - 1_000, DOWN, RULES).state;
      expect(step(first, end + RULES.quietMs - 1, DOWN, RULES).transition).toBeNull();
      expect(step(first, end + RULES.quietMs, DOWN, RULES).transition?.kind).toBe("opened");
    });

    it("counts a run held back by the quiet period no further than its confirmations", () => {
      // The condition returns right after the resolve and stays for the
      // whole quiet period, a reading every two minutes.
      const rules: StepRules = { ...RULES, confirmations: 3 };
      const end = T0 + 180_000;
      let state = resolved();
      let opened = null;
      for (let at = end + 120_000; at <= end + rules.quietMs; at += 120_000) {
        const result = step(state, at, DOWN, rules);
        state = result.state;
        if (result.transition) opened = result.transition;
        else expect(state.run!.count).toBeLessThanOrEqual(rules.confirmations);
      }
      expect(opened?.kind).toBe("opened");
      expect(opened?.at).toBe(end + rules.quietMs);
      expect(opened?.since).toBe(end + 120_000);
      expect(opened?.facts.readings).toBe(rules.confirmations);
    });
  });
});

describe("isFresh at its limits", () => {
  const reading = answered(T0);

  it("uses a value exactly STALE_MS older than the read, and not one a millisecond older", () => {
    expect(isFresh(T0 - STALE_MS, reading)).toBe(true);
    expect(isFresh(T0 - STALE_MS - 1, reading)).toBe(false);
  });

  it("uses a value exactly MAX_SKEW_MS after the read, and not one a millisecond later", () => {
    expect(isFresh(T0 + MAX_SKEW_MS, reading)).toBe(true);
    expect(isFresh(T0 + MAX_SKEW_MS + 1, reading)).toBe(false);
  });

  it("judges against the source's read time, not the check's", () => {
    // The check was taken a minute before the read finished.
    const late = { at: T0 - 60_000, site: { ...answered(T0).site!, readAt: T0 } };
    expect(isFresh(T0 - STALE_MS, late)).toBe(true);
    expect(isFresh(T0 - STALE_MS - 1, late)).toBe(false);
  });

  it("a detector counts a phase exactly STALE_MS old and gives no data for one a millisecond older", () => {
    const params = gridOutage.defaults!;
    const phase = (age: number) => answered(T0, { grid: { l1: { value: 0, at: T0 - age } } });
    const fresh = gridOutage.evaluate({ reading: phase(STALE_MS), subject: { kind: "site" }, state: null, params });
    expect(fresh.state.run).toMatchObject({ toward: "open", count: 1 });
    const stale = gridOutage.evaluate({ reading: phase(STALE_MS + 1), subject: { kind: "site" }, state: null, params });
    expect(stale.state.run).toBeNull();
    expect(stale.state.lastUsableAt).toBeNull();
  });

  it("starts from an empty state", () => {
    expect(EMPTY_STATE).toEqual({ open: null, run: null, lastAt: null, lastUsableAt: null, resolvedAt: null });
  });
});
