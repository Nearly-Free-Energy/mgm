/**
 * The evidence of every investigation case, captured as the operations step
 * would store it, for the investigator's tests: the case is rebuilt exactly
 * as the regeneration test rebuilds it (its pins and its stubs), nothing is
 * copied. A helper for cases.test.ts and cases.db.test.ts, not production
 * code.
 */
import { CASES, type CaseId, type InvestigationCase } from "@/lib/metering/__tests__/investigation-cases.pins";
import { captureCase } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { SiteDayCapture, SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import type { EvidenceRecord } from "../index";

/** A stand-in for the id the database gives a stored record: one per case, valid as a citation's. */
export const evidenceIdOf = (id: CaseId): string =>
  `00000000-0000-4000-8000-00000000e1${id.slice(1).padStart(2, "0")}`;

export type CapturedCase = {
  c: InvestigationCase;
  capture: SiteDayCapture;
  snapshot: SiteDayEvidence;
  records: EvidenceRecord[];
};

/** Every case's capture. Call with the clock faked at `CASE_NOW`. */
export async function captureAllCases(): Promise<Record<CaseId, CapturedCase>> {
  const captured: Partial<Record<CaseId, CapturedCase>> = {};
  for (const c of CASES) {
    const capture = await captureCase(c);
    if (capture.outcome === "access_refused") throw new Error(`${c.id} was refused access`);
    captured[c.id] = {
      c,
      capture,
      snapshot: capture.snapshot,
      records: [{ id: evidenceIdOf(c.id), snapshot: capture.snapshot }],
    };
  }
  return captured as Record<CaseId, CapturedCase>;
}
