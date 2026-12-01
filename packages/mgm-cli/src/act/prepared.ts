/**
 * What `POST /api/gui/prepare` answers (PreparedAction in the contract), read
 * as the CLI reads it: every field `mgm do` uses is checked here, and an
 * answer that fails is refused before anything is sent. The answer comes
 * from a remote, so the contract's type is only what it should be; this is
 * what it is.
 *
 * Code-owned with the rest of this folder (.github/CODEOWNERS): it is the
 * terminal's counterpart of the browser's action host
 * (src/lib/gui/host/client/action-host.tsx).
 */
import type { Confirm, Json, PreparedAction, Repeat } from "../../../../src/lib/gui/contract.ts";
import { CliError } from "../errors.ts";

/** The confirmation levels, weakest first (LEVEL_ORDER in action-host.tsx). */
export const LEVEL_ORDER: readonly Confirm[] = ["none", "confirm", "typed", "ceremony"];
const METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const REPEATS: readonly Repeat[] = ["safe", "keyed", "unsafe"];

export function isRecord(value: unknown): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === "string";
const isLevel = (value: unknown): value is Confirm => LEVEL_ORDER.includes(value as Confirm);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

/**
 * True for a write route on the installation: "/api/…", with no empty, "."
 * or ".." segment, no query, fragment or backslash (isApiPath in
 * src/lib/gui/host/shared/href.ts holds the host to the same).
 */
