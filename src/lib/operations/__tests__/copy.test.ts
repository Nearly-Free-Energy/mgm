/**
 * The words for an assisted step's stops (#133 A3-8): one line for every
 * closed reason the harness can stop for and for the database refusing a
 * proposal, and none that carries a value a model or a vendor wrote.
 */
import { describe, expect, it } from "vitest";
import { STOP_REASONS } from "@/lib/assistant/harness/ports";
import { STOP_WORDS, UNKNOWN_STOP_WORDS, wordsFor } from "../copy";

describe("STOP_WORDS", () => {
  it("has words for every reason the harness stops for, and for a proposal the database refuses, and for nothing else", () => {
    expect(Object.keys(STOP_WORDS).sort()).toEqual([...STOP_REASONS, "proposal_refused"].sort());
  });

  it("is fixed text: lower case, no placeholder, one clause for each, and a generic line for a reason a newer version adds", () => {
    for (const [reason, words] of Object.entries(STOP_WORDS)) {
      expect(words, reason).toMatch(/^[a-z][^.{}$]+$/);
    }
    expect(wordsFor(STOP_WORDS, "something_new", UNKNOWN_STOP_WORDS)).toBe(UNKNOWN_STOP_WORDS);
    expect(wordsFor(STOP_WORDS, "constructor", UNKNOWN_STOP_WORDS)).toBe(UNKNOWN_STOP_WORDS);
  });
});
