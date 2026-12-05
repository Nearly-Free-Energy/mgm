"use client";

/**
 * Gridtop's View: the kit's view, told when Gridtop's window bar
 * (./shell/window-bar.tsx) already draws the page's title, subtitle,
 * actions, links and tabs, so each is shown once and the page keeps one h1
 * (for screen readers only, from the kit's header) (#238).
 */
import type { ViewModel, ViewProps, ViewState } from "@/lib/gui/contract";
import type { SyncNode } from "@/lib/gui/contract-react";
import { kit } from "@/lib/gui/kit";
import { drawnBespoke } from "./renderers";

/**
 * Whether the window bar draws `model`'s header: it is the page's own view
 * (named by the view the layout resolved, so the first paint already agrees
 * with the bar, or by the model the page published), and Gridtop does not
 * draw it with a renderer that places its own controls, for which the bar
 * leaves them out. With no page view (the conformance harness, a view drawn
 * inside another) the kit's view keeps its whole header. This follows when
 * WindowBar shows a bar and its controls; if that changes, revisit.
 *
 * Two things this gives up, on purpose:
 * - Until the page hydrates, its subtitle, actions and links are drawn
 *   nowhere: the bar draws them from the model the page's ViewBoundary
 *   publishes after hydration, and the layout's initial view
 *   (resolveInitialView) loads no model. The bar holds the subtitle's line,
 *   so the page does not move when they arrive. Drawing the header on the
 *   server paint instead would show the title twice and move the page up on
 *   hydration. If the initial view ever carries the model's subtitle and
 *   links, draw them in the bar's first paint.
 * - The bar reads the model the page published, not a live view's refreshed
 *   one, so for a live model drawn here its subtitle and actions' enabled
 *   state are those of the first load. Only the fallbacks of the two live
 *   views (billing.period-review, billing.send-queue, when Gridtop cannot read
 *   their ext) reach here with `live`; if a live view without a bespoke
 *   renderer is contributed, publish its refreshed model to the bar.
 */
export function inWindowBar(page: Pick<ViewState, "view" | "model">, model: Pick<ViewModel, "view" | "ext">): boolean {
  return (page.view === model.view || page.model?.view === model.view) && !drawnBespoke(model);
}

export function GridtopView({ model }: ViewProps): SyncNode {
  const page = kit.useView();
  return <kit.KitView model={model} headerInShell={inWindowBar(page, model)} />;
}
