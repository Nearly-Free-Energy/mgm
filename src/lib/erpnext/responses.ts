/**
 * What the ERPNext plugin's routes answer (RFC #494 § 4.3, § 14 amendment
 * 10), as plain JSON and a status, so a test reads them without a request
 * (the routes wrap them in NextResponse.json). The shapes are the GUI
 * host's: a success carries a `message` (invoke in
 * src/lib/gui/host/client/invoke.ts keeps its first 300 characters), and a
 * refusal `error`, `code` and `field` where the capability gives one.
 *
 * The words are fixed here, in ./errors.ts, ./connection-test.ts or in the
 * capability's refusal copy (./refusals.ts): never a database's message or
 * anything the books said.
 *
 * Pure: no clock, no database, no server-only import.
 */
import type { ConnectionSummary, ConnectionTestAnswer, MappingSummary } from "./capability";
import { describeFindings } from "./connection-test";
import { ERPNEXT_ERROR_MESSAGES } from "./errors";
import { describeMappingFindings } from "./mapping-check";
import type { ErpnextFailure } from "./refusals";

export type RouteAnswer = { status: number; body: Record<string, unknown> };

export const INVALID_ORGANIZATION: RouteAnswer = {
  status: 400,
  body: { error: "Invalid organization id — expected UUID.", code: "erpnext_invalid_org", field: "org_id" },
};

export function failureAnswer(failure: ErpnextFailure): RouteAnswer {
  return {
    status: failure.status,
    body: { error: failure.message, code: failure.code, ...(failure.field ? { field: failure.field } : {}) },
  };
}

export function savedAnswer(saved: ConnectionSummary): RouteAnswer {
  return {
    status: 200,
    body: {
      base_url: saved.baseUrl,
      company: saved.company,
      version: saved.version,
      verified: saved.verified,
      message: saved.verified
        ? "Saved. Nothing changed, so the connection is still tested."
        : "Saved. Test the connection before ERPNext records anything.",
    },
  };
}

/**
 * A saved mapping: its version (the same when nothing changed) and how many
 * cost centres and tier items it holds. Saving calls no books, so the
 * message says how to check it.
 */
export function mappingSavedAnswer(saved: MappingSummary): RouteAnswer {
  return {
    status: 200,
    body: {
      version: saved.version,
      cost_centers: saved.costCenters,
      tier_items: saved.tierItems,
      message: "Saved. Test the connection to check the mapping against the books.",
    },
  };
}

/** What a test recorded, in words a client reads without knowing booleans' meaning here. */
function recordedOf(recorded: boolean | null): "verified" | "unverified" | "unchanged" {
  if (recorded === null) return "unchanged";
  return recorded ? "verified" : "unverified";
}

/**
 * A test's answer: 200 when it passed; 422 `erpnext_setup_incomplete` when
 * the books answered and are not set up for MGM, with each finding; 502
 * `erpnext_test_failed` when a call to the books failed, with the books'
 * error as `reason`, a closed code (./errors.ts), and `stage` the part it
 * failed in (`connection` or `mapping`); 422 `erpnext_mapping_incomplete`
 * when the connection passed and the saved mapping names records the books
 * do not hold or cannot use, with each in `mapping.findings`
 * (./mapping-check.ts). Each says what was recorded for the connection:
 * verified, unverified, or unchanged when the failure said nothing certain
 * (connection-test.ts verificationOf); the mapping's part changes nothing
 * recorded. 503 `erpnext_test_unavailable` with `stage` `mapping` when the
 * mapping's check stopped on something that is not the books' error, after
 * the connection's result was recorded. Each carries the mapping's part as
 * `mapping`.
 */
export function testAnswer(answer: ConnectionTestAnswer): RouteAnswer {
  const recorded = recordedOf(answer.recorded);
  const findings = answer.findings;
  const mapping = answer.mapping;
  if (answer.passed) {
    return {
      status: 200,
      body: {
        passed: true,
        findings,
        recorded,
        mapping,
        message:
          mapping.state === "checked"
            ? "The connection works, the books are set up for MGM, and they hold everything the mapping names."
            : "The connection works, and the books are set up for MGM. Save the account mapping next.",
      },
    };
  }
  if (mapping.state === "unavailable") {
    return {
      status: 503,
      body: {
        passed: false,
        findings,
        recorded,
        mapping,
        error: "The connection works, but the mapping's check stopped on something unexpected. Try again later.",
        code: "erpnext_test_unavailable",
        stage: "mapping",
      },
    };
  }
  if (mapping.state === "checked" && mapping.error) {
    return {
      status: 502,
      body: {
        passed: false,
        findings,
        recorded,
        mapping,
        error: `${ERPNEXT_ERROR_MESSAGES[mapping.error]} The connection works; the mapping could not be checked.`,
        code: "erpnext_test_failed",
        stage: "mapping",
        reason: mapping.error,
      },
    };
  }
  if (mapping.state === "checked") {
    // Whole within the host's 300 characters for every set of fields
    // (MAPPING_FIELD_WORDS, __tests__/responses.test.ts).
    return {
      status: 422,
      body: {
        passed: false,
        findings,
        recorded,
        mapping,
        error: `The connection works, but the books cannot take what the mapping names for ${describeMappingFindings(mapping.findings)}.`,
        code: "erpnext_mapping_incomplete",
      },
    };
  }
  // Whole within the host's 300 characters for every combination a test
  // can report (CONNECTION_FINDINGS, __tests__/responses.test.ts).
  const found = describeFindings(findings);
  if (answer.error) {
    return {
      status: 502,
      body: {
        passed: false,
        findings,
        recorded,
        mapping,
        error: found ? `${ERPNEXT_ERROR_MESSAGES[answer.error]} Found before it stopped: ${found}` : ERPNEXT_ERROR_MESSAGES[answer.error],
        code: "erpnext_test_failed",
        stage: "connection",
        reason: answer.error,
      },
    };
  }
  return {
    status: 422,
    body: {
      passed: false,
      findings,
      recorded,
      mapping,
      error: `The books are not set up for MGM yet. ${found}`,
      code: "erpnext_setup_incomplete",
    },
  };
}
