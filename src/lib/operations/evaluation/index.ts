/**
 * The evaluation library of #133 A3: the rubric (`score`), the run record the
 * three arms write, the expectations and case days parsed from
 * docs/investigation-cases.md, the unsupported-claim counter, citation
 * support, the manual arm's answer form and the evidence packet. Pure and
 * model-free; see each module's header for what it holds and what would make
 * it wrong. The runner that does the file, clock and network work is
 * scripts/evaluation/.
 */
export * from "./citation-support";
export * from "./expectations";
export * from "./manual-form";
export * from "./packet";
export * from "./run-record";
export * from "./score";
export * from "./unsupported-claims";
