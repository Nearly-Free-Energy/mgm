/**
 * The tools the installation's harness registers (#133 A3-1, A3-5, A3-8).
 *
 * Two tools are registered. The first is the fixed read of
 * `operations.investigation`, the only view of an investigation that the
 * assistant read list names (`src/lib/gui/assistant-reads.ts`, A3-5). Its
 * path parameters, the view's `[id]` (the microgrid) and `[operationId]`,
 * are filled from the run's scope, which the server chose from the operation
 * the operator started, so a model supplies no path, no view id and no link.
 * The second is the `investigate_stored` calculation (`calculations.ts`,
 * A3-7), which takes the rows this run's reads returned and nothing else; it
 * joined this list with A3-8, which wires the reader that feeds it
 * (`hostReadPort`, A3-6b) and the projection that cuts the view into its rows
 * (`src/lib/operations/assisted-projection.ts`). The registered harness is
 * still the scripted double (`src/lib/operations/assisted-wiring.ts`) and
 * nothing reaches a model. If a second view is marked for the assistant,
 * this list does not grow by itself: each tool is a reviewed addition here,
 * and `__tests__/registry.test.ts` pins the list.
 */
import type { ToolDef } from "./registry";

export const PRODUCTION_TOOLS: readonly ToolDef[] = [
  {
    kind: "view-read",
    id: "read_investigation",
    view: "operations.investigation",
    params: { id: "microgridId", operationId: "operationId" },
  },
  { kind: "calculation", id: "investigate_stored" },
];
