"use client";

/**
 * The kit's generic renderer for the five view kinds. A GUI may use it as its
 * View. Values print the text the server formatted; writes go only through
 * kit.act. A kind this kit does not know renders as RawView.
 *
 * Collections follow the CLAUDE.md design rules: totals sit below the rows,
 * never as a row (rule 4); at zero rows the empty state owns the create
 * action and the filters stay hidden unless another filter has rows (rule 6).
 * Priority-3 columns hide under 600 px but stay in the DOM (decision 16 on #115).
 * Views attached as tiles are loaded and drawn below the page's body (Tiles);
 * the others are listed as links.
 */
import { Component, Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LOCAL_DATE_TIME_OPTS } from "@/components/format/local-date-time";
import { LocalDate } from "@/components/format/local-date";
import { Chip, type ChipProps } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import type { ActionResult, Column, ComposeOf, ActionRef, EmbedOf, EmbeddedView, Inline, LiveState, ModelOf, Rich, ViewModel, ViewProps } from "../contract";
import { isHref } from "../host/shared/href";
import { useKitState } from "../host/client/kit-provider";
import { act, loadView } from "../host/client/kit-runtime";
import { useLive } from "../host/client/live";
import { Link, usePathname } from "../host/client/navigation";
import { RawViewAt } from "./raw-view";
import { Value, ageText, linksItself } from "./value";
import { ActionButton, BUTTON, HeadingAt, LinkItem, ViewHeader } from "./view-parts";

type Ages = Pick<LiveState, "ageSeconds" | "stale">;

const NUMERIC = new Set(["number", "percent", "money", "energy", "power"]);
const LOW_PRIORITY = "hidden min-[600px]:table-cell";
const CELL = "px-2 py-1.5 align-top";

/**
 * `headerInShell`: the GUI's shell draws this page view's title, subtitle,
 * actions, links and the views attached as tabs (a window bar), so the
 * header keeps only a visually hidden heading and the notice. A GUI passes
 * it from its own View.
 *
 * `section`: the view is drawn as a section of another page, below that
 * page's own h1, so its title is an h2 and its record sections', tiles' and
 * embedded views' titles h3. It still loads and polls as a page view does
 * (tiles, live, embeds); only the heading levels move down one, all of them
 * (#238).
 */
export function KitView({ model, headerInShell, section }: ViewProps & { headerInShell?: boolean; section?: boolean }) {
  return <KitViewAt model={model} depth={0} headingDepth={section === true ? 1 : 0} headerInShell={headerInShell} />;
}

