/**
 * MGM GUI contract v0 (experimental): the types a GUI renders, and the
 * answers the GUI host's routes give a client that is not a GUI, such as
 * the CLI (the described API, RFC #259 § 3, at the end of this file).
 *
 * A capability plugin describes its screens as data (src/lib/gui/surface.ts,
 * server-only): views with loaders, actions bound to its existing API routes,
 * navigation, signals and search. A GUI plugin presents what it is given,
 * through the types in this file and the kit (GuiKit). This file is
 * client-safe: it imports only types, and only from the plugin catalog, so a
 * client that is not a GUI type-checks it without React
 * (src/lib/gui/__tests__/gui-boundary.test.ts, "the contract reaches no
 * React"). The kit and GUI-plugin types, which name React types, are in
 * ./contract-react.ts.
 *
 * Nothing here is a rule the server trusts. The middleware, the routes and the
 * database keep enforcing released routes, the plugin gate, roles and
 * row-level security, whatever a GUI or a contribution says. The types make
 * the right thing the easy thing, and src/lib/gui/__tests__/contract-types.test.ts
 * pins the rules they express.
 *
 * Each shape a browser or another client receives also has a strict schema
 * in src/lib/gui/host/server/model-schema.ts. Its test fails to compile while a
 * schema and its type here differ, so change them together.
 *
 * Versioning: GUI_CONTRACT is semver, and a GUI declares the caret range it
 * supports. Through 0.x the contract is experimental: a minor version may
 * change shapes, and a patch only adds optional fields, kinds or values.
 */
import type { CoreEntityKind, MgmPluginName } from "@/lib/plugins/bundled";

/** The contract version (semver). A GUI declares the range it supports, such as "^0.1". */
export const GUI_CONTRACT = "0.2.3";

// ── Vocabulary ──────────────────────────────────────────────────────────────

/** "<alias>.<name>", where the alias is the contributing plugin's catalog alias ("billing", "org"). */
export type Id = `${string}.${string}`;
/**
 * A path on this site. The type only guarantees a leading "/": "//host/x" and
 * "/\\host" still compile, and browsers send both off-site. The host refuses
 * them, and any other path that leaves the site, at run time before a model
 * reaches a browser: the Href schema in src/lib/gui/host/server/model-schema.ts
 * (added with the host schemas, #124). Never rely on the type alone; if that
 * schema stops checking hrefs, revisit.
 */
export type Href = `/${string}`;
/** The only targets outside MGM a view may carry: a WhatsApp chat, a call, an SMS. */
export type OutHref = `https://wa.me/${string}` | `tel:${string}` | `sms:${string}`;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** Meaning, not colour. `accent` marks a label, never a state. */
export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";
/** What a person does before a write. A GUI frames the step (GuiPlugin.Overlay, ./contract-react.ts) but never runs it. */
export type Confirm = "none" | "confirm" | "typed" | "ceremony";
/**
 * What a second identical send of an action does (RFC #259 § 3, ADR-006
 * decision 11), so a client that lost an answer knows whether it may send
 * the write again.
 *
 * "safe": the second send writes nothing. It may answer unlike the first (a
 * 404 once a delete has run, a 409 once a create has, a 400 `no_op`, a 200
 * that says nothing changed), so a client that lost the first answer reads
 * the view rather than trusting the second. Safety is judged one send
 * after another; two copies sent at once rest on each route's own locks
 * (ADR-006 decision 11, "Consequences"). "keyed": the route takes a
 * repeat key and answers a repeat with the first result. "unsafe": a repeat
 * may write twice.
 *
 * The server trusts nothing here: the route decides what a send writes.
 */
export type Repeat = "safe" | "keyed" | "unsafe";
/**
 * Where a client may start an action that the host appends to no view
 * (contributed `targeted: false`), added in 0.2.3.
 *
 * "view": only from an ActionRef in a view's model, since its starting
 * values (the ref's prefill), or the steps that explain it, are that view's,
 * as a PUT that replaces a whole row needs the stored values. "any": also
 * from the action catalog by id, with the entities it binds, since its form
 * needs nothing a view supplies. A targeted action is "any": the host
 * appends it to views with no prefill.
 *
 * The server trusts nothing here: the route checks every value it is sent.
 */
