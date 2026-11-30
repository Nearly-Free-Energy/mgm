/**
 * The tools the installation's harness registers (#133 A3-1).
 *
 * Empty on purpose. `operations.investigation` is not on the assistant read
 * list yet, so no view-read tool may name it: A3-5 lists the view and marks
 * it, and the pull request that does adds its tool here and changes the
 * emptiness test in `__tests__/registry.test.ts`. The `investigate_stored`
 * calculation is bound (`calculations.ts`, A3-7) but joins here with the
 * view-read tool, since it takes the rows that tool returns. The scripted
 * double over this empty list is what the installation registers
 * (`src/lib/operations/assisted-wiring.ts`): a run of it stops at its first
 * tool call.
 */
import type { ToolDef } from "./registry";

export const PRODUCTION_TOOLS: readonly ToolDef[] = [];
