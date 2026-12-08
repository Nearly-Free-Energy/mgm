/**
 * Checking a rule's parameters: a plain object with exactly the detector's
 * fields, each a number in its range. The ordering and can-it-fire checks
 * are each detector's own.
 */
import type { ParamsProblem } from "./types";

/** Readings in a row that confirm a change: RFC #454 § 4.4 allows 2 to 10. */
export const CONFIRMATIONS = { min: 2, max: 10 } as const;

/** Minutes after a resolve before the condition may open again. */
export const QUIET_MINUTES = { min: 5, max: 1440 } as const;

export type Range = { min: number; max: number; integer?: boolean };

/** The fields every detector takes. */
export const COMMON_FIELDS = {
  confirmations: { ...CONFIRMATIONS, integer: true },
  quietMinutes: { ...QUIET_MINUTES, integer: true },
} as const satisfies Record<string, Range>;

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw);

const inRange = (value: unknown, range: Range): ParamsProblem["problem"] | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return "not_a_number";
  if (range.integer && !Number.isInteger(value)) return "not_a_number";
  return value < range.min || value > range.max ? "out_of_range" : null;
};

/**
 * Reads `raw` as exactly the number fields in `fields` and the number lists
 * in `lists`, each held to its range. Returns the values, or the problems.
 */
export function readFields<F extends string, L extends string = never>(
  raw: unknown,
  fields: Record<F, Range>,
  lists: Record<L, Range & { minLength: number; maxLength: number }> = {} as Record<L, never>
): { values: Record<F, number> & Record<L, number[]>; problems: ParamsProblem[] } {
  const problems: ParamsProblem[] = [];
  const values = {} as Record<string, number | number[]>;
  if (!isRecord(raw)) return { values: values as never, problems: [{ field: "params", problem: "not_a_number" }] };
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(fields, key) && !Object.hasOwn(lists, key)) problems.push({ field: key, problem: "unknown" });
  }
  for (const [field, range] of Object.entries(fields) as [string, Range][]) {
    if (!Object.hasOwn(raw, field)) {
      problems.push({ field, problem: "missing" });
      continue;
    }
    const problem = inRange(raw[field], range);
    if (problem) problems.push({ field, problem });
    else values[field] = raw[field] as number;
  }
  for (const [field, range] of Object.entries(lists) as [string, Range & { minLength: number; maxLength: number }][]) {
    if (!Object.hasOwn(raw, field)) {
      problems.push({ field, problem: "missing" });
      continue;
    }
    const list = raw[field];
    if (!Array.isArray(list)) {
      problems.push({ field, problem: "not_a_number" });
      continue;
    }
    if (list.length < range.minLength || list.length > range.maxLength) {
      problems.push({ field, problem: "out_of_range" });
      continue;
    }
    const problem = list.map((item) => inRange(item, range)).find((found) => found !== null);
    if (problem) problems.push({ field, problem });
    else values[field] = [...(list as number[])];
  }
  return { values: values as Record<F, number> & Record<L, number[]>, problems };
}