export type StartsFrom = "view" | "any";
export type NavGroup = "operate" | "money" | "configure" | "system";
/** A fixed icon vocabulary, so every GUI can map names to its own set. An unknown name renders as text. */
export type Icon =
  | "today" | "live" | "sites" | "communities" | "tenants" | "devices" | "readings"
  | "billing" | "payments" | "tariff" | "data-source" | "branding" | "accounts" | "plugins"
  | "users" | "profile" | "organizations" | "assistant" | "message" | "alert" | "download"
  | "share" | "contact" | "help";
/**
 * The kinds of core record whose organization MGM resolves, from the plugin
 * catalog. They are the plugin gate's target kinds (GateTarget):
 * contract-types.test.ts fails if the two lists differ.
 */
export type { CoreEntityKind };
/** A core kind, or a plugin's own namespaced kind ("sms-reminders.send"). */
export type EntityKind = CoreEntityKind | `${string}.${string}`;
export interface EntityRef {
  kind: EntityKind;
  id: string;
  label: string;
  href?: Href;
}
export type EntityHit = EntityRef & { href: Href };
export type Trail = { label: string; href: Href }[];

// ── Values: formatted on the server, so a GUI may print `text` as given ────

type ValueMeta = {
  /** Formatted for the locale, currency and time zone; in a bare column, the bare figure "4,216,800". */
  text: string;
  /** Computed rather than measured: mark it. */
  derived?: true;
  /** ISO time of the measurement; age it against Manifest.now. */
  at?: string;
  /** From generated rather than measured data: always labelled. */
  synthetic?: true;
};
export type Value = ValueMeta & (
  | { t: "text" }
  | { t: "empty" }
  | { t: "number"; v: number; unit?: string }
  | { t: "percent"; v: number }
  | { t: "money"; v: number; currency: string } // v: integer minor units (ISO 4217); UGX has none
  | { t: "energy"; v: number; unit: "Wh" | "kWh" }
  | { t: "power"; v: number; unit: "W" | "kW" }
  | { t: "date"; v: string } // YYYY-MM-DD in the entity's time zone
  | { t: "datetime"; v: string; tz: string }
  | { t: "status"; v: string; tone: Tone }
  | { t: "ref"; ref: EntityRef }
);
export type ValueType = Value["t"];

/** Rich text built on the server: paragraphs and list items. */
export type Inline =
  | string
  | { value: Value } // a figure taken from a loader's Value
  | { link: Href; text: string }
  | { unverified: string }; // a figure that matched no Value: render it with an "unverified" mark
export type Rich = ({ p: Inline[] } | { li: Inline[] })[];

/** A GET the person opens, downloads or shares. Never a write, so never confirmed. */
export interface LinkRef {
  id: Id;
  label: string;
  icon?: Icon;
  href: Href | OutHref;
  /** Such as a bill PDF or a CSV export. */
  download?: { mime: string; filename: string };
  share?: { title: string; text: string };
}

// ── Actions, as a GUI sees them ─────────────────────────────────────────────

/** A control, resolved for this person and entity. A GUI renders it and calls `kit.act(ref)`. */
export interface ActionRef {
  action: Id;
  /** Route segments and bound body fields, filled from the entity. */
  params: Record<string, string>;
  label: string;
  /** From role, the plugin gate, the released routes and the action's own `available`. */
  enabled: boolean;
  reason?: string;
  /** Set for every DELETE or destructive action (actionTone in host/shared/merge-actions.ts), whatever its confirmation level. */
  tone?: "danger";
  /** Set when another plugin contributed this control, such as "SMS reminders". */
  from?: string;
  /** Parsed against the input schema, with writeOnly fields removed. */
  prefill?: Json;
  /** Present when something other than a person proposed it: render it as proposed. */
  provenance?: { by: "assistant" | "watcher"; proposal?: string; at: string };
}
/**
 * The one file an action's route takes (ADR-006 decision 12). The route reads
 * multipart/form-data with the file in `field` and nothing else: an action
 * that takes a file has no other field a person enters, no bound body field
 * and no typed or ceremony step, whose confirmation travels in a JSON body
 * (contribution-schema.ts refuses the rest). The host checks the type and
 * size before it sends, and the route checks both again.
 */
