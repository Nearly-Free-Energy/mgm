/**
 * The unsupported-claim count of the rubric (docs/investigation-cases.md § 5
 * and § 6 items 3 and 5): a claim about the day with no figure or citation
 * behind it.
 *
 * It is zero by construction for a `site-day-result/1` document. A result
 * holds no free text and no figure of its own: its strings are closed codes
 * and citations, and its integers are indexes into its own lists
 * (docs/investigation-evidence.md rule N), so there is no claim in it for a
 * checker to find. `claimsOfResult` returns that empty list, and the count
 * over it is 0, which is what the deterministic arm and any agent that
 * proposes only `/1` documents score.
 *
 * The counter is a stub in the sense that matters: it takes the checker as a
 * parameter, so the narrative record (A3-15) can plug its own claim shape and
 * its own figure-against-citation verifier in without this module knowing
 * either. The manual arm's claims are written by a person and counted by the
 * scorer by hand (§ 5), and that count goes into the run record as given.
 *
 * What would make "structurally zero" wrong: `site-day-result` gaining a
 * string that is not a closed code or a citation (a `/2`), or a stored record
 * of free-text statements beside the result. Either needs a claim shape and a
 * checker here, and the zero for `/1` must not be read across to it. If
 * `siteDayResultSchema` ever accepts free text, `claimsOfResult` must stop
 * returning an empty list, or the test that pins it fails.
 *
 * Pure: no file, clock, network or model.
 */
import type { SiteDayResult } from "../site-day-result";

/** Decides whether one claim is supported (true) or not (false). */
export type ClaimChecker<Claim> = (claim: Claim) => boolean;

/** How many of `claims` the checker does not support. */
export function countUnsupportedClaims<Claim>(claims: readonly Claim[], isSupported: ClaimChecker<Claim>): number {
  return claims.filter((claim) => !isSupported(claim)).length;
}

/** The claims a `site-day-result/1` document makes: none, for the reasons above. */
// The parameter is the point of the signature: a result with free text would read its claims from it.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function claimsOfResult(_result: SiteDayResult): readonly never[] {
  return [];
}

/** The unsupported-claim count of a `/1` result: always 0, through the same counter a narrative record will use. */
export function unsupportedClaimsOfResult(result: SiteDayResult): number {
  return countUnsupportedClaims(claimsOfResult(result), () => true);
}