export function isWritePath(path: unknown): path is `/${string}` {
  if (!isString(path) || !path.startsWith("/api/") || /[?#\\]/.test(path)) return false;
  return path
    .slice(1)
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function ceremonyProblem(value: unknown): string | null {
  if (value === null) return null;
  if (!isRecord(value) || value.type !== "ceremony" || !isString(value.statement)) return "ceremony";
  if (!Array.isArray(value.facts) || !value.facts.every((f) => isRecord(f) && isString(f.label) && isRecord(f.value) && isString(f.value.text))) {
    return "ceremony.facts";
  }
  if (!strings(value.warnings)) return "ceremony.warnings";
  if (!Array.isArray(value.acknowledgements) || !value.acknowledgements.every((a) => isRecord(a) && isString(a.id) && isString(a.label))) {
    return "ceremony.acknowledgements";
  }
  if (value.typed !== undefined && !isString(value.typed)) return "ceremony.typed";
  if (value.digest !== undefined && !isString(value.digest)) return "ceremony.digest";
  return null;
}

function specProblem(value: unknown, asked: string): string | null {
  if (!isRecord(value) || value.type !== "spec") return "spec";
  if (value.id !== asked) return "spec.id (another action than the one asked for)";
  if (!isString(value.title) || !isLevel(value.confirm) || typeof value.inputVersion !== "number") return "spec";
  if (!isRecord(value.input)) return "spec.input";
  if (value.file !== undefined) {
    const file = value.file;
    if (!isRecord(file) || !isString(file.field) || !isString(file.label) || !strings(file.accept) || !Number.isSafeInteger(file.maxBytes) || (file.maxBytes as number) <= 0) {
      return "spec.file";
    }
  }
  return null;
}

/** The first field of `body` that is not as `mgm do` reads it, or null. */
function preparedProblem(body: unknown, asked: string): string | null {
  if (!isRecord(body) || body.type !== "prepared") return "type";
  const spec = specProblem(body.spec, asked);
  if (spec) return spec;
  if (!isLevel(body.confirm)) return "confirm";
  // The host may raise the action's level (a proposal), never lower it.
  if (LEVEL_ORDER.indexOf(body.confirm) < LEVEL_ORDER.indexOf((body.spec as { confirm: Confirm }).confirm)) return "confirm (weaker than the action's)";
  if (!METHODS.has(body.method as string)) return "method";
  if (!isWritePath(body.path)) return "path";
  if (!isRecord(body.bound) || !Object.values(body.bound).every(isString)) return "bound";
  const ceremony = ceremonyProblem(body.ceremony);
  if (ceremony) return ceremony;
  // The host gives every typed and ceremony action a ceremony, and a typed
  // one its name to type (ceremonyOf in src/lib/gui/host/server/prepare.ts),
  // and registration refuses a file at either level, since the multipart
  // body carries the file alone and no confirmation (surface.ts, `file`).
  // An answer otherwise would be confirmed with less than the page asks,
  // or sent without the confirmation its route reads. If the host comes to
  // allow either, revisit this and step.ts together.
  if (body.confirm === "typed" || body.confirm === "ceremony") {
    if (body.ceremony === null) return "ceremony (none, at the typed or ceremony level)";
    if (body.confirm === "typed" && (body.ceremony as { typed?: unknown }).typed === undefined) return "ceremony.typed (none, at the typed level)";
    if ((body.spec as { file?: unknown }).file !== undefined) return "spec.file (a file, at the typed or ceremony level)";
  }
  if (body.tone !== "neutral" && body.tone !== "danger") return "tone";
  if (!strings(body.prepareAgainOn) || body.prepareAgainOn.length > 8) return "prepareAgainOn";
  if (body.prepareWithValues !== undefined && body.prepareWithValues !== true) return "prepareWithValues";
  // Optional: an installation before 0.2.3 leaves it out.
  if (body.repeat !== undefined && !REPEATS.includes(body.repeat as Repeat)) return "repeat";
  return null;
}

/**
 * `body` as the prepared action `asked`, or bad_answer naming the first field
 * that is not as the contract says. Nothing is sent after a refusal here.
 */
export function parsePrepared(body: unknown, asked: string, installation: string, note: string | null = null): PreparedAction {
  const problem = preparedProblem(body, asked);
  if (problem === null) return body as unknown as PreparedAction;
  throw new CliError(
    "bad_answer",
    `${installation} answered /api/gui/prepare with something mgm cannot read (${problem}), so nothing was sent.${note ? ` ${note}` : ""}`,
  );
}

/** A record's entries in key order, so two records with the same entries compare equal. */
const sortedEntries = (record: Record<string, string>) => JSON.stringify(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Whether `next` prepares the same write as `prev` (action, method, route
 * and bound fields) at no weaker level: only then is it run as a new round
 * (sameAction in action-host.tsx).
 */
export function sameAction(prev: PreparedAction, next: PreparedAction): boolean {
  return (
    next.spec.id === prev.spec.id &&
    next.method === prev.method &&
    next.path === prev.path &&
    sortedEntries(next.bound) === sortedEntries(prev.bound) &&
    LEVEL_ORDER.indexOf(next.confirm) >= LEVEL_ORDER.indexOf(prev.confirm)
  );
}

/**
 * The keys the input schema marks `writeOnly` (secrets), at the top level or
 * in an anyOf, oneOf or allOf member, to a depth of 8 (fieldsOf in
 * action-host.tsx), and the top-level keys it requires.
 */
export function fieldsOf(input: Json): { writeOnly: string[]; required: string[]; titles: Record<string, string> } {
  const writeOnly: string[] = [];
  const titles: Record<string, string> = {};
  const collect = (node: Json, depth: number) => {
    if (!isRecord(node) || depth > 8) return;
    if (isRecord(node.properties)) {
      for (const [key, field] of Object.entries(node.properties)) {
        if (isRecord(field) && field.writeOnly === true && !writeOnly.includes(key)) {
          writeOnly.push(key);
          if (isString(field.title)) titles[key] = field.title;
        }
      }
    }
    for (const branch of ["anyOf", "oneOf", "allOf"]) {
      const members = node[branch];
      if (Array.isArray(members)) for (const member of members) collect(member, depth + 1);
    }
  };
  collect(input, 0);
  const required = isRecord(input) && strings(input.required) ? [...input.required] : [];
  return { writeOnly, required, titles };
}

/** `values` without `keys`. */
export function withoutKeys(values: Record<string, Json>, keys: readonly string[]): Record<string, Json> {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));
}
