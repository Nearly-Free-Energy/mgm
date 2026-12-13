/**
 * The confirmation step, as pure functions: what it shows, what it asks,
 * and the confirmation sent, built only from the prepared action, as the
 * browser's action host builds it (required() and sendsConfirmation in
 * src/lib/gui/host/client/). If the host changes either, change this too:
 * the route checks what is sent (ADR-006 decision 10), but a step that
 * asks less than the browser's is a weaker step.
 */
import type { Confirm, Confirmation, PreparedAction } from "../../../../src/lib/gui/contract.ts";
import { terminalSafe, valueText } from "../reads-text.ts";

/** Only typed and ceremony routes read `confirmation`, so only they are sent it (invoke.ts). */
export const sendsConfirmation = (level: Confirm) => level === "typed" || level === "ceremony";

/** What the person answered in one round: the acknowledgements ticked, and the name typed. */
export type Answers = { acknowledged: ReadonlySet<string>; typed: string };

/** The acknowledgements the prepared step asks to be ticked, at any level. */
export const acknowledgementsOf = (prepared: PreparedAction) => prepared.ceremony?.acknowledgements ?? [];

/** The name to type: the ceremony's, at the typed and ceremony levels only. */
export function typedNameOf(prepared: PreparedAction): string | undefined {
  return sendsConfirmation(prepared.confirm) ? prepared.ceremony?.typed : undefined;
}

/**
 * Whether the step needs an interactive terminal, which no flag stands in
 * for: a typed or ceremony level, or any acknowledgement to tick, at any
 * level (required() asks every acknowledgement whatever the level).
 */
export function needsTerminal(prepared: PreparedAction): boolean {
  return sendsConfirmation(prepared.confirm) || acknowledgementsOf(prepared).length > 0;
}

/**
 * The confirmation, or null when the answers do not tick every
 * acknowledgement or type the exact name (trimmed, as the browser compares
 * it). It carries the ceremony's digest, every acknowledgement id and the
 * prepared name, never what was typed (required() in action-host.tsx).
 */
export function confirmationOf(prepared: PreparedAction, answers: Answers): Confirmation | null {
  const ids = acknowledgementsOf(prepared).map((a) => a.id);
  const ticked = answers.acknowledged;
  if (ticked.size !== ids.length || ids.some((id) => !ticked.has(id))) return null;
  const expected = typedNameOf(prepared);
  if (expected !== undefined && answers.typed.trim() !== expected) return null;
  const digest = prepared.ceremony?.digest;
  return {
    ...(digest === undefined ? {} : { digest }),
    acknowledged: ids,
    ...(expected === undefined ? {} : { typed: expected }),
  };
}

/**
 * Text the person must answer exactly that the terminal cannot show as it
 * is (a control character, a bidirectional override): the name to type, or
 * an acknowledgement's label. The step is then refused, and done on the page.
 */
export function unshowable(prepared: PreparedAction): string | null {
  const typed = typedNameOf(prepared);
  if (typed !== undefined && terminalSafe(typed) !== typed) return "the name to type";
  if (acknowledgementsOf(prepared).some((a) => terminalSafe(a.label) !== a.label)) return "an acknowledgement";
  return null;
}

/**
 * The step's lines, before any question: the action's title, the
 * ceremony's statement, facts and warnings, and the route's note on a new
 * round. The caller passes each through terminalSafe.
 */
export function stepLines(prepared: PreparedAction, note: string | null): string[] {
  const lines = [prepared.spec.title];
  if (note) lines.push(`Note: ${note}`);
  const ceremony = prepared.ceremony;
  if (ceremony) {
    if (ceremony.statement) lines.push(ceremony.statement);
    for (const fact of ceremony.facts) lines.push(`  ${fact.label}: ${valueText(fact.value)}`);
    for (const warning of ceremony.warnings) lines.push(`  Warning: ${warning}`);
  }
  return lines;
}