export interface FileInput {
  /** The multipart field the file is sent in. */
  field: string;
  label: string;
  /** The media types the route accepts, such as "image/png". */
  accept: string[];
  /** The largest file the route accepts, in bytes. */
  maxBytes: number;
}
/** What a bespoke form needs. Fetched when the form opens, never shipped in the manifest. */
export interface ActionSpec {
  type: "spec";
  id: Id;
  title: string;
  confirm: Confirm;
  /** A form declares the versions it reads; on a mismatch the kit's own form is used. */
  inputVersion: number;
  /** JSON Schema of the fields a person enters: bound fields removed, secrets marked writeOnly. */
  input: Json;
  /**
   * The file the action sends, added in 0.2.2. Only the kit's form takes a
   * file: the host never hands such an action to a GUI's bespoke form.
   */
  file?: FileInput;
}
/** `signals`: the route says the write may have changed the signals, and the host fetches them again. */
export type ActionResult =
  | { type: "result"; ok: true; message?: string; href?: Href; next?: ActionRef; signals?: true }
  | { type: "result"; ok: false; status: number; code: string; message: string; field?: string };

// ── The five view kinds, generic over the action type ──────────────────────
// A: ActionRef for GUIs, ActionLink (surface.ts) for loaders. V: what a feed embeds.

export interface Column {
  key: string;
  label: string;
  type: ValueType;
  priority: 1 | 2 | 3;
  /** "bare": copy and print the figure without its currency or unit. */
  copy?: "bare";
}
export interface RowOf<A> {
  id: string;
  entity?: EntityRef;
  related?: EntityRef[];
  href?: Href;
  cells: Record<string, Value>;
  actions: A[];
  links?: LinkRef[];
}
export interface Filter {
  label: string;
  href: Href;
  count?: number;
  current: boolean;
}
export type AuthorKind = "person" | "assistant" | "system";
export type EmbedOf<A, V> =
  | ({ type: "view"; href: Href } & V)
  | { type: "action"; ref: A }
  | { type: "values"; values: Value[] }
  | { type: "steps"; steps: { label: string; ms: number; ok: boolean }[] };
export interface FeedEntryOf<A, V> {
  id: string;
  at: string;
  author: { kind: AuthorKind; name: string };
  text: Rich;
  embed?: EmbedOf<A, V>;
}
/** A free-text input bound to an action. The kit sends the text and the current view. */
export interface ComposeOf<A> {
  action: A;
  textField: string;
  contextField?: string;
  placeholder: string;
}
export interface BodiesOf<A, V> {
  collection: {
    columns: Column[];
    rows: RowOf<A>[];
    /** Rendered below the rows, never as a row. */
    totals?: Record<string, Value>;
    filters?: Filter[];
    next?: Href;
    /** At zero rows the empty state owns the create action. */
    empty: { title: string; text?: string; action?: A };
  };
  record: {
    sections: { title?: string; fields: { key: string; label: string; value: Value }[] }[];
  };
  metrics: {
    tiles: { key: string; label: string; value: Value; status?: Value; hint?: string }[];
    /** A null point is a gap, not a zero. */
    series?: { key: string; label: string; unit: string; points: [string, number | null][] }[];
  };
  feed: { entries: FeedEntryOf<A, V>[]; compose?: ComposeOf<A>; stop?: A; busy?: boolean };
  flow: {
    steps: {
      id: string;
      title: string;
      state: "done" | "current" | "todo" | "blocked";
      detail?: string;
      href?: Href;
      action?: A;
    }[];
  };
}
export type ViewKind = keyof BodiesOf<unknown, unknown>;

export interface ModelBase<K extends ViewKind, A, V> {
  type: "view";
  view: Id;
  kind: K;
  body: BodiesOf<A, V>[K];
  title: string;
  subtitle?: string;
  org: string | null;
  entity?: EntityRef;
  trail: Trail;
  actions: A[];
  links: LinkRef[];
  /** Views attached to this one; the GUI decides how to place them. */
  attached: { view: Id; title: string; href: Href; hint: "section" | "tab" | "tile" }[];
  /** One status for the whole view; a GUI shows each line of `text` (split on "\n") as its own line. */
  notice?: { tone: Tone; text: string };
  live?: { refreshSeconds: number; staleAfterSeconds: number };
  /** Extra data for a bespoke renderer that reads this exact version. */
  ext?: { schema: `${Id}@${number}`; data: Json };
  /** The organization's signals the host collected for a view that takes them (Today); the shell counts them too. */
  signals?: Signals;
}
export interface EmbeddedView {
  model: ViewModel;
}
export type ModelOf<K extends ViewKind> = ModelBase<K, ActionRef, EmbeddedView>;
export type ViewModel = { [K in ViewKind]: ModelOf<K> }[ViewKind];
/** The contract version each kind arrived in, so a GUI is sent only kinds its range covers. */
export const GUI_KINDS_SINCE: Readonly<Record<ViewKind, string>> = {
  collection: "0.1.0",
  record: "0.1.0",
  metrics: "0.1.0",
  feed: "0.1.0",
  flow: "0.1.0",
};

