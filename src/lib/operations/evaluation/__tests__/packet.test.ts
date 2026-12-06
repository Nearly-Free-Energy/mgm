/**
 * The packet's rules (docs/agent-evaluation.md §§ 3, 4, 8), on hand-made
 * records: the majority of a category, a run with no result, the release
 * rule's "worse" case, the arm 2 check and refusals that are not runs. The
 * runner's golden test (src/lib/__tests__/evaluation-runner.test.ts) pins the
 * whole document.
 */
import { describe, expect, it } from "vitest";
import type { CaseExpectation, CaseKey } from "../expectations";
import { renderPacket, type PacketInput } from "../packet";
import { runRecordProblem, type RunRecord } from "../run-record";

const expectations: Record<string, CaseExpectation> = {
  C01: { outcome: "answered", escalateTo: null, categories: [], hypotheses: [] },
  C17: { outcome: "escalation", escalateTo: "field_technician", categories: ["meter_backwards"], hypotheses: ["meter_counter_reset_or_replaced"] },
};
const common = { schema: "evaluation-run/1", commit: "abc1234", seed: "mgm-fixture-site-v1", minutes: null, unsupportedClaims: 0 } as const;
const machineNone = { model: null, configVersion: null, toolCalls: null, costMicroUsd: null, tokensIn: null, tokensOut: null } as const;
const agentIds = { model: "scripted-echo", configVersion: "scripted-1", toolCalls: 2, costMicroUsd: 0, tokensIn: 0, tokensOut: 0 } as const;

const deterministic = (key: CaseKey, repeat: number, answer: Partial<RunRecord> = {}): RunRecord =>
  ({ ...common, ...machineNone, arm: "deterministic", case: key, repeat, latencyMs: 40, ...answerOf(key), ...answer }) as RunRecord;
const agent = (key: CaseKey, repeat: number, answer: Partial<RunRecord> = {}): RunRecord =>
  ({ ...common, ...agentIds, arm: "agent", case: key, repeat, latencyMs: 1500, ...answerOf(key), ...answer }) as RunRecord;
const answerOf = (key: CaseKey) => {
  const e = expectations[key];
  return { outcome: e.outcome, role: e.escalateTo, findings: e.categories, hypotheses: e.hypotheses, stopReason: "completed" } as const;
};
const noResult: Partial<RunRecord> = { outcome: null, role: null, findings: [], hypotheses: [], stopReason: "budget_tool_calls" };

const packet = (records: RunRecord[], extra: Partial<PacketInput> = {}) => {
  for (const r of records) expect(runRecordProblem(r), `${r.arm} ${r.case} ${r.repeat}`).toBeNull();
  return renderPacket({ records, expectations, cases: ["C01", "C17"], leftOut: [], agentRepeats: 5, setupRefusals: [], changes: [], passes: [], ...extra });
};
const rowOf = (markdown: string, heading: string, key: string) => {
  const section = markdown.slice(markdown.indexOf(heading));
  return section.split("\n").find((line) => line.startsWith(`| ${key} |`));
};

