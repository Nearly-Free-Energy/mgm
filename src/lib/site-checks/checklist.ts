/**
 * A checklist file, as the import takes it (RFC #525; docs/site-checks.md
 * § 4 and slice 1):
 *
 *   { "name": text, "version": text,
 *     "lines": [ { "ref", "section", "title", "what", "look_for",
 *                  "reading"?: { "unit", "min"?, "max"? } } ] }
 *
 * Keys it does not know, on the checklist or on a line, are dropped, so a
 * file kept with notes of its own imports as it is. The bounds are
 * fn_site_checks_import's (20261221100000), which checks them again and is
 * the authority; this parse lets the route name the line at fault before
 * anything is sent to the database. If either side's bounds change, change
 * the other with them (checklist.test.ts holds this side to them).
 *
 * And the status a reading suggests (ADR-013 decision 4): the engineer sets
 * the status, MGM only suggests it from a numeric reading and the line's
 * limits.
 *
 * Client-safe: its only runtime import is zod.
 */
import { z } from "zod";

export const CHECKLIST_MAX_LINES = 500;
export const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

const trimmed = (field: string, min: number, max: number) =>
  z
    .string({ error: `${field} must be text.` })
    .transform((s) => s.trim())
    .refine((s) => s.length >= min && s.length <= max, {
      error: min > 0 ? `${field} is ${min} to ${max} characters.` : `${field} is at most ${max} characters.`,
    });

const Reading = z.object({
  unit: trimmed("reading.unit", 1, 16),
  min: z.number({ error: "reading.min must be a number." }).nullable().optional(),
  max: z.number({ error: "reading.max must be a number." }).nullable().optional(),
});

const Line = z.object({
  ref: trimmed("ref", 1, 20).refine((s) => REF_PATTERN.test(s), {
    error: "ref is letters, digits, dots, hyphens or underscores, starting with a letter or digit, at most 20.",
  }),
  section: trimmed("section", 1, 200),
  title: trimmed("title", 1, 300),
  what: trimmed("what", 0, 2000),
  look_for: trimmed("look_for", 0, 2000),
  reading: Reading.nullable().optional(),
});

export const ChecklistFile = z.object({
  name: trimmed("name", 1, 200),
  version: trimmed("version", 1, 40),
  lines: z
    .array(Line, { error: "lines must be a list." })
    .min(1, { error: "A checklist has at least one line." })
    .max(CHECKLIST_MAX_LINES, { error: `A checklist has at most ${CHECKLIST_MAX_LINES} lines.` }),
});
export type ChecklistFile = z.infer<typeof ChecklistFile>;

export type ChecklistProblem = { ok: false; message: string };

/**
 * Reads a checklist file's text: JSON of the shape above, every reference
 * once, each reading's minimum not above its maximum. The message names the
 * line (counted from 1) a problem is on.
 */
export function parseChecklist(text: string): { ok: true; checklist: ChecklistFile } | ChecklistProblem {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, message: "The file is not JSON." };
  }
  const parsed = ChecklistFile.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue.path[0] === "lines" && typeof issue.path[1] === "number" ? `Line ${issue.path[1] + 1}: ` : "";
    return { ok: false, message: `${at}${issue.message}` };
  }
  const seen = new Set<string>();
  for (const [index, line] of parsed.data.lines.entries()) {
    if (seen.has(line.ref)) return { ok: false, message: `Line ${index + 1}: the reference ${line.ref} is used twice.` };
    seen.add(line.ref);
    const { min, max } = line.reading ?? {};
    if (min != null && max != null && min > max) {
      return { ok: false, message: `Line ${index + 1}: the reading's minimum is above its maximum.` };
    }
  }
  return { ok: true, checklist: parsed.data };
}

/**
 * The status a reading suggests against a line's limits: "fails" outside
 * them, "meets" within them, null when there is no reading or no limit to
 * read it against. A suggestion only: the run page shows it beside the
 * buttons and the engineer chooses.
 */
export function suggestStatus(
  reading: number | null | undefined,
  limits: { min: number | null; max: number | null },
): "meets" | "fails" | null {
  if (reading === null || reading === undefined || !Number.isFinite(reading)) return null;
  if (limits.min === null && limits.max === null) return null;
  if (limits.min !== null && reading < limits.min) return "fails";
  if (limits.max !== null && reading > limits.max) return "fails";
  return "meets";
}

/** The limit as the run page and the print view write it: "376 to 424 V", "at most 3 V", "at least 1 MΩ", or the unit alone. */
export function limitText(unit: string | null, min: number | null, max: number | null): string | null {
  if (unit === null) return null;
  if (min !== null && max !== null) return `${min} to ${max} ${unit}`;
  if (max !== null) return `at most ${max} ${unit}`;
  if (min !== null) return `at least ${min} ${unit}`;
  return unit;
}
