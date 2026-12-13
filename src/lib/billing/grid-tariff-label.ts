/**
 * A grid tariff version's label: the day it takes effect, as YYYY-MM-DD.
 * Its microgrid has at most one version starting on a day (the route's 409,
 * and grid_tariffs' unique key), so the label names one version. Deleting a
 * version asks for it typed (#310): the delete route checks it, the
 * `billing.grid-tariff-delete` prepare asks for it, and the Rates page's
 * dialog (GridTariffEditor) sends it. All three read it from here.
 *
 * Client-safe: no imports.
 */
export const gridTariffLabel = (tariff: { effective_from: string }): string => tariff.effective_from;

/** What the person is asked to type, in the route's 428 and the Rates page's dialog. */
export const typeTheGridTariffLabel = (label: string): string =>
  `Type the version's start date, ${label}, to delete it.`;