// ── What the Shell receives ─────────────────────────────────────────────────

type SignalBase = {
  /** Unique in the answer: the host sends the watcher's own id prefixed with its source, "<source>:<id>". */
  id: string;
  source: Id;
  severity: "info" | "warn" | "critical";
  title: string;
  facts?: Value[];
  entity?: EntityRef;
  href: Href;
  at: string;
  due?: string;
};
export type SignalOf<A> =
  | (SignalBase & { kind: "alarm" })
  | (SignalBase & { kind: "your-move" }) // never carries an action: it links to the step that needs the person
  | (SignalBase & { kind: "proposal"; action: A }) // the action carries its provenance: render it as proposed
  | (SignalBase & { kind: "question" }) // answered where `href` points
  | (SignalBase & { kind: "info" });
export type Signal = SignalOf<ActionRef>;
/** Loaded after the first paint, never part of the manifest. */
export interface Signals {
  type: "signals";
  org: string;
  /** Every signal, whatever its severity; `top` holds only the first MAX_TOP of them (host/server/signals.ts). */
  count: number;
  /**
   * How many of the `count` signals are `warn` or `critical`: what the
   * installed app's badge shows, since info signals show in the tray and on
   * Today but not on the icon (#230). Optional, added in 0.2.1 as a patch
   * may add fields (ADR-006 decision 6): a GUI that finds none uses `count`.
   */
  attention?: number;
  top: Signal[];
  /** Sources that answered, so a GUI can tell "nothing needs you" from "nothing checked". */
  checked: Id[];
  /** Sources that did not answer in time. */
  unchecked: Id[];
}

export interface StatusItemOf<A> {
  id: Id;
  label: string;
  state: "off" | "idle" | "working" | "needs-you";
  /** A feed or page to dock or link. */
  open: Href;
  ask?: ComposeOf<A>;
}
export type StatusItem = StatusItemOf<ActionRef>;
export interface NavEntry {
  id: Id;
  title: string;
  icon: Icon;
  group: NavGroup;
  order: number;
  /** A pattern: ViewState.href fills its [segments] by kind. */
  href: Href;
  /** The context the pattern needs; without it a GUI offers ViewState.choices. */
  needs: CoreEntityKind[];
  /** A released page that is not served through a contributed view. */
  legacy?: true;
}
export interface OrgManifest {
  id: string;
  name: string;
  href: Href;
  timezone: string | null;
  nav: NavEntry[];
  status: StatusItem[];
  /** The organization's communities and microgrids, for context pickers. `parent` is a microgrid's community id. */
  places: (EntityRef & { parent?: string })[];
}
/** Built for the current organization only, and never cached. */
export interface Manifest {
  type: "manifest";
  contract: string;
  /** The MGM release, or null when the build was not stamped with one. */
  release: string | null;
  locale: string;
  /** Server time, so ages are right on a device with a wrong clock. */
  now: string;
  gui: string;
  user: { name: string | null; email: string };
  org: OrgManifest;
  /** The organization switcher. */
  orgs: { id: string; name: string; href: Href }[];
}
/** Resolved from the request path, so the first server render is already right. */
export interface InitialView {
  view: Id | null;
  title: string;
  trail: Trail;
  tabs: { title: string; href: Href; current: boolean }[];
  scope: Partial<Record<CoreEntityKind, EntityRef>>;
}
export interface ViewState extends InitialView {
  /** Null on a page that is not served through a contributed view. */
  model: ViewModel | null;
  org: OrgManifest;
  /** Fills the pattern by kind from scope (or `pick`); null when a needed kind is missing. */
  href(nav: NavEntry, pick?: Partial<Record<CoreEntityKind, EntityRef>>): Href | null;
  /** Candidates for a context picker. */
  choices(kind: CoreEntityKind): EntityRef[];
}

