"use client";

/**
 * Publishes a contributed view's model to useView() while its page is shown.
 * useView() reads it only while the pathname it was published for is
 * current, so a shell never shows a model after navigating away.
 *
 * Without `initial`, the view's title, trail and scope come from
 * contributedView over the provider's manifest. The (gui) layout's first
 * paint derives the same trail and scope without the model, so its title is
 * the nav entry's until this boundary publishes the model's
 * (resolveInitialView in ../server/render-view.tsx).
 *
 * ViewUnavailable is drawn instead where a view's page could not load its
 * model: renderView's refusal banner, and the (gui) group's not-found.tsx and
 * error.tsx for a page that is not found or throws. It publishes the view the shell
 * already shows with no view and no model, so the shell stops waiting for a
 * model that will not come, as it does after a soft navigation to that page.
 *
 * PageTrail is drawn by a page served outside the contract to name itself,
 * or the record it shows, at the end of the shell's context path (#238): the
 * path derived from the manifest stops at the current app, since it looks
 * nothing up (../shared/legacy-view.ts). It publishes the view the shell
 * already shows with its crumbs added, and no view and no model, so no
 * window bar appears. Its labels come from the page's own server render,
 * from a row the page read with the caller's client before drawing it; a
 * page passes nothing it would not show in its own body.
 */
import { useLayoutEffect, useMemo, type ReactNode } from "react";
import type { Href, InitialView, ViewModel } from "../../contract";
import { contributedView } from "../shared/legacy-view";
import { useKitState } from "./kit-provider";

type KitBoundaries = NonNullable<ReturnType<typeof useKitState>>["boundaries"];
import { usePathname } from "./navigation";

/** Withdraws a boundary only while it is still the published one, so an older one unmounting late leaves a newer one alone. */
function withdraw(boundaries: KitBoundaries | undefined, mine: object) {
  if (boundaries && boundaries.get() === mine) boundaries.set(null);
}

export function ViewBoundary(props: { initial?: InitialView; model: ViewModel; children?: ReactNode }) {
  const { model, children } = props;
  const state = useKitState();
  const setBoundary = state?.setBoundary;
  const boundaries = state?.boundaries;
  const manifest = state?.manifest ?? null;
  const pathname = usePathname();
  const initial = useMemo(
    () => props.initial ?? (manifest ? contributedView(pathname, model, manifest) : null),
    [props.initial, manifest, pathname, model],
  );
  useLayoutEffect(() => {
    if (!setBoundary || !initial) return;
    const mine = { pathname, initial, model };
    setBoundary(mine);
    return () => withdraw(boundaries, mine);
  }, [setBoundary, boundaries, pathname, initial, model]);
  return children ?? null;
}

export function ViewUnavailable(props: { children?: ReactNode }) {
  const state = useKitState();
  const setBoundary = state?.setBoundary;
  const boundaries = state?.boundaries;
  const view = state?.view ?? null;
  const pathname = usePathname();
  useLayoutEffect(() => {
    if (!setBoundary || !view) return;
    const mine = { pathname, initial: { ...view, view: null }, model: null };
    setBoundary(mine);
    return () => withdraw(boundaries, mine);
  }, [setBoundary, boundaries, pathname, view]);
  return props.children ?? null;
}

export function PageTrail(props: { crumbs: { label: string; href: Href }[] }) {
  const state = useKitState();
  const setBoundary = state?.setBoundary;
  const boundaries = state?.boundaries;
  const view = state?.view ?? null;
  const pathname = usePathname();
  // A server page's props arrive as a new array on each render; publish again only when they differ.
  const key = JSON.stringify(props.crumbs);
  useLayoutEffect(() => {
    if (!setBoundary || !view) return;
    const crumbs = JSON.parse(key) as { label: string; href: Href }[];
    const trail = [...view.trail, ...crumbs.filter((c) => c.label !== "" && !view.trail.some((t) => t.href === c.href))];
    const mine = { pathname, initial: { ...view, view: null, trail }, model: null };
    setBoundary(mine);
    return () => withdraw(boundaries, mine);
  }, [setBoundary, boundaries, pathname, view, key]);
  return null;
}
