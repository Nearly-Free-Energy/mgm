/**
 * Where an assisted run sends an investigation's data. Kept in a module that
 * imports nothing: `src/instrumentation.ts` reads it at start-up, and the
 * confirm step's module (`surface/assist-notice.ts`, which re-exports it)
 * reaches the runtime root through `assisted-model.ts`, so importing that one
 * from the start-up check loads the root mid-initialization. If this module
 * gains an import, check that `npm run build` and the browser smoke still start.
 */

export type AssistedRunDestination = "none" | "provider";

/**
 * What the installation's harness sends outside MGM when a provider is
 * registered. Set to "provider" by A3-12, which registers the first harness
 * that reaches a model (`REGISTERED_HARNESS_KINDS` holds "provider"). The
 * start-up check (`src/instrumentation.ts`, which imports this module and
 * not the step's) reads it for the line it logs about a configured key, which
 * is only logged when a key is set, and so only when the provider is
 * registered. The step itself follows the run's own
 * destination (`assistedRunFrom`).
 */
export const ASSISTED_RUN_DESTINATION: AssistedRunDestination = "provider";