// ── The kit's state ─────────────────────────────────────────────────────────
// What the kit (GuiKit, in ./contract-react.ts) hands a GUI. These name no
// React type, so they stay here.

export interface LiveState {
  model: ViewModel;
  ageSeconds(value: Value): number | null;
  stale(value: Value): boolean;
  polling: "on" | "slow" | "paused";
}
export interface FeedState {
  model: ModelOf<"feed"> | null;
  busy: boolean;
  send(text: string): Promise<ActionResult>;
  stop(): void;
}

// ── What a GUI plugin is handed and declares ───────────────────────────────
// The component types (GuiPlugin, ShellProps, OverlayProps) are in
// ./contract-react.ts; the props and metadata below name no React type.

export interface ViewProps {
  model: ViewModel;
}
export interface FormProps {
  spec: ActionSpec;
  actionRef: ActionRef;
  model: ViewModel | null;
  initial: Json | null;
  busy: boolean;
  error: { message: string; field?: string } | null;
  /**
   * Hands the values to the kit, which copies them, then runs the
   * confirmation step and the request; only a none-level action submitted
   * during the person's gesture is sent without the step. A call once the
   * form is off screen or busy does nothing.
   */
  submit(body: Json): void;
  cancel(): void;
}
export type PublicPage =
  | "login" | "forgot-password" | "reset-password" | "accept-invite" | "no-access" | "setup";

/** A GUI's metadata, read at start-up without importing React. */
export interface GuiMeta {
  /** One identifier: the key the GUI is installed under and its Cordis plugin name. */
  name: string;
  title: string;
  version: string;
  /** A caret range over GUI_CONTRACT, such as "^0.1". */
  contract: string;
  /** The package's stylesheet source. */
  styles: string;
  /** The npm packages the GUI's code imports, so each can be reviewed. */
  dependencies: readonly string[];
}

/**
 * Confirmation shapes. GUIs never receive these: the kit renders them inside
 * a GUI's Overlay. They are here so capabilities and the kit share one type.
 */
export interface Ceremony {
  type: "ceremony";
  statement: string;
  facts: { label: string; value: Value }[];
  warnings: string[];
  /** Rendered verbatim and unticked. */
  acknowledgements: { id: string; label: string }[];
  /** The name a person types. */
  typed?: string;
  digest?: string;
}
export interface Confirmation {
  digest?: string;
  acknowledged: string[];
  typed?: string;
}
/**
 * What POST /api/gui/prepare answers: what a client needs to run the form,
 * the confirmation step and the write. A GUI never receives it, only its
 * `spec`, through FormProps; the host's action runner (host/client) and a
 * client that is not a GUI, such as the CLI, read the rest.
 */
export interface PreparedAction {
  type: "prepared";
  spec: ActionSpec;
  /** The level the host runs: the action's own, and at least "confirm" for a proposal. */
  confirm: Confirm;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** The route the write goes to, with its segments filled: an API path on this site with no . or .. segment. */
  path: Href;
  /** Body fields filled from the entity, sent over the form's values. */
  bound: Record<string, string>;
  ceremony: Ceremony | null;
  /** The tone of the form's footer, the confirmation step and the Overlay. */
  tone: "neutral" | "danger";
  /** The write's 409 codes on which the action is prepared again, or none. */
  prepareAgainOn: string[];
  /** The confirmation depends on the values entered: prepare again with them before the step. */
  prepareWithValues?: true;
  /** What a second identical send does. Added in 0.2.3: an older installation leaves it out. */
  repeat?: Repeat;
  prefill?: Json;
}

// ── The described API (RFC #259 § 3): answers to a client that is not a GUI ─
// GET /api/gui/catalog answers an ActionCatalog, and every GUI host route a
// refusal with a HostFailureBody. A GUI never receives these: a GUI gets
// ActionRefs in its view models, ActionSpecs through prepare, and each
// failure as the ActionResult the kit makes of it.

/**
 * What the host checks before an action can be sent, after A1 on #133.
 * "installed": the action's route is part of this release. "enabled": the
 * plugin gate lets the action through for the organization, because its
 * plugin is on or because its route takes it while the plugin is off (the
 * action declares whilePluginOff: "enabled"), so it does not by itself say
 * the plugin is on. "configured": what the action needs is set up.
 * "healthy": what the host asked could answer. "authorized": the person may
 * send it. "state": the action's own available() for the entity.
 */
