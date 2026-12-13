/**
 * Where `mgm do` may start an action, and from what: the rules a person's
 * own action meets before anything is prepared.
 *
 * From a view: every ActionRef in the view's model, in the slots the host
 * fills (mapActionSlots in src/lib/gui/host/shared/merge-actions.ts: the
 * model's actions, a row's actions, a collection's empty-state action, a
 * flow step's action, a feed's compose and stop, and an action embedded in
 * a feed entry). If the host gains a slot, add it here, or its refs cannot
 * be run from the terminal (they are never run wrongly: a ref not found is
 * refused).
 *
 * By id: from the action catalog, only an action whose entry says
 * `startsFrom: "any"` (decision 1 on #299). An entry without the field
 * comes from an installation before 0.2.3, where an action not targeted is
 * treated as "view" (CatalogEntry.startsFrom in the contract).
 */
import type { ActionRef, CatalogEntry, Repeat, ViewModel } from "../../../../src/lib/gui/contract.ts";
import { CliError } from "../errors.ts";
import { flagWords } from "../reads-text.ts";

/** Every ActionRef in `model`'s slots, in the order a page shows them. */
export function refSlots(model: ViewModel): ActionRef[] {
  const refs: ActionRef[] = [...model.actions];
  switch (model.kind) {
    case "collection":
      for (const row of model.body.rows) refs.push(...row.actions);
      if (model.body.empty.action) refs.push(model.body.empty.action);
      break;
    case "flow":
      for (const step of model.body.steps) if (step.action) refs.push(step.action);
      break;
    case "feed":
      if (model.body.compose) refs.push(model.body.compose.action);
      if (model.body.stop) refs.push(model.body.stop);
      for (const entry of model.body.entries) if (entry.embed?.type === "action") refs.push(entry.embed.ref);
      break;
  }
  return refs;
}

/** `name=value` pairs from --param, refusing one that is not that shape. */
export function paramPairs(given: readonly string[]): [string, string][] {
  return given.map((pair) => {
    const at = pair.indexOf("=");
    if (at <= 0 || at === pair.length - 1) throw new CliError("usage", `--param takes <name>=<value>, such as periodId=<id>; ${pair} is not one.`, 2);
    return [pair.slice(0, at), pair.slice(at + 1)];
  });
}

/** Whether `other` carries every one of `ref`'s params, ids compared without case, so chooseRef given those would match it too. */
function coversParams(other: ActionRef, ref: ActionRef): boolean {
  return Object.entries(ref.params).every(([name, value]) => other.params[name]?.toLowerCase() === value.toLowerCase());
}

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What tells `ref` apart from the view's other refs of its action, as
 * --param and --label: its params when no other carries them all, its
 * label too when another does (the period review offers a row's bill
 * twice, regenerate and switch to manual entry, with one lineItemId), or
 * null when another carries all its params and the same label, which
 * nothing on the command line can pick between.
 * `refs` is every ref of the view (refSlots).
 */
export function refSelector(ref: ActionRef, refs: readonly ActionRef[]): { params: [string, string][]; label?: string } | null {
  const others = refs.filter((r) => r !== ref && r.action === ref.action);
  if (others.length === 0) return { params: [] };
  const params = Object.entries(ref.params);
  const twins = others.filter((r) => coversParams(r, ref));
  if (twins.length === 0) return { params };
  if (twins.some((r) => sameLabel(r.label, ref.label))) return null;
  return { params, label: ref.label };
}

const selectorText = (ref: ActionRef, refs: readonly ActionRef[]) => {
  const selector = refSelector(ref, refs);
  if (!selector) return "(the same as another: use the page)";
  const words = selector.params.map(([name, value]) => flagWords("--param", `${name}=${value}`));
  if (selector.label !== undefined) words.push(flagWords("--label", selector.label));
  return words.join(" ");
};

/**
 * The one ref of `action` in `model` that every --param matches (ids
 * compared without case, as the host lowercases them) and, given --label,
 * whose label is that one (without case or surrounding space), or a
 * refusal: none offered, more than one, one not enabled, or one that
 * carries provenance. A ref with provenance is an assistant's or a
 * watcher's proposal (decision 3 on #299): the CLI never sends it as the
 * person's own action, and says to review it on the page.
 */
export function chooseRef(model: ViewModel, action: string, params: readonly [string, string][], page: string, label?: string): ActionRef {
  const offered = refSlots(model).filter((ref) => ref.action === action);
  const matching = offered.filter(
    (ref) =>
      params.every(([name, value]) => ref.params[name]?.toLowerCase() === value.toLowerCase()) && (label === undefined || sameLabel(ref.label, label)),
  );
  if (matching.length === 0) {
    const why = offered.length === 0 ? "This view does not offer it" : "No control of it in this view matches every --param and --label given";
    throw new CliError("not_offered", `${why}: ${action}. mgm view lists the actions a view offers, each with its mgm do command.`);
  }
  if (matching.length > 1) {
    const all = refSlots(model);
    const each = matching.map((ref) => `  ${ref.label}: ${selectorText(ref, all)}`).join("\n");
    throw new CliError("ambiguous_ref", `This view offers ${action} more than once. Add the --param and --label of the one to run, or use the page (${page}):\n${each}`, 2);
  }
  const [ref] = matching;
  if (ref.provenance) {
    throw new CliError(
      "proposal_ref",
      `${ref.label} was proposed by ${ref.provenance.by === "assistant" ? "an assistant" : "a watcher"}, not started by you. mgm does not send a proposal as your own action; review it on the page: ${page}`,
    );
  }
  if (!ref.enabled) throw new CliError("unavailable", `${ref.label} is not available now: ${ref.reason ?? "MGM did not say why"}.`);
  return ref;
}

/** Whether `entry` may start by id: its startsFrom, or for an older installation, whether it is targeted. */
export function startsById(entry: Pick<CatalogEntry, "startsFrom" | "targeted">): boolean {
  return entry.startsFrom === undefined ? entry.targeted : entry.startsFrom === "any";
}

/**
 * Refuses an action whose sends repeat by key. No route takes a repeat key
 * yet (ADR-006 decision 11), and where a key's record is kept is open on
 * #259, so no installation lists one; this is a guard, so that `mgm do`
 * never sends a keyed write without its key. Lift it with the first route
 * that takes one.
 */
export function refuseKeyed(action: string, repeat: Repeat | undefined): void {
  if (repeat === "keyed") {
    throw new CliError(
      "repeat_key_unsupported",
      `${action} repeats by key, which this mgm cannot send yet. Run it on the page.`,
    );
  }
}

/** Every bound kind `entry` needs given as --entity, when the catalog could not fill them. */
export function missingEntities(entry: CatalogEntry): string[] {
  if (entry.params !== undefined) return [];
  return [...new Set([...Object.values(entry.bind.path), ...Object.values(entry.bind.body)])];
}