/** `headingDepth` sets the heading levels only, and defaults to `depth`. */
function KitViewAt({
  model,
  depth,
  headingDepth = depth,
  headerInShell,
}: {
  model: ViewModel;
  depth: number;
  headingDepth?: number;
  headerInShell?: boolean;
}) {
  // An embedded view is drawn from its own model and does not poll the page's path.
  const own = useMemo(() => (depth === 0 ? model : { ...model, live: undefined }), [model, depth]);
  const live = useLive(own);
  const m = live.model;
  // Tiles are loaded and drawn below the body; the host lists none on a view
  // loaded inside another, so a tile never loads tiles of its own.
  const tiles = depth === 0 ? m.attached.filter((a) => a.hint === "tile") : [];
  // A page with tiles draws its empty state at the tiles' full width, so the
  // two line up instead of a centred card above a left-aligned grid (#238).
  const body = renderBody(m, live, depth, tiles.length > 0, headingDepth);
  if (body === null) return <RawViewAt model={m} depth={headingDepth} />;
  const hide = m.kind === "collection" && m.body.rows.length === 0 ? m.body.empty.action?.action : undefined;
  const inShell = depth === 0 && headerInShell === true;
  // The shell draws views attached as tabs among its own tabs.
  const attached = m.attached.filter((a) => !(inShell && a.hint === "tab") && !tiles.includes(a));
  return (
    <article className="flex flex-col gap-4" data-gui-view={m.view} data-gui-kind={m.kind}>
      <ViewHeader model={m} depth={headingDepth} hide={hide} inShell={inShell} />
      {body}
      {tiles.length > 0 && <Tiles tiles={tiles} page={model} headingDepth={headingDepth} />}
      {attached.length > 0 && (
        <nav aria-label="Related views">
          <ul className="flex flex-wrap gap-3 text-dense">
            {attached.map((a) => (
              <li key={a.view}>
                <Link href={a.href}>{a.title}</Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </article>
  );
}

type Attached = ViewModel["attached"][number];

/** Shows `fallback` once anything inside throws while rendering. */
class TileBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const TILE_NOT_LOADED = "This tile could not be loaded.";

/**
 * The views attached as tiles (Today's, org.today), each loaded with
 * loadView after the first paint and drawn one level deep in a card of its
 * own, in the order the host lists them. A tile that cannot be loaded or
 * drawn shows why in its place, so the page and the other tiles stay.
 *
 * Each loads again whenever the page's model says something new (after a
 * refresh or an action whose answer differs), compared by its content, not
 * by the object: a renderer that copies the model on every render (as
 * `{ ...model, live: undefined }` does) must not reload the tiles each time.
 * A refresh whose answer is the same as the last leaves them as they are.
 */
function Tiles({ tiles, page, headingDepth }: { tiles: Attached[]; page: ViewModel; headingDepth: number }) {
  const pageKey = useMemo(() => JSON.stringify(page), [page]);
  return (
    // Two columns only for two tiles or more: a single tile spans the page.
    <section aria-label="At a glance" className={cn("grid grid-cols-1 gap-4", tiles.length > 1 && "min-[600px]:grid-cols-2")}>
      {tiles.map((tile) => (
        <Tile key={`${tile.view} ${tile.href}`} entry={tile} pageKey={pageKey} headingDepth={headingDepth} />
      ))}
    </section>
  );
}

/** `headingDepth` is the page's: the tile's title is one level below the page's title. */
function Tile({ entry, pageKey, headingDepth }: { entry: Attached; pageKey: string; headingDepth: number }) {
  const [loaded, setLoaded] = useState<{ load: number; out: ViewModel | ActionResult } | null>(null);
  const loads = useRef(0);
  useEffect(() => {
    let current = true;
    const load = ++loads.current;
    loadView(entry.href).then(
      (out) => current && setLoaded({ load, out }),
      () => current && setLoaded({ load, out: { type: "result", ok: false, status: 0, code: "network", message: TILE_NOT_LOADED } }),
    );
    return () => {
      current = false;
    };
    // `pageKey` is read only as a signal: a page model that says something new loads the tile again.
  }, [entry.href, pageKey]);

  const heading = (
    <HeadingAt level={headingDepth + 2} className="text-title font-semibold text-foreground">
      {entry.title}
    </HeadingAt>
  );
  const note = (text: string) => (
    <div className="flex flex-col gap-2">
      {heading}
      <p role="status" className="text-dense text-muted-foreground">
        {text}
      </p>
    </div>
  );
  let body: ReactNode;
  if (loaded === null) {
    body = (
      <div className="flex flex-col gap-2">
        {heading}
        <div role="status" aria-busy="true" aria-label={`Loading ${entry.title}`} className="h-32 motion-safe:animate-pulse rounded-md bg-muted" />
      </div>
    );
  } else if (loaded.out.type !== "view") {
    body = note(loaded.out.ok ? TILE_NOT_LOADED : loaded.out.message);
  } else {
    body = (
      // Keyed by the load, so a tile that failed to draw is tried again with the next answer.
      <TileBoundary key={loaded.load} fallback={note(TILE_NOT_LOADED)}>
        <KitViewAt model={loaded.out} depth={1} headingDepth={headingDepth + 1} />
      </TileBoundary>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" data-gui-tile={entry.view}>
      {body}
      {/* The tile's heading shows the title above, while it loads, once it
          has loaded (the loaded view's own heading) and when it failed, and a
          title set mid-sentence would read "Open Current billing periods"
          (#238); it stays in the accessible name, which starts with the
          visible "Open". */}
      <Link href={entry.href} className="inline-flex items-center self-start text-dense text-primary hover:underline">
        <span aria-hidden="true">Open</span>
        <span className="sr-only">{`Open ${entry.title}`}</span>
      </Link>
    </div>
  );
}

function renderBody(model: ViewModel, ages: Ages, depth: number, wide = false, headingDepth = depth): ReactNode | null {
  switch (model.kind) {
    case "collection":
      return <Collection body={model.body} ages={ages} wide={wide} />;
    case "record":
      return <RecordBody body={model.body} ages={ages} depth={headingDepth} />;
    case "metrics":
      return <Metrics body={model.body} ages={ages} />;
    case "feed":
      return <Feed model={model} ages={ages} depth={depth} headingDepth={headingDepth} />;
    case "flow":
      return <Flow body={model.body} />;
    default:
      return null;
  }
}

const ROW_LINK = "inline-flex items-center";

/** `wide`: the empty state spans the page instead of a centred card (a page with tiles). */
function Collection({ body, ages, wide = false }: { body: ModelOf<"collection">["body"]; ages: Ages; wide?: boolean }) {
  const empty = body.rows.length === 0;
  const filters = body.filters ?? [];
  // At zero rows a filter with no count counts as empty (rule 6): the server sends counts to keep filters.
  const showFilters = filters.length > 0 && (!empty || filters.some((f) => !f.current && (f.count ?? 0) > 0));
  const controls = body.rows.some((row) => row.actions.length > 0 || (row.links?.length ?? 0) > 0);
  const cell = (c: Column) => cn(CELL, NUMERIC.has(c.type) && "text-right", c.priority === 3 && LOW_PRIORITY);
  // The row link goes in the first column that stays visible under 600 px.
  // Its inline-flex class brings it under the 44 px touch rule in
  // globals.css, which finds links by that class; if the rule stops doing
  // so, give the link its own touch height.
  const linkAt = Math.max(0, body.columns.findIndex((c) => c.priority !== 3));
  return (
    <section className="flex flex-col gap-3">
      {showFilters && (
        <nav aria-label="Filters">
          <ul className="flex flex-wrap gap-2 text-dense">
            {filters.map((f) => (
              <li key={f.href}>
                <Link href={f.href} current={f.current} className={cn("rounded-pill px-2 py-0.5", f.current && "bg-muted font-semibold")}>
                  {f.label}
                  {f.count !== undefined && ` (${f.count})`}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {empty ? (
        <EmptyState
          className={wide ? "mx-0 max-w-none" : undefined}
          title={body.empty.title}
          body={body.empty.text ?? null}
          cta={body.empty.action && <ActionButton actionRef={body.empty.action} />}
        />
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-dense">
            <thead>
              <tr className="text-caption font-semibold uppercase text-muted-foreground">
                {body.columns.map((c) => (
                  <th key={c.key} scope="col" className={cn(cell(c), !NUMERIC.has(c.type) && "text-left")}>
                    {c.label}
                  </th>
                ))}
                {controls && (
                  <th scope="col" className={CELL}>
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {body.rows.map((row) => (
                <tr key={row.id} className="border-t border-border">
                  {body.columns.map((c, i) => {
                    const value = row.cells[c.key];
                    const shown = value && <Value value={value} live={ages} />;
                    return (
                      <td key={c.key} className={cell(c)}>
                        {i === linkAt && row.href && !linksItself(value) ? <Link href={row.href} className={ROW_LINK}>{shown}</Link> : shown}
                      </td>
                    );
                  })}
                  {controls && (
                    <td className={CELL}>
                      <div className="flex flex-wrap gap-2">
                        {row.actions.map((ref, i) => (
                          <ActionButton key={`${ref.action}-${i}`} actionRef={ref} />
                        ))}
                        {row.links?.map((link) => <LinkItem key={link.id} link={link} />)}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!empty && body.totals && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border pt-2 text-dense" data-gui-totals="">
          <span className="font-semibold text-foreground">Total</span>
          {body.columns
            .filter((c) => body.totals?.[c.key])
            .map((c) => (
              <span key={c.key} className="inline-flex gap-1">
                <span className="text-muted-foreground">{c.label}</span>
                <Value value={body.totals![c.key]} live={ages} />
              </span>
            ))}
        </div>
      )}
      {!empty && body.next && <Link href={body.next}>More</Link>}
    </section>
  );
}

function RecordBody({ body, ages, depth }: { body: ModelOf<"record">["body"]; ages: Ages; depth: number }) {
  return body.sections.map((section, i) => (
    <section key={i} className="flex flex-col gap-2">
      {section.title && <HeadingAt level={depth + 2} className="text-body font-semibold text-foreground">{section.title}</HeadingAt>}
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-dense min-[600px]:grid-cols-[minmax(0,14rem)_1fr]">
        {section.fields.map((field) => (
          <Fragment key={field.key}>
            <dt className="text-muted-foreground">{field.label}</dt>
            <dd className="text-foreground">
              <Value value={field.value} live={ages} />
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  ));
}

function Metrics({ body, ages }: { body: ModelOf<"metrics">["body"]; ages: Ages }) {
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 min-[600px]:grid-cols-3">
        {body.tiles.map((tile) => (
          <li key={tile.key} className="flex flex-col gap-1 rounded-md border border-border bg-card p-3" data-gui-tile={tile.key}>
            <span className="text-caption font-semibold uppercase text-muted-foreground">{tile.label}</span>
            <span className="text-headline font-semibold text-foreground">
              <Value value={tile.value} live={ages} />
            </span>
            {tile.status && <Value value={tile.status} live={ages} />}
            {tile.hint && <span className="text-caption text-muted-foreground">{tile.hint}</span>}
          </li>
        ))}
      </ul>
      {body.series?.map((series) => <Series key={series.key} series={series} />)}
    </>
  );
}

type SeriesOf = NonNullable<ModelOf<"metrics">["body"]["series"]>[number];

/** A sparkline drawn without a chart library; a null point breaks the line. The points stay readable in a table. */
function Series({ series }: { series: SeriesOf }) {
  const values = series.points.flatMap(([, v]) => (v === null ? [] : [v]));
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const last = Math.max(series.points.length - 1, 1);
  let path = "";
  let pen = false;
  series.points.forEach(([, v], i) => {
    if (v === null) return void (pen = false);
    path += `${pen ? "L" : "M"}${((i / last) * 100).toFixed(2)} ${(22 - ((v - min) / span) * 20).toFixed(2)} `;
    pen = true;
  });
  return (
    <figure className="flex flex-col gap-1" data-gui-series={series.key}>
      <figcaption className="text-dense text-muted-foreground">
        {series.label} ({series.unit})
      </figcaption>
      <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="h-8 w-full text-primary" aria-hidden="true">
        <path d={path.trim()} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <details>
        <summary className="text-caption text-muted-foreground">Points</summary>
        <div className="relative overflow-x-auto">
          <table className="text-dense">
            <thead>
              <tr>
                <th scope="col" className={cn(CELL, "text-left")}>Time</th>
                <th scope="col" className={cn(CELL, "text-right")}>{series.unit}</th>
              </tr>
            </thead>
            <tbody>
              {series.points.map(([at, v], i) => (
                <tr key={i}>
                  <td className={CELL}>
                    <PointTime at={at} />
                  </td>
                  <td className={cn(CELL, "text-right")}>{v === null ? "—" : String(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;

/**
 * A point's time. A timestamp is shown through the format primitive in the
 * organization's time zone, so the server and the browser print the same
 * text; with no organization zone it falls back to the viewer's. Any other
 * label prints as given.
 */
function PointTime({ at }: { at: string }) {
  const org = useKitState()?.manifest?.org;
  if (!ISO_TIME.test(at) || Number.isNaN(Date.parse(at))) return at;
  const timeZone = org?.timezone ?? undefined;
  return <LocalDate value={at} opts={{ ...LOCAL_DATE_TIME_OPTS, timeZone }} suppressHydrationWarning={!timeZone} />;
}

function Feed({ model, ages, depth, headingDepth }: { model: ModelOf<"feed">; ages: Ages; depth: number; headingDepth: number }) {
  const { body } = model;
  return (
    <section className="flex flex-col gap-3">
      <ol className="flex flex-col gap-3" aria-busy={body.busy || undefined}>
        {body.entries.map((entry) => {
          const age = ages.ageSeconds({ t: "text", text: "", at: entry.at });
          return (
            <li key={entry.id} className="flex flex-col gap-1 border-b border-border pb-2" data-gui-author={entry.author.kind}>
              <p className="text-caption text-muted-foreground">
                <span className="font-semibold text-foreground">{entry.author.name}</span>
                {age !== null && ` · ${ageText(age)}`}
              </p>
              <RichText rich={entry.text} ages={ages} />
              {entry.embed && <Embed embed={entry.embed} ages={ages} depth={depth} headingDepth={headingDepth} />}
            </li>
          );
        })}
      </ol>
      {body.compose && <Compose compose={body.compose} />}
      {body.stop && <ActionButton actionRef={body.stop} />}
    </section>
  );
}

function InlineNode({ inline, ages }: { inline: Inline; ages: Ages }) {
  if (typeof inline === "string") return inline;
  if ("value" in inline) return <Value value={inline.value} live={ages} />;
  if ("link" in inline) return <Link href={inline.link}>{inline.text}</Link>;
  return (
    <span className="underline decoration-dashed" data-gui-unverified="">
      {inline.unverified}
      <span className="text-caption text-warning-fg"> (unverified)</span>
    </span>
  );
}

/** Text nodes and links only: rich text never carries markup. Consecutive items form one list. */
function RichText({ rich, ages }: { rich: Rich; ages: Ages }) {
  const out: ReactNode[] = [];
  let items: ReactNode[] = [];
  const flush = () => {
    if (items.length) out.push(<ul key={`ul${out.length}`} className="list-disc pl-5">{items}</ul>);
    items = [];
  };
  rich.forEach((block, i) => {
    const parts = ("li" in block ? block.li : block.p).map((inline, j) => <InlineNode key={j} inline={inline} ages={ages} />);
    if ("li" in block) items.push(<li key={i}>{parts}</li>);
    else {
      flush();
      out.push(<p key={i}>{parts}</p>);
    }
  });
  flush();
  return <div className="flex flex-col gap-1 text-body text-foreground">{out}</div>;
}

/** `headingDepth` is the feed's view's: an embedded view's title is one level below it. */
function Embed({ embed, ages, depth, headingDepth }: { embed: EmbedOf<ActionRef, EmbeddedView>; ages: Ages; depth: number; headingDepth: number }) {
  switch (embed.type) {
    case "view":
      // One level deep; a view embedded in an embedded view is a link.
      return depth === 0 ? (
        <div className="rounded-md border border-border p-3">
          <KitViewAt model={embed.model} depth={1} headingDepth={headingDepth + 1} />
        </div>
      ) : (
        <Link href={embed.href}>{embed.model.title}</Link>
      );
    case "action":
      return <ActionButton actionRef={embed.ref} />;
    case "values":
      return (
        <span className="flex flex-wrap gap-3">
          {embed.values.map((value, i) => (
            <Value key={i} value={value} live={ages} />
          ))}
        </span>
      );
    case "steps":
      return (
        <ol className="flex flex-col gap-1 text-dense">
          {embed.steps.map((step, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <Chip tone={step.ok ? "success" : "alert"}>{step.ok ? "Done" : "Failed"}</Chip>
              {step.label}
              <span className="text-muted-foreground">{step.ms} ms</span>
            </li>
          ))}
        </ol>
      );
    default:
      return null;
  }
}

/** Sends the text, and the current page's href when the action takes one, through kit.act. */
function Compose({ compose }: { compose: ComposeOf<ActionRef> }) {
  const id = useId();
  const pathname = usePathname();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const off = !compose.action.enabled || busy;
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const href = `${pathname}${window.location.search}`;
    const context = compose.contextField && isHref(href) ? { [compose.contextField]: href } : {};
    const initial = { [compose.textField]: text, ...context };
    const result = await act(compose.action, { initial });
    setBusy(false);
    if (result.ok) setText("");
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-2">
      <label htmlFor={id} className="sr-only">
        {compose.placeholder}
      </label>
      <textarea
        id={id}
        value={text}
        placeholder={compose.placeholder}
        disabled={off}
        onChange={(event) => setText(event.target.value)}
        className="min-h-16 rounded-md border border-border bg-card p-2 text-body text-foreground"
      />
      <button type="submit" disabled={off || !text.trim()} className={cn(BUTTON, "self-start border-border bg-card text-foreground")}>
        {compose.action.label}
      </button>
    </form>
  );
}

const STEP: Record<ModelOf<"flow">["body"]["steps"][number]["state"], { label: string; tone: ChipProps["tone"] }> = {
  done: { label: "Done", tone: "success" },
  current: { label: "Now", tone: "neutral" },
  todo: { label: "To do", tone: "neutral" },
  blocked: { label: "Blocked", tone: "alert" },
};

function Flow({ body }: { body: ModelOf<"flow">["body"] }) {
  return (
    <ol className="flex flex-col gap-3">
      {body.steps.map((step) => (
        <li
          key={step.id}
          aria-current={step.state === "current" ? "step" : undefined}
          className="flex flex-col gap-1 rounded-md border border-border p-3"
        >
          <span className="flex flex-wrap items-center gap-2">
            <Chip tone={STEP[step.state]?.tone ?? "neutral"}>{STEP[step.state]?.label ?? step.state}</Chip>
            <span className="text-body font-semibold text-foreground">
              {step.href ? <Link href={step.href}>{step.title}</Link> : step.title}
            </span>
          </span>
          {step.detail && <p className="text-dense text-muted-foreground">{step.detail}</p>}
          {step.action && <ActionButton actionRef={step.action} />}
        </li>
      ))}
    </ol>
  );
}