export type AvailabilityCheck = "installed" | "enabled" | "configured" | "healthy" | "authorized" | "state";
/**
 * Whether an action can be sent now. `available` is true when no check
 * refused it, never that every check passed: `unchecked` names the checks
 * that were not decided, so a client never reads one as passed. The route
 * still decides; this only says what the host could tell beforehand.
 */
export interface CatalogAvailability {
  available: boolean;
  /** Each check that refused, with a stable code and the copy the host shows a person. */
  reasons: { check: AvailabilityCheck; code: string; message: string }[];
  unchecked: AvailabilityCheck[];
}
/** One contributed action, as a client other than a GUI needs it to prepare and send it. */
export interface CatalogEntry {
  id: Id;
  title: string;
  /** The plugin that contributed it. */
  plugin: MgmPluginName;
  /** The kind of entity it is offered on. */
  target: EntityKind;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** The route pattern, such as /api/billing-periods/[periodId]/close. */
  path: string;
  /** Which kind each path segment and bound body field takes. */
  bind: { path: Record<string, EntityKind>; body: Record<string, EntityKind> };
  /** Each bound field filled from the entities asked about, when all of them were given. */
  params?: Record<string, string>;
  /** JSON Schema of the fields a person enters, as prepare serves it (ActionSpec.input). */
  input: Json;
  inputVersion: number;
  /** The file the route takes as multipart/form-data, in place of a JSON body (FileInput). Added in 0.2.2. */
  file?: FileInput;
  risk: "write" | "money" | "external" | "destructive";
  confirm: Confirm;
  /** Only a person may start it; it is never proposed. */
  humanOnly: boolean;
  /**
   * false: offered only where a view's loader links it, which supplies its
   * starting values. Start it from that view's ActionRef, not from here.
   */
  targeted: boolean;
  /**
   * Whether it may be started from here by id ("any") or only from a view's
   * ActionRef ("view"; StartsFrom). Added in 0.2.3: an installation that
   * leaves it out is older, and a client then treats an action that is not
   * targeted as "view".
   */
  startsFrom?: StartsFrom;
  /** The route's 409 codes on which the action is prepared again. */
  prepareAgainOn: string[];
  /**
   * true: the confirmation depends on the values entered. Prepare again with
   * the body you will send, and confirm that answer's step.
   */
  prepareWithValues: boolean;
  repeat: Repeat;
  /**
   * Whether no organization may hold it. Absent: an organization always
   * does. "only": only the installation scope holds it, so it is listed
   * only by `GET /api/gui/catalog?scope=installation`, to a super admin.
   * "also": an organization holds it, and the installation scope does for
   * entities that belong to no organization.
   */
  installation?: "only" | "also";
  availability: CatalogAvailability;
}
/**
 * The actions the signed-in person may see, in one organization or in the
 * installation scope, optionally on given entities.
 */
export interface ActionCatalog {
  type: "catalog";
  contract: string;
  /**
   * "installation": the actions no organization holds, listed to a super
   * admin who asked with `scope=installation` or whose entities resolved
   * there (such as their own `org.user`). Otherwise "organization".
   */
  scope: "organization" | "installation";
  /**
   * The organization the answer is for. Null in the installation scope, and
   * for a person who reaches no organization, whose answer has scope
   * "organization" and no actions.
   */
  org: string | null;
  /** The entities asked about, by kind and id only. */
  entities: { kind: EntityKind; id: string }[];
  actions: CatalogEntry[];
}
/**
 * What every GUI host route (src/app/api/gui/) answers a refusal with:
 * ActionResult's failure, with `error` carrying the same text as `message`,
 * so it also has the `{ error, code }` shape the plugin gate and the body
 * parser answer with. A client reads `code`, which is stable, and shows
 * `error`. The kit reads this body and gives a GUI an ActionResult without
 * `error` (failureOf in host/client/invoke.ts, loadView in
 * host/client/kit-runtime.tsx); if the kit comes to pass the body on as it
 * came, a GUI's ActionResult gains `error`, so revisit both types then.
 */
export type HostFailureBody = Extract<ActionResult, { ok: false }> & { error: string };
