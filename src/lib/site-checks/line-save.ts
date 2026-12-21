/**
 * What a run line says about its save (RFC #525, re-review of #527).
 *
 * Two things decide it, kept apart on purpose:
 * - `save` and `problem` follow the sends: the line sender's answer sets
 *   them (saving, saved, or not saved with the server's reason);
 * - `invalid` is the page's own refusal of a reading that is not a number.
 *   Nothing was sent for it, so no answer may clear it: only a change that
 *   gives a valid reading does.
 *
 * Without the split, a status send in flight could answer ok after the
 * engineer typed "8,3x", and the line would say Saved while the server
 * holds a different reading from the one the field shows.
 *
 * Client-safe and pure.
 */

export type Save = "saved" | "saving" | "error";

export interface SaveState {
  save: Save;
  problem: string | null;
  /** Why the reading as typed cannot be sent, or null when it can. */
  invalid: string | null;
}

export interface SaveView {
  kind: Save;
  text: string;
}

/** What the line shows: an invalid reading always wins over any answer. */
export function saveView(state: SaveState): SaveView {
  if (state.invalid !== null) return { kind: "error", text: state.invalid };
  if (state.save === "saving") return { kind: "saving", text: "Saving…" };
  if (state.save === "error") return { kind: "error", text: state.problem ?? "Not saved." };
  return { kind: "saved", text: "Saved" };
}

/** The change a send's answer makes: it never touches `invalid`. */
export function settledChange(outcome: { ok: true } | { ok: false; problem: string }): Pick<SaveState, "save" | "problem"> {
  return outcome.ok ? { save: "saved", problem: null } : { save: "error", problem: outcome.problem };
}

export const INVALID_READING = "The reading must be a number.";
