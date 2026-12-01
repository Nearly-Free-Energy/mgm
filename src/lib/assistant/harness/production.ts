/**
 * The tools the installation's harness registers (#133 A3-1).
 *
 * Empty on purpose. `operations.investigation` is not on the assistant read
 * list yet, so no view-read tool may name it: A3-5 lists the view and marks
 * it, and the pull request that does adds its tool here and changes the
 * emptiness test in `__tests__/registry.test.ts`. The `investigate_stored`
 * calculation joins in A3-7, once the evidence it reads arrives as rows from a
 * read of that view. Nothing imports this module yet.
 */
import type { ToolDef } from "./registry";

export const PRODUCTION_TOOLS: readonly ToolDef[] = [];
