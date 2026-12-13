/**
 * Shared by the assisted step's tests (#133 A3-7): a test `ReadPort` that
 * serves an investigation's stored records as `investigate_stored` takes them,
 * and an echo harness over it. The real reader (A3-6) will read the marked
 * view through the host instead; nothing here stands for it beyond the shape
 * of the rows. A helper for tests, not production code.
 */
import { createHarness } from "@/lib/assistant/harness/runner";
import { echoModel } from "@/lib/assistant/harness/scripted";
import type { Harness, ModelPort, ReadPort } from "@/lib/assistant/harness/ports";
import { ToolRegistry, type ViewReadTool } from "@/lib/assistant/harness/registry";
import type { Budgets } from "@/lib/assistant/harness/budgets";
import type { HarnessFactory } from "../assisted-wiring";
import type { OperationsCapabilityContract } from "../repository";
import type { InvestigationEvidence } from "../types";

/** Not on the assistant read list yet (A3-5 lists it), so the registry is given it by hand. */
export const TEST_VIEW = "operations.investigation";

export const TEST_READ_TOOL: ViewReadTool = {
  kind: "view-read",
  id: "read_investigation",
  view: TEST_VIEW,
  params: { microgridId: "microgridId", operationId: "operationId" },
};

export const testRegistry = () =>
  ToolRegistry.define([TEST_READ_TOOL, { kind: "calculation", id: "investigate_stored" }], new Set([TEST_VIEW]));

export const BUDGETS: Budgets = { modelCalls: 12, toolCalls: 8, wallClockMs: 60_000, tokens: 1_000_000, cost: 1_000_000 };

/**
 * The rows of the records `evidence` holds that parse, as the calculation takes them, each with the count of
 * records the investigation holds: a record without a snapshot is left out of the rows and still counted.
 */
export const evidenceRows = (evidence: readonly InvestigationEvidence[]) =>
  evidence.flatMap((record) =>
    record.snapshot
      ? [{ kind: "evidence_record", evidence: record.id, snapshot: record.snapshot as never, records: evidence.length }]
      : [],
  );

/** Reads the investigation the run is about, by the id the runner filled in from its scope. */
export function readsFrom(operations: Pick<OperationsCapabilityContract, "getInvestigation">): ReadPort & { reads: number } {
  const port = {
    reads: 0,
    async read(target: { view: string; params: Readonly<Record<string, string>> }) {
      port.reads += 1;
      if (target.view !== TEST_VIEW) return { ok: false as const, code: "not_listed" as const };
      const detail = await operations.getInvestigation(target.params.operationId);
      if (!detail.ok) return { ok: false as const, code: "assistant_disabled" as const };
      const rows = evidenceRows(detail.data.evidence);
      return { ok: true as const, rows, evidenceIds: detail.data.evidence.map((record) => record.id) };
    },
  };
  return port;
}

export type EchoOptions = {
  /** Runs before the model answers step `step`, as the world changes while a run is in progress. */
  beforeStep?: (step: number) => Promise<void> | void;
  /** Changes the proposal the echo double would make (a wrong citation, a wrong category). */
  alter?: (proposal: unknown) => unknown;
  calls?: readonly string[];
};

/** A harness factory for the echo double over the capability-backed reads. */
export function echoHarness(options: EchoOptions = {}): HarnessFactory & { last: { reads: ReturnType<typeof readsFrom> | null } } {
  const last = { reads: null as ReturnType<typeof readsFrom> | null };
  const factory = ({ operations }: { operations: OperationsCapabilityContract }): Harness => {
    const reads = readsFrom(operations);
    last.reads = reads;
    const echo = echoModel({ calls: options.calls ?? ["read_investigation", "investigate_stored"], from: "investigate_stored" });
    const model: ModelPort = {
      async next(input, signal) {
        await options.beforeStep?.(input.step);
        const step = await echo.next(input, signal);
        return step.kind === "proposal" && options.alter ? { ...step, result: options.alter(step.result) } : step;
      },
    };
    return createHarness({ registry: testRegistry(), reads, model });
  };
  return Object.assign(factory, { last });
}