describe("the packet", () => {
  const arm2 = [deterministic("C01", 1), deterministic("C01", 2), deterministic("C17", 1), deterministic("C17", 2)];

  it("takes arm 3's outcome and role by majority of the repeats asked for, and a run with no result counts against it", () => {
    const md = packet([
      ...arm2,
      ...[1, 2, 3].map((n) => agent("C17", n)),
      agent("C17", 4, noResult),
      agent("C17", 5, { outcome: "evidence_limited", role: null, findings: ["meter_backwards"], hypotheses: [] }),
      ...[1, 2].map((n) => agent("C01", n)),
      ...[3, 4, 5].map((n) => agent("C01", n, noResult)),
    ]);
    expect(rowOf(md, "### Correctness", "C17")).toBe(
      "| C17 | `escalation` `field_technician` | not run | right | `escalation` (3/5), right | `field_technician` (3/5), right | 4/5 | 3/5 | 3/5 |"
    );
    expect(rowOf(md, "### Correctness", "C01")).toBe("| C01 | `answered` | not run | right | no result (3/5), wrong | no result (3/5), wrong | 2/5 | 2/5 | 2/5 |");
    expect(md).toContain("1. **No case where arm 3 is worse:** fails, on C01.");
    expect(md).toContain("By reason: `budget_tool_calls` 4.");
  });

  it("needs a majority of the repeats asked for, even when some are missing", () => {
    const md = packet([...arm2, agent("C01", 1), agent("C01", 2), ...[1, 2, 3, 4, 5].map((n) => agent("C17", n))]);
    expect(rowOf(md, "### Correctness", "C01")).toContain("no majority (2/5), wrong");
    expect(md).toContain("fails, on C01, with 1 case short of 5 runs (C01).");
  });

  it("classifies experimental and read-only, since § 8 names no dimension, and says so before arm 3 runs too", () => {
    const full = packet([...arm2, ...[1, 2, 3, 4, 5].flatMap((n) => [agent("C01", n), agent("C17", n)])]);
    expect(full).toContain("1. **No case where arm 3 is worse:** holds.");
    expect(full).toContain("**Classification: experimental and read-only**");
    expect(packet(arm2)).toContain("Not classified: arm 3 has not run.");
  });

  it("reports arm 2's check, and names the cases where its two runs differ", () => {
    expect(packet(arm2)).toContain("on 2 of 2 cases.");
    const differs = packet([deterministic("C01", 1), deterministic("C01", 2, { outcome: "evidence_limited" }), deterministic("C17", 1), deterministic("C17", 2)]);
    expect(differs).toContain("on 1 of 2 cases; it differed on C01");
  });

  it("lists refusals before a run, setting changes, passes and cases left out, and leaves the maintainer's settings to fill in", () => {
    const md = packet(arm2, {
      setupRefusals: [{ arm: "agent", case: "C17", repeat: 2, code: "agent_run_cap_reached" }],
      changes: [{ organization: "00000000-0000-4000-8000-0000000c00a0", plugin: "assistant", enabled: true }],
      leftOut: [{ case: "C02", reason: "not_selected" }],
      passes: ["2026-12-02T00:01:00.000Z", "2026-12-03T00:02:00.000Z", "2026-12-03T09:00:00.000Z"],
    });
    expect(md).toContain("- **Passes of the runner (§ 3):** 3, on 2026-12-02, 2026-12-03 (UTC)");
    expect(md).toContain("| C17 | agent | 2 | `agent_run_cap_reached` |");
    expect(md).toContain("`assistant` turned on in organization `00000000-0000-4000-8000-0000000c00a0`");
    expect(md).toContain("- C02: `not_selected`");
    expect(md).toContain("_to fill in_");
  });

  it("divides cost over completed operations only, and shows unknown figures as unknown", () => {
    const md = packet([
      ...arm2,
      ...[1, 2, 3, 4].map((n) => agent("C17", n, { costMicroUsd: 1000 })),
      agent("C17", 5, { ...noResult, costMicroUsd: null, toolCalls: null, tokensIn: null, tokensOut: null }),
    ]);
    expect(md).toContain(
      "**Cost per completed operation:** 1000 µUSD (4000 µUSD over 5 runs, 1 of them with their cost unknown and left out, so this is a lower bound, divided by the 4 with a result)"
    );
    expect(rowOf(md, "### Arm 3's measures", "C17")).toContain("4000 (1 unknown)");
  });

  it("shows arm 1's minutes and the scorer's unsupported claims, arm 2's time, and how many runs escalated", () => {
    const manual: RunRecord = {
      ...common, ...machineNone, arm: "manual", case: "C17", repeat: 1, latencyMs: null, minutes: 6.5, ...answerOf("C17"), unsupportedClaims: 2,
    } as RunRecord;
    const md = packet([...arm2, manual]);
    expect(rowOf(md, "### Arms 1 and 2's measures", "C17")).toBe("| C17 | 6.5 | 2 | 0.0 |");
    expect(rowOf(md, "### Arms 1 and 2's measures", "C01")).toBe("| C01 | not run | not run | 0.0 |");
    expect(md).toContain("| manual | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1, 1 |");
    expect(md).toContain("| deterministic | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 1, 1 |");
  });
});
