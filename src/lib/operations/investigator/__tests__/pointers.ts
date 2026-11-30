/**
 * A citation's RFC 6901 resolution as `fn_operation_result` judges it
 * (20261126210000: `fn_operation_pointer_target` and the citation form), for
 * the investigator's tests. It mirrors the SQL on purpose and does not reuse
 * `resolveEvidencePointer`, which the capture's own checks use, so a drift in
 * either shows. If the migration's pointer rules change, change this.
 */

/** The citation form: an evidence id, `#`, `/items` and one to five tokens. */
export const CITATION_FORM =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#(\/items(?:\/[A-Za-z0-9_-]{1,64}){1,5})$/;

/** The value the pointer names, `undefined` when it names nothing (a JSON null is `null`). */
export function pointerTarget(document: unknown, pointer: string): unknown {
  if (!pointer.startsWith("/")) return undefined;
  let at: unknown = document;
  for (const token of pointer.slice(1).split("/")) {
    if (Array.isArray(at)) {
      // An index is 0 or digits without a leading zero, below the length.
      if (!/^(0|[1-9][0-9]{0,5})$/.test(token) || Number(token) >= at.length) return undefined;
      at = at[Number(token)];
    } else if (at !== null && typeof at === "object" && Object.hasOwn(at, token)) {
      at = (at as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return at;
}

/** Every citation of a result: findings, supports, against and unavailable entries. */
export function citationsOf(result: {
  findings: { cites: string[] }[];
  hypotheses: { supports: string[]; against: string[] }[];
  unavailable: { cites: string[] }[];
}): string[] {
  return [
    ...result.findings.flatMap((f) => f.cites),
    ...result.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
    ...result.unavailable.flatMap((u) => u.cites),
  ];
}

/** The citations that do not resolve in `evidence` (record id to snapshot), with why. */
export function unresolved(citations: readonly string[], evidence: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  for (const citation of citations) {
    const form = CITATION_FORM.exec(citation);
    if (!form) problems.push(`${citation}: not of the citation form`);
    else if (!Object.hasOwn(evidence, form[1])) problems.push(`${citation}: not a record of the operation`);
    else if (pointerTarget(evidence[form[1]], form[2]) === undefined) problems.push(`${citation}: names nothing`);
  }
  return problems;
}
