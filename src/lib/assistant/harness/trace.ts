/**
 * What a run records (#133 A3-1): a union of closed kinds whose every field
 * is an integer, a member of a closed list, a registered tool id or an
 * evidence pointer. There is no field that holds prompt text, model text, a
 * tool's answer or a credential, and the schema is strict, so a producer that
 * adds one fails to parse. The trace is what a run record may keep (ADR-009,
 * A3-3 says how long); if a kind gains a free-text field, that decision and
 * `trace.test.ts` change with it.
 *
 * Pure.
 */
import { z } from "zod";
import { BUDGET_KINDS } from "./budgets";
import { READ_REFUSALS } from "./ports";

/** A registered tool's id: lower-case words, no spaces, so no sentence fits. */
export const TOOL_ID_RE = /^[a-z][a-z0-9_.-]{0,63}$/;

/** An evidence id, optionally with a pointer into its snapshot's items (the form a result cites). */
export const EVIDENCE_POINTER_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:#\/items(?:\/[A-Za-z0-9_-]{1,64}){1,5})?$/;

/** At most this many pointers on one event; more means the answer was not an investigation's. */
export const TRACE_MAX_POINTERS = 200;

export const TOOL_REFUSALS = ["unknown_tool", "arguments_not_accepted"] as const;

const step = z.number().int().min(1);
const tool = z.string().regex(TOOL_ID_RE);

export const traceEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("step_start"), step }),
  z.strictObject({
    kind: z.literal("tool_call"),
    step,
    tool,
    evidence: z.array(z.string().regex(EVIDENCE_POINTER_RE)).max(TRACE_MAX_POINTERS),
  }),
  /** The refused call's tool is not recorded: it is the model's text, and not a registered id. */
  z.strictObject({ kind: z.literal("tool_refused"), step, reason: z.enum(TOOL_REFUSALS) }),
  z.strictObject({ kind: z.literal("read_refused"), step, tool, code: z.enum(READ_REFUSALS) }),
  z.strictObject({ kind: z.literal("budget_stop"), step, budget: z.enum(BUDGET_KINDS) }),
  z.strictObject({ kind: z.literal("aborted"), step }),
  z.strictObject({ kind: z.literal("gate_denied"), step }),
  z.strictObject({ kind: z.literal("adapter_failed"), step }),
  z.strictObject({ kind: z.literal("proposal_invalid"), step }),
  /** The proposal itself is the outcome's; the database checks its form and citations before it is stored. */
  z.strictObject({ kind: z.literal("proposed_result"), step }),
]);

export type TraceEvent = z.infer<typeof traceEventSchema>;

/** The tool ids a run called, in order: what a scripted replay is recorded from. */
export function toolCallsOf(trace: readonly TraceEvent[]): string[] {
  return trace.flatMap((event) => (event.kind === "tool_call" ? [event.tool] : []));
}
