/**
 * The ids the investigation views, their actions and their links go by, and
 * the pages they live at. Pure, so the models, the loaders, the examples and
 * the contribution (../surface.ts) spell them one way.
 */
import type { Href } from "@/lib/gui/contract";

export const INVESTIGATIONS_VIEW = "operations.investigations";
export const INVESTIGATION_VIEW = "operations.investigation";
/**
 * The assistant's run of one investigation, a section under the page of
 * `operations.investigation` (#133 A3-10). A view of its own, and not fields
 * of that view, so that what an assistant reads of the investigation does not
 * change: an attached view that is not on the assistant read list is withheld
 * by the read interface (src/lib/gui/host/server/assistant-read.ts).
 */
export const INVESTIGATION_RUN_VIEW = "operations.investigation-run";

/** The actions' ids; OPERATIONS_SURFACE (../surface.ts) defines them. */
export const START_INVESTIGATION_ACTION = { id: "operations.start-investigation", title: "Start an investigation" } as const;
export const CANCEL_INVESTIGATION_ACTION = { id: "operations.cancel-investigation", title: "Cancel investigation" } as const;
export const CONTINUE_INVESTIGATION_ACTION = { id: "operations.continue-investigation", title: "Continue investigation" } as const;
/** The fourth, the assistant's one run of a running investigation (#133 A3-8). */
export const ASSIST_INVESTIGATION_ACTION = { id: "operations.assist-investigation", title: "Ask the assistant" } as const;

/** The link from one investigation back to the list. */
export const INVESTIGATIONS_LINK = "operations.investigations-list";

export const investigationsHref = (microgridId: string): Href => `/microgrids/${microgridId}/investigations`;
export const investigationHref = (microgridId: string, operationId: string): Href =>
  `/microgrids/${microgridId}/investigations/${operationId}`;
export const investigationRunHref = (microgridId: string, operationId: string): Href =>
  `/microgrids/${microgridId}/investigations/${operationId}/run`;
