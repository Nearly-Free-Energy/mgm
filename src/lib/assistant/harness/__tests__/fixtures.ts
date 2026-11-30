import { siteDayResultSchema, type SiteDayResult } from "@/lib/operations/site-day-result";
import type { CalculationAnswer, GateCheck, ReadAnswer, ReadPort, ReadRow, ReadTarget, RunOptions, RunScope } from "../ports";
import { ToolRegistry, type CalculationTool, type ToolDef, type ViewReadTool } from "../registry";

export const SCOPE: RunScope = {
  microgridId: "11111111-1111-4111-8111-111111111111",
  operationId: "22222222-2222-4222-8222-222222222222",
};

export const EVIDENCE_ID = "33333333-3333-4333-8333-333333333333";
export const CITATION = `${EVIDENCE_ID}#/items/0/k`;

/** A view id that stands in for a listed one; no production view is named. */
export const FIXTURE_VIEW = "fixture.investigation";

export const PROPOSAL: SiteDayResult = siteDayResultSchema.parse({
  schema: "site-day-result/1",
  outcome: "evidence_limited",
  escalateTo: null,
  findings: [{ cat: "no_data", cites: [CITATION] }],
  hypotheses: [],
  unavailable: [{ cites: [CITATION] }],
});

export const READ_TOOL: ViewReadTool = {
  kind: "view-read",
  id: "read_fixture",
  view: FIXTURE_VIEW,
  params: { microgridId: "microgridId", operationId: "operationId" },
};

export const ROW: ReadRow = { site: "synthetic", n: 1 };

export const CALC_ANSWER: CalculationAnswer = { output: { count: 1 }, evidenceIds: [CITATION] };

/** The calculation tool: its id only. Tests that need it to answer mock `../calculations` (runner.test.ts). */
export function calcTool(): CalculationTool {
  return { kind: "calculation", id: "investigate_stored" };
}

export function registry(tools: readonly ToolDef[] = [READ_TOOL, calcTool()]): ToolRegistry {
  return ToolRegistry.define(tools, new Set([FIXTURE_VIEW]));
}

export type RecordingReads = ReadPort & { targets: ReadTarget[] };

export function reads(answer: ReadAnswer = { ok: true, rows: [ROW], evidenceIds: [CITATION] }): RecordingReads {
  const targets: ReadTarget[] = [];
  return {
    targets,
    async read(target) {
      targets.push(target);
      return answer;
    },
  };
}

export const allow: GateCheck = () => "allow";

export const BUDGETS = { modelCalls: 20, toolCalls: 20, wallClockMs: 60_000, tokens: 1_000_000, cost: 1_000_000 };

export function options(over: Partial<RunOptions> = {}): RunOptions {
  return { budgets: BUDGETS, signal: new AbortController().signal, gate: allow, ...over };
}
