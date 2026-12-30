import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { MGM_BUNDLED_PLUGINS, type BundledPlugin, type MgmPluginName } from "@/lib/plugins/bundled";
import type { Contribution } from "../../../surface";
import { BILLING_SURFACE } from "../../../__tests__/fixtures/billing-surface";
import { TENANT_APP_SURFACE } from "@/lib/tenant-app/surface";
import { SITE_CHECKS_SURFACE } from "@/lib/site-checks/surface";
import { RUN_EXT_SCHEMA, RUN_KEYS, RunExt, RUNS_EXT_SCHEMA, RUNS_KEYS, RunsExt } from "@/lib/site-checks/views-model";
import { METERING_SURFACE } from "@/lib/metering/surface";
import { PAYMENTS_SURFACE } from "@/lib/payments/surface";
import { ORGANIZATION_DIRECTORY_SURFACE } from "@/lib/organization-directory/surface";
import { ASSISTANT_READS, type AssistantRead } from "../../../assistant-reads";
import {
  ASSISTANT_READING,
  TENANT_VIEWS_ONLY,
  SurfaceContributionError,
  contributionSchema,
  extKeyPaths,
  parseContribution,
  strictProblems,
  withholdMode,
  type SurfaceCatalog,
} from "../contribution-schema";
import { SiteDayExt } from "@/lib/metering/surface/site-day-ext";
import { TenantUsageDayExt, TenantUsageMonthExt } from "@/lib/tenant-app/surface/usage-ext";
import {
  TENANT_USAGE_DAY_EXT_SCHEMA,
  TENANT_USAGE_DAY_KEYS,
  TENANT_USAGE_MONTH_EXT_SCHEMA,
  TENANT_USAGE_MONTH_KEYS,
} from "@/lib/tenant-app/surface/usage-model";
import { TENANT_HOME_KEYS } from "@/lib/tenant-app/surface/home-model";
import { SITE_DAY_KEYS } from "@/lib/metering/surface/site-day-model";

/** The real catalog, whose billing plugin owns the fixture's pages, plus a second non-core plugin. */
const SMS = {
  ...MGM_BUNDLED_PLUGINS[0],
  name: "sms-reminders" as MgmPluginName,
  alias: "sms",
  core: false,
  routes: ["/api/sms"],
  pages: [],
} satisfies BundledPlugin;
const CATALOG: SurfaceCatalog = { plugins: [...MGM_BUNDLED_PLUGINS, SMS] };

/** A contribution under test is edited freely, so it is typed loosely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = Record<string, any>;

/** Copies plain objects and arrays; functions and zod schemas stay shared. */
function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T;
  return v;
}

function refusal(
  change: (c: Draft) => void,
  catalog = CATALOG,
  base: object = BILLING_SURFACE,
  reads?: readonly AssistantRead[],
) {
  const c = copy(base) as Draft;
  change(c);
  try {
    parseContribution(c, catalog, reads);
  } catch (error) {
    if (error instanceof SurfaceContributionError) return error;
    throw error;
  }
  throw new Error("the contribution was accepted");
}

const fn = async () => null;
/** A file an action may take (FileInput). */
const LOGO = { field: "file", label: "Logo", accept: ["image/png", "image/jpeg"], maxBytes: 2 * 1024 * 1024 };
/** The id of the fixture watcher's one example. */
const PERIOD_ID = "00000000-0000-4000-8000-0000000000c1";
const TEXT = { t: "text", text: "a" };
/** Turns views[0] and its example into a view of another kind with the given body. */
function asKind(c: Draft, kind: string, body: object) {
  c.views[0].kind = kind;
  Object.assign(c.views[0].examples[0], { kind, body });
}
const SMS_SURFACE = {
  plugin: "sms-reminders",
  entities: [{ kind: "sms.reminder", organizationOf: fn }],
  actions: [
    {
      id: "sms.send",
      title: "Send reminder",
      target: "sms.reminder",
      input: z.strictObject({ text: z.string() }),
      inputVersion: 1,
      method: "POST",
      path: "/api/sms/[reminderId]/send",
      bind: { path: { reminderId: "sms.reminder" } },
      risk: "external",
      humanOnly: true,
      repeat: "unsafe",
      confirm: "confirm",
      prepare: fn,
    },
  ],
  search: [{ prefix: "#", entity: "sms.reminder", find: fn }],
};

describe("parseContribution", () => {
  it("accepts the billing fixture and returns it unchanged", () => {
    const parsed = parseContribution(BILLING_SURFACE, CATALOG);
    expect(parsed).toEqual({ plugin: "billing", alias: "billing", contribution: BILLING_SURFACE });
    expect(parsed.contribution).toBe(BILLING_SURFACE);
  });

  it("accepts an action input with a transform, as JSON Schema describes what it reads", () => {
    const c = copy(BILLING_SURFACE) as Draft;
    c.actions[0].input = z.strictObject({ n: z.string().transform(Number) });
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  it("accepts an input with no fields, or none but the host's confirmation, and one with a never", () => {
    for (const input of [
      z.strictObject({}),
      z.strictObject({ confirmation: z.strictObject({ acknowledged: z.array(z.string()) }).optional() }),
      z.strictObject({ gone: z.never().optional() }),
    ]) {
      const c = copy(BILLING_SURFACE) as Draft;
      c.actions[0].input = input;
      expect(() => parseContribution(c, CATALOG)).not.toThrow();
    }
  });

  it("accepts a strict object at the input's root, with its bound field among the properties", () => {
    const c = copy(BILLING_SURFACE) as Draft;
    c.actions[0].input = z.strictObject({ microgrid_id: z.uuid(), name: z.string() });
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  it("accepts a file on a write whose input has no field but its bound path segments", () => {
    const c = copy(BILLING_SURFACE) as Draft;
    c.actions[1].file = LOGO;
    expect(parseContribution(c, CATALOG).contribution.actions?.[1].file).toEqual(LOGO);
    // The bound segment may be among the input's properties, as the form never shows it.
    c.actions[1].input = z.strictObject({ periodId: z.uuid().optional() });
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  it("accepts an action offered only on its own plugin's views, saying where it starts", () => {
    for (const startsFrom of ["view", "any"]) {
      const c = copy(BILLING_SURFACE) as Draft;
      c.actions[0].targeted = false;
      c.actions[0].startsFrom = startsFrom;
      const parsed = parseContribution(c, CATALOG).contribution.actions?.[0];
      expect(parsed?.targeted).toBe(false);
      expect(parsed?.startsFrom).toBe(startsFrom);
    }
  });

  it("accepts an action kept enabled while its plugin is off, and a tab or tile listed then", () => {
    // Which plugins may declare these is checked in CI (gui-surface.test.ts), not here.
    const c = copy(BILLING_SURFACE) as Draft;
    c.actions[0].whilePluginOff = "enabled";
    c.views[0].attach.whilePluginOff = "listed";
    const parsed = parseContribution(c, CATALOG).contribution;
    expect(parsed.actions?.[0].whilePluginOff).toBe("enabled");
    expect(parsed.views?.[0].attach?.whilePluginOff).toBe("listed");
    c.views[0].attach.hint = "tile";
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  it("accepts an organization's view that takes its signals", () => {
    const c = copy(BILLING_SURFACE) as Draft;
    delete c.views[0].attach;
    c.views[0].takesSignals = true;
    expect(parseContribution(c, CATALOG).contribution.views?.[0].takesSignals).toBe(true);
  });

  it("accepts an action that prepares again on codes its route answers", () => {
    // That the route answers each code is checked in CI (gui-surface.test.ts), not here.
    const c = copy(BILLING_SURFACE) as Draft;
    c.actions[2].prepareAgainOn = ["billing_period_totals_changed"];
    expect(parseContribution(c, CATALOG).contribution.actions?.[2].prepareAgainOn).toEqual(["billing_period_totals_changed"]);
  });

  it("accepts placeholder names with underscores", () => {
    const c = copy(BILLING_SURFACE) as Draft;
    Object.assign(c.actions[2], { path: "/api/billing-periods/[period_id]/close", bind: { path: { period_id: "billingPeriod" } } });
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  it("accepts a plugin's own entity kinds", () => {
    expect(parseContribution(SMS_SURFACE, CATALOG).alias).toBe("sms");
  });

  it("names the plugin and each failing path in its message", () => {
    const error = refusal((c) => delete c.actions[2].prepare);
    expect(error.plugin).toBe("billing");
    expect(error.message).toContain('GUI contribution from "billing" refused');
    expect(error.message).toContain("✖ a ceremony action needs prepare\n  → at actions[2].prepare");
  });

  it("names no plugin when there is none", () => {
    expect(() => parseContribution(null, CATALOG)).toThrow('GUI contribution from "(no plugin)" refused');
  });

  // [rule, change, path, message (exact; omitted where zod writes it), catalog]
  const cases: [string, (c: Draft) => void, PropertyKey[], string?][] = [
    // Strict shapes
    ["unknown top-level key", (c) => (c.extra = 1), [], 'Unrecognized key: "extra"'],
    ["unknown nested key", (c) => (c.views[0].declares.extra = 1), ["views", 0, "declares"], 'Unrecognized key: "extra"'],
    ["unknown binding key", (c) => (c.actions[0].bind.query = {}), ["actions", 0, "bind"], 'Unrecognized key: "query"'],
    ["unknown view key", (c) => (c.views[0].agnet = "read"), ["views", 0], 'Unrecognized key: "agnet"'],
    ["unknown action key", (c) => (c.actions[0].humanonly = true), ["actions", 0], 'Unrecognized key: "humanonly"'],
    ["unknown nav key", (c) => (c.nav[0].audiance = "super-admin"), ["nav", 0], 'Unrecognized key: "audiance"'],
    ["unknown signal key", (c) => (c.signals[0].budget = 1), ["signals", 0], 'Unrecognized key: "budget"'],
    ["unknown attach key", (c) => (c.views[0].attach.x = 1), ["views", 0, "attach"], 'Unrecognized key: "x"'],
    ["unknown live key", (c) => (c.views[1].live.x = 1), ["views", 1, "live"], 'Unrecognized key: "x"'],
    ["an action's whilePluginOff of another value", (c) => (c.actions[0].whilePluginOff = true), ["actions", 0, "whilePluginOff"]],
    ["an action's whilePluginOff in an attachment's word", (c) => (c.actions[0].whilePluginOff = "listed"), ["actions", 0, "whilePluginOff"]],
    ["an attachment's whilePluginOff in an action's word", (c) => (c.views[0].attach.whilePluginOff = "enabled"), ["views", 0, "attach", "whilePluginOff"]],
    [
      "a section listed while its plugin is off, which it is already",
      (c) => Object.assign(c.views[0].attach, { hint: "section", whilePluginOff: "listed" }),
      ["views", 0, "attach", "whilePluginOff"],
      "a section is listed while its plugin is off already",
    ],
    [
      "a vendor view listed while its plugin is off",
      (c) => Object.assign(c.views[0], { cost: "vendor", attach: { ...c.views[0].attach, whilePluginOff: "listed" } }),
      ["views", 0, "attach", "whilePluginOff"],
      "a vendor view is refused while its plugin is off, so it cannot be listed then",
    ],
    ["takesSignals of another value", (c) => (c.views[0].takesSignals = "yes"), ["views", 0, "takesSignals"]],
    [
      "an installation view that takes signals",
      (c) => {
        delete c.views[0].attach;
        Object.assign(c.views[0], { scope: "installation", takesSignals: true });
      },
      ["views", 0, "takesSignals"],
      "only an organization's view takes its signals",
    ],
    [
      "an attached view that takes signals",
      (c) => (c.views[0].takesSignals = true),
      ["views", 0, "takesSignals"],
      "a view that takes signals is never attached to another view",
    ],
    [
      "a polled view that takes signals",
      (c) => (c.views[1].takesSignals = true),
      ["views", 1, "takesSignals"],
      "a view that takes signals does not poll",
    ],
    ["risk outside the enum", (c) => (c.actions[0].risk = "fatal"), ["actions", 0, "risk"]],
    ["targeted set to true, which is the default spelled out", (c) => (c.actions[0].targeted = true), ["actions", 0, "targeted"]],
    [
      "an action offered only where a view links it that does not say where it starts",
      (c) => (c.actions[0].targeted = false),
      ["actions", 0, "startsFrom"],
      'an action that is targeted: false says where it starts: startsFrom "view" or "any"',
    ],
    [
      "a targeted action that says where it starts",
      (c) => (c.actions[0].startsFrom = "any"),
      ["actions", 0, "startsFrom"],
      "a targeted action starts anywhere, with no prefill; only a targeted: false action declares startsFrom",
    ],
    [
      "a startsFrom outside the enum",
      (c) => Object.assign(c.actions[0], { targeted: false, startsFrom: "page" }),
      ["actions", 0, "startsFrom"],
    ],
    ["an action that does not say what a repeat does", (c) => delete c.actions[0].repeat, ["actions", 0, "repeat"]],
    ["a repeat outside the enum", (c) => (c.actions[0].repeat = "twice"), ["actions", 0, "repeat"]],
    ["icon outside the enum", (c) => (c.nav[0].icon = "rocket"), ["nav", 0, "icon"]],
    ["view kind outside the enum", (c) => (c.views[0].kind = "grid"), ["views", 0, "kind"]],
    ["a loader that is not a function", (c) => (c.views[0].load = "load"), ["views", 0, "load"], "Expected a function"],
    ["an input that is not a zod schema", (c) => (c.actions[0].input = {}), ["actions", 0, "input"], "Expected a zod schema"],
    ["inputVersion 0", (c) => (c.actions[0].inputVersion = 0), ["actions", 0, "inputVersion"]],
    ["a fractional inputVersion", (c) => (c.actions[0].inputVersion = 1.5), ["actions", 0, "inputVersion"]],
    ["a path that is not a route pattern", (c) => (c.actions[0].path = "/api/billing/../devices"), ["actions", 0, "path"], "Expected a route such as /microgrids/[id]"],
    ["a ui.* query parameter", (c) => (c.views[0].query = ["ui.tab"]), ["views", 0, "query", 0], "Expected a search parameter name"],
    ["refreshSeconds under 5", (c) => (c.views[1].live.refreshSeconds = 4), ["views", 1, "live", "refreshSeconds"]],
    [
      "staleAfterSeconds under refreshSeconds",
      (c) => (c.views[1].live.staleAfterSeconds = 10),
      ["views", 1, "live", "staleAfterSeconds"],
      "staleAfterSeconds must be at least refreshSeconds",
    ],
    ["budgetMs over 10000", (c) => (c.signals[0].budgetMs = 20_000), ["signals", 0, "budgetMs"]],
    ["budgetMs 0", (c) => (c.signals[0].budgetMs = 0), ["signals", 0, "budgetMs"]],
    ["a watcher's whilePluginOff of another value", (c) => (c.signals[0].whilePluginOff = true), ["signals", 0, "whilePluginOff"]],
    ["a watcher's whilePluginOff in an attachment's word", (c) => (c.signals[0].whilePluginOff = "listed"), ["signals", 0, "whilePluginOff"]],
    ["a watcher without examples", (c) => (c.signals[0].examples = []), ["signals", 0, "examples"], "a watcher needs at least one example"],
    ["a watcher example with a source", (c) => (c.signals[0].examples[0].source = "billing.period-due"), ["signals", 0, "examples", 0], 'Unrecognized key: "source"'],
    ["a watcher example of an unknown kind", (c) => (c.signals[0].examples[0].kind = "nudge"), ["signals", 0, "examples", 0, "kind"]],
    ["a watcher example whose href is not a path", (c) => (c.signals[0].examples[0].href = "https://example.com"), ["signals", 0, "examples", 0, "href"]],
    [
      "a watcher's examples sharing an id",
      (c) => c.signals[0].examples.push({ ...c.signals[0].examples[0] }),
      ["signals", 0, "examples", 1, "id"],
      `"${PERIOD_ID}" is used twice`,
    ],
    ["a nav entry with neither view nor href", (c) => delete c.nav[0].view, ["nav", 0], "a nav entry needs a view, or an href with needs and legacy: true"],
    ["a nav entry with both", (c) => (c.nav[0].href = "/microgrids/[id]/billing"), ["nav", 0, "view"], "a nav entry names a view or a legacy href, not both"],
    ["a view nav entry with needs", (c) => (c.nav[0].needs = ["microgrid"]), ["nav", 0, "view"], "a nav entry names a view or a legacy href, not both"],
    // Plugin and ids
    ["an unknown plugin", (c) => (c.plugin = "acme"), ["plugin"], '"acme" is not a plugin in the catalog'],
    ["an id without the alias", (c) => (c.actions[0].id = "metering.create-period"), ["actions", 0, "id"], '"metering.create-period" must start with the alias "billing."'],
    ["an id with the alias but no dot", (c) => (c.actions[0].id = "billingx.create-period"), ["actions", 0, "id"], '"billingx.create-period" must start with the alias "billing."'],
    ["a nav id without the alias", (c) => (c.nav[0].id = "metering.x"), ["nav", 0, "id"], '"metering.x" must start with the alias "billing."'],
    ["a view id without the alias", (c) => Object.assign(c.views[2], { id: "metering.x", examples: [{ ...c.views[2].examples[0], view: "metering.x" }] }), ["views", 2, "id"], '"metering.x" must start with the alias "billing."'],
    ["a signal id without the alias", (c) => (c.signals[0].id = "metering.x"), ["signals", 0, "id"], '"metering.x" must start with the alias "billing."'],
    ["a status id without the alias", (c) => (c.status = [{ id: "metering.x", load: fn }]), ["status", 0, "id"], '"metering.x" must start with the alias "billing."'],
    ["a malformed id", (c) => (c.signals[0].id = "billing.Period Due"), ["signals", 0, "id"]],
    ["a duplicate id", (c) => (c.actions[1].id = "billing.create-period"), ["actions", 1, "id"], '"billing.create-period" is used twice'],
    ["an ext schema without the alias", (c) => (c.views[1].ext.schema = "metering.review@1"), ["views", 1, "ext", "schema"], '"metering.review@1" must start with the alias "billing."'],
    ["an entity kind without the alias", (c) => (c.entities[0].kind = "billing.reminder"), ["entities", 0, "kind"], '"billing.reminder" must start with the alias "sms."'],
    // Confirmation levels
    ["a ceremony action without prepare", (c) => delete c.actions[2].prepare, ["actions", 2, "prepare"], "a ceremony action needs prepare"],
    ["a ceremony action an assistant may propose", (c) => (c.actions[2].humanOnly = false), ["actions", 2, "humanOnly"], "a ceremony action must be humanOnly"],
    ["a typed action without prepare", (c) => Object.assign(c.actions[0], { confirm: "typed", humanOnly: true }), ["actions", 0, "prepare"], "a typed action needs prepare"],
    ["a typed action an assistant may propose", (c) => Object.assign(c.actions[0], { confirm: "typed", humanOnly: false, prepare: fn }), ["actions", 0, "humanOnly"], "a typed action must be humanOnly"],
    ["a DELETE below typed", (c) => (c.actions[0].method = "DELETE"), ["actions", 0, "confirm"], "a DELETE action needs typed or ceremony confirmation"],
    ["a DELETE an assistant may propose", (c) => (c.actions[0].method = "DELETE"), ["actions", 0, "humanOnly"], "a DELETE action must be humanOnly"],
    ["a destructive action below typed", (c) => (c.actions[0].risk = "destructive"), ["actions", 0, "confirm"], "a destructive action needs typed or ceremony confirmation"],
    ["an external action without prepare", (c) => (c.actions[0].risk = "external"), ["actions", 0, "prepare"], "an external action needs prepare"],
    ["an external action without confirm", (c) => Object.assign(c.actions[0], { risk: "external", confirm: "none", prepare: fn }), ["actions", 0, "confirm"], "an external action needs at least confirm"],
    // Preparing again
    ["prepareAgainOn without prepare", (c) => (c.actions[0].prepareAgainOn = ["billing_changed"]), ["actions", 0, "prepareAgainOn"], "an action that prepares again needs prepare"],
    ["prepareAgainOn at level none", (c) => Object.assign(c.actions[0], { confirm: "none", prepare: fn, prepareAgainOn: ["billing_changed"] }), ["actions", 0, "prepareAgainOn"], "an action that prepares again needs a confirmation step"],
    ["a prepareAgainOn code listed twice", (c) => (c.actions[2].prepareAgainOn = ["billing_changed", "billing_changed"]), ["actions", 2, "prepareAgainOn"], "a code is listed twice"],
    ["a prepareAgainOn code that is not lower-case", (c) => (c.actions[2].prepareAgainOn = ["Billing-Changed"]), ["actions", 2, "prepareAgainOn", 0], "Expected a lower-case code"],
    ["an empty prepareAgainOn", (c) => (c.actions[2].prepareAgainOn = []), ["actions", 2, "prepareAgainOn"]],
    ["prepareWithValues without prepare", (c) => (c.actions[0].prepareWithValues = true), ["actions", 0, "prepareWithValues"], "an action that prepares with the form's values needs prepare"],
    ["prepareWithValues at level none", (c) => Object.assign(c.actions[0], { confirm: "none", prepare: fn, prepareWithValues: true }), ["actions", 0, "prepareWithValues"], "an action that prepares with the form's values needs a confirmation step"],
    ["prepareWithValues that is not true", (c) => (c.actions[2].prepareWithValues = false), ["actions", 2, "prepareWithValues"]],
    ["more than eight prepareAgainOn codes", (c) => (c.actions[2].prepareAgainOn = Array.from({ length: 9 }, (_, i) => `billing_changed_${i}`)), ["actions", 2, "prepareAgainOn"]],
    // A file
    ["a file beside fields a person enters", (c) => (c.actions[0].file = LOGO), ["actions", 0, "file"], "billing.create-period: an action that takes a file has no other field to enter, but its input has microgrid_id, start_date, end_date"],
    ["a file beside a bound body field", (c) => (c.actions[0].file = LOGO), ["actions", 0, "file"], "an action that takes a file cannot bind body fields"],
    ["a file on a ceremony action", (c) => (c.actions[2].file = LOGO), ["actions", 2, "file"], "a ceremony action cannot take a file: its confirmation is sent in a JSON body"],
    ["a file on a DELETE", (c) => Object.assign(c.actions[1], { file: LOGO, method: "DELETE", confirm: "typed", prepare: fn }), ["actions", 1, "file"], "a DELETE action cannot take a file"],
    ["a file field that is not lower-case", (c) => (c.actions[1].file = { ...LOGO, field: "Logo-File" }), ["actions", 1, "file", "field"], "Expected a lower-case field name"],
    ["a file with no media type", (c) => (c.actions[1].file = { ...LOGO, accept: [] }), ["actions", 1, "file", "accept"]],
    ["a file media type that is not one", (c) => (c.actions[1].file = { ...LOGO, accept: ["png"] }), ["actions", 1, "file", "accept", 0], "Expected a media type such as image/png"],
    ["a file media type listed twice", (c) => (c.actions[1].file = { ...LOGO, accept: ["image/png", "image/png"] }), ["actions", 1, "file", "accept"], "Each media type is listed once"],
    ["a file larger than a request can carry", (c) => (c.actions[1].file = { ...LOGO, maxBytes: 5 * 1024 * 1024 }), ["actions", 1, "file", "maxBytes"]],
    ["a file of no size", (c) => (c.actions[1].file = { ...LOGO, maxBytes: 0 }), ["actions", 1, "file", "maxBytes"]],
    ["an unknown file key", (c) => (c.actions[1].file = { ...LOGO, name: "logo.png" }), ["actions", 1, "file"], 'Unrecognized key: "name"'],
    // Segments and kinds
    ["a segment without a param", (c) => (c.views[0].params = {}), ["views", 0, "params"], 'params has no kind for the segment "id"'],
    ["a param that is not a segment", (c) => (c.views[0].params.periodId = "billingPeriod"), ["views", 0, "params", "periodId"], '"periodId" is not a segment of the path'],
    ["an entity that is not a param", (c) => (c.views[0].entity = "periodId"), ["views", 0, "entity"], "entity must name one of the params"],
    ["a path segment named twice", (c) => (c.actions[2].path = "/api/billing/[periodId]/[periodId]"), ["actions", 2, "path"], "each path segment needs its own name"],
    ["a bound path key that is not a segment", (c) => (c.actions[2].bind.path.id = "microgrid"), ["actions", 2, "bind", "path", "id"], '"id" is not a segment of the path'],
    ["an action segment left unbound", (c) => (c.actions[2].bind = {}), ["actions", 2, "bind", "path"], 'bind.path has no kind for the segment "periodId"'],
    ["another plugin's kind as a target", (c) => (c.actions[0].target = "sms.reminder"), ["actions", 0, "target"], '"sms.reminder" is neither a core entity kind nor one billing declares in entities'],
    ["another plugin's kind in a param", (c) => (c.views[0].params.id = "sms.reminder"), ["views", 0, "params", "id"]],
    ["another plugin's kind in a body binding", (c) => (c.actions[0].bind.body.microgrid_id = "sms.reminder"), ["actions", 0, "bind", "body", "microgrid_id"]],
    ["another plugin's kind in a path binding", (c) => (c.actions[2].bind.path.periodId = "sms.reminder"), ["actions", 2, "bind", "path", "periodId"]],
    ["another plugin's kind in attach", (c) => (c.views[0].attach.to = "sms.reminder"), ["views", 0, "attach", "to"]],
    ["another plugin's kind in search", (c) => (c.search = [{ prefix: "@", entity: "sms.reminder", find: fn }]), ["search", 0, "entity"]],
    // Navigation
    ["a nav entry naming a missing view", (c) => (c.nav[0].view = "billing.nope"), ["nav", 0, "view"], '"billing.nope" is not a view in this contribution'],
    ["a legacy entry whose needs miss a segment", (c) => (c.nav[1].needs = []), ["nav", 1, "needs"], "needs must name one kind for each segment of the href"],
    // Ownership
    ["a view path another plugin owns", (c) => (c.views[0].path = "/microgrids/[id]/operations"), ["views", 0, "path"], "the catalog gives /microgrids/[id]/operations to metering"],
    ["a legacy href another plugin owns", (c) => (c.nav[1].href = "/microgrids/[id]/setup/tenants"), ["nav", 1, "href"], "the catalog gives /microgrids/[id]/setup/tenants to community-management"],
    ["an action path another plugin owns", (c) => (c.actions[0].path = "/api/devices"), ["actions", 0, "path"], "the catalog gives /api/devices to metering"],
    ["a path nobody owns", (c) => (c.actions[0].path = "/api/nowhere"), ["actions", 0, "path"], "no plugin in the catalog owns /api/nowhere"],
    ["two views on one path", (c) => (c.views[2].path = c.views[1].path), ["views", 2, "path"], "another view already serves /microgrids/[id]/billing/[periodId]"],
    [
      "two views on one path with renamed placeholders",
      (c) => {
        c.views[2].path = "/microgrids/[mg]/billing/[period]";
        c.views[2].params = { mg: "microgrid", period: "billingPeriod" };
        c.views[2].entity = "period";
      },
      ["views", 2, "path"],
      "another view already serves /microgrids/[id]/billing/[periodId]",
    ],
    // Schemas
    ["a loose ext schema", (c) => (c.views[1].ext.zod = z.object({ tariffVersion: z.number() })), ["views", 1, "ext", "zod"], "ext objects must be strict (z.strictObject)"],
    ["an input JSON Schema cannot describe", (c) => (c.actions[0].input = z.strictObject({ at: z.date() })), ["actions", 0, "input"], "billing.create-period: the input cannot be described as JSON Schema: Date cannot be represented in JSON Schema"],
    ["an input that accepts any value", (c) => (c.actions[0].input = z.unknown()), ["actions", 0, "input"], "billing.create-period: the input accepts any value at its root; describe what it takes"],
    ["an input field that accepts any value", (c) => (c.actions[0].input = z.strictObject({ note: z.unknown().meta({ writeOnly: true }) })), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /properties/note; describe what it takes"],
    ["a loose input object", (c) => (c.actions[0].input = z.looseObject({ note: z.string() })), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /additionalProperties; describe what it takes"],
    ["an input object that is not strict", (c) => (c.actions[0].input = z.object({ note: z.string() })), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /additionalProperties; describe what it takes"],
    ["an input field of any JSON", (c) => (c.actions[0].input = z.strictObject({ data: z.json() })), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /$defs/__schema0; describe what it takes"],
    ["an input with a catchall of unknowns", (c) => (c.actions[0].input = z.strictObject({ note: z.string() }).catchall(z.unknown())), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /additionalProperties; describe what it takes"],
    ["an input list of unknowns", (c) => (c.actions[0].input = z.strictObject({ tiers: z.array(z.unknown()) })), ["actions", 0, "input"], "billing.create-period: the input accepts any value at /properties/tiers/items; describe what it takes"],
    // describeInput removes bound fields and confirmation from a root object's properties alone.
    ["an input whose root is a union", (c) => (c.actions[0].input = z.union([z.strictObject({ microgrid_id: z.uuid(), name: z.string() }), z.strictObject({ microgrid_id: z.uuid(), copy_of: z.uuid() })])), ["actions", 0, "input"], "billing.create-period: the input's root is not an object with properties; make it a z.strictObject"],
    ["an input whose root is a discriminated union", (c) => (c.actions[0].input = z.discriminatedUnion("mode", [z.strictObject({ mode: z.literal("new"), microgrid_id: z.uuid() }), z.strictObject({ mode: z.literal("copy"), microgrid_id: z.uuid() })])), ["actions", 0, "input"], "billing.create-period: the input's root is not an object with properties; make it a z.strictObject"],
    ["an input whose root is a record", (c) => (c.actions[0].input = z.record(z.string(), z.string())), ["actions", 0, "input"], "billing.create-period: the input's root is not an object with properties; make it a z.strictObject"],
    ["an input whose root is a scalar", (c) => (c.actions[0].input = z.string()), ["actions", 0, "input"], "billing.create-period: the input's root is not an object with properties; make it a z.strictObject"],
    // Examples
    ["a view without examples", (c) => (c.views[0].examples = []), ["views", 0, "examples"], "a view needs at least one example"],
    ["an example of another view", (c) => (c.views[0].examples[0].view = "billing.period-review"), ["views", 0, "examples", 0, "view"], "an example must name its view, billing.periods"],
    ["an example of another kind", (c) => (c.views[0].examples[0].kind = "record"), ["views", 0, "examples", 0, "kind"]],
    ["an example the model schema refuses", (c) => (c.views[0].examples[0].body.rows[0].cells.total.v = 1.5), ["views", 0, "examples", 0, "body", "rows", 0, "cells", "total", "v"]],
    ["an undeclared column", (c) => (c.views[0].declares.keys = ["period", "status", "energy", "total"]), ["views", 0, "examples", 0, "body", "columns", 2, "key"], '"bills" is not declared by the view'],
    ["an undeclared cell", (c) => (c.views[0].declares.keys = ["period", "status", "energy", "total"]), ["views", 0, "examples", 0, "body", "rows", 0, "cells", "bills"], '"bills" is not declared by the view'],
    ["an undeclared prefix", (c) => (c.views[1].declares.prefixes = []), ["views", 1, "examples", 0, "body", "rows", 0, "cells", "tier.1"], '"tier.1" is not declared by the view'],
    ["an undeclared total", (c) => (c.views[1].declares.keys = ["tenant", "payment"]), ["views", 1, "examples", 0, "body", "totals", "total"], '"total" is not declared by the view'],
    ["an undeclared record field", (c) => asKind(c, "record", { sections: [{ fields: [{ key: "secret", label: "S", value: TEXT }] }] }), ["views", 0, "examples", 0, "body", "sections", 0, "fields", 0, "key"], '"secret" is not declared by the view'],
    ["an undeclared tile", (c) => asKind(c, "metrics", { tiles: [{ key: "secret", label: "S", value: TEXT }] }), ["views", 0, "examples", 0, "body", "tiles", 0], '"secret" is not declared by the view'],
    ["an undeclared series", (c) => asKind(c, "metrics", { tiles: [], series: [{ key: "secret", label: "S", unit: "kW", points: [] }] }), ["views", 0, "examples", 0, "body", "series", 0], '"secret" is not declared by the view'],
    ["example ext on a view without one", (c) => delete c.views[1].ext, ["views", 1, "examples", 0, "ext"], "the view declares no ext"],
    ["example ext of another version", (c) => (c.views[1].examples[0].ext.schema = "billing.period-review@2"), ["views", 1, "examples", 0, "ext", "schema"], "expected billing.period-review@1"],
    ["example ext data the ext schema refuses", (c) => (c.views[1].examples[0].ext.data.tariffVersion = "one"), ["views", 1, "examples", 0, "ext", "data", "tariffVersion"]],
    ["an ext schema with an async check", (c) => (c.views[1].ext.zod = c.views[1].ext.zod.refine(async () => true)), ["views", 1, "examples", 0, "ext", "data"], "the ext schema cannot be checked synchronously"],
  ];

  it.each(cases)("refuses %s", (_rule, change, path, message) => {
    const isSms = path[0] === "entities";
    const error = refusal(change, CATALOG, isSms ? SMS_SURFACE : BILLING_SURFACE);
    expect(error.issues).toContainEqual(expect.objectContaining(message === undefined ? { path } : { path, message }));
  });
});

describe("actions held by the installation scope (#324)", () => {
  const at = (c: Draft, id: string) => c.actions.findIndex((a: Draft) => a.id === id);
  const refusedAt = (change: (c: Draft) => void, base: object = ORGANIZATION_DIRECTORY_SURFACE) => refusal(change, CATALOG, base).issues;

  it("accepts the organization directory's, an only action and actions the installation also holds", () => {
    expect(() => parseContribution(ORGANIZATION_DIRECTORY_SURFACE, CATALOG)).not.toThrow();
  });

  it.each<[string, (c: Draft) => void, string, string]>([
    [
      "an only action that binds an entity",
      (c) => (c.actions[at(c, "org.create-organization")].bind = { path: { id: "organization" } }),
      "bind",
      "an action no organization holds (installation: only) binds nothing",
    ],
    [
      "an only action that is targeted",
      (c) => delete c.actions[at(c, "org.create-organization")].targeted,
      "targeted",
      "an action no organization holds (installation: only) is targeted: false",
    ],
    [
      "an also action bound to a core kind",
      (c) => (c.actions[at(c, "org.update-organization")].installation = "also"),
      "installation",
      "an action the installation also holds binds only kinds of its own with heldByInstallation",
    ],
    [
      "an also action bound to a kind with no heldByInstallation",
      (c) => delete c.entities[0].heldByInstallation,
      "installation",
      "an action the installation also holds binds only kinds of its own with heldByInstallation",
    ],
    ["an also action that binds nothing", (c) => (c.actions[at(c, "org.create-organization")].installation = "also"), "installation", "an action the installation also holds binds only kinds of its own with heldByInstallation"],
  ])("refuses %s", (_rule, change, field, message) => {
    expect(refusedAt(change)).toContainEqual(expect.objectContaining({ path: expect.arrayContaining([field]), message }));
  });

  it("refuses installation on a plugin that is not core", () => {
    const issues = refusedAt((c) => {
      c.actions[0].installation = "also";
      c.entities[0].heldByInstallation = fn;
    }, SMS_SURFACE);
    expect(issues).toContainEqual(
      expect.objectContaining({ path: ["actions", 0, "installation"], message: "sms-reminders is not core, so its actions are held by an organization" }),
    );
  });
});

describe("tenant views and the tenant audience", () => {
  it("accepts the tenant app's contribution, and an explicit staff audience", () => {
    expect(parseContribution(TENANT_APP_SURFACE, CATALOG).alias).toBe("tenant");
    const c = copy(BILLING_SURFACE) as Draft;
    c.nav[0].audience = "staff";
    expect(() => parseContribution(c, CATALOG)).not.toThrow();
  });

  const legacyMy = { id: "tenant.legacy", title: "Mine", icon: "tenants", group: "operate", order: 1, href: "/my", needs: [], legacy: true };
  // [rule, change, path, message (exact; omitted where zod writes it)]
  const cases: [string, (c: Draft) => void, PropertyKey[], string?][] = [
    [
      "a tenant view with a path segment",
      (c) => Object.assign(c.views[0], { path: "/my/[id]", params: { id: "tenant" } }),
      ["views", 0, "params"],
      "a tenant view's path has no segments: its unit is the caller's",
    ],
    [
      "an attached tenant view",
      (c) => (c.views[0].attach = { to: "tenant", order: 1, hint: "tab" }),
      ["views", 0, "attach"],
      "a tenant view is never attached to another view",
    ],
    [
      "a staff entry, by default, for a tenant view",
      (c) => delete c.nav[0].audience,
      ["nav", 0, "audience"],
      "a nav entry that leads to a tenant view is for the tenant audience",
    ],
    [
      "a super-admin entry for a tenant view",
      (c) => (c.nav[0].audience = "super-admin"),
      ["nav", 0, "audience"],
      "a nav entry that leads to a tenant view is for the tenant audience",
    ],
    [
      "a staff legacy entry on a tenant view's path",
      (c) => c.nav.push(legacyMy),
      // Appended after the tenant app's own entries.
      ["nav", TENANT_APP_SURFACE.nav!.length, "audience"],
      "a nav entry that leads to a tenant view is for the tenant audience",
    ],
    ["a tenant entry for a view that is not a tenant view", (c) => delete c.views[0].scope, ["nav", 0, "audience"], "a tenant nav entry names a tenant view"],
    ["a tenant entry on a legacy href", (c) => (c.nav[0] = { ...legacyMy, audience: "tenant" }), ["nav", 0, "audience"], "a tenant nav entry names a tenant view"],
    ["an audience outside the enum", (c) => (c.nav[0].audience = "tenants"), ["nav", 0, "audience"]],
  ];

  it.each(cases)("refuses %s", (_rule, change, path, message) => {
    const error = refusal(change, CATALOG, TENANT_APP_SURFACE);
    expect(error.issues).toContainEqual(expect.objectContaining(message === undefined ? { path } : { path, message }));
  });
});

describe("assistant reading", () => {
  /** METERING_SURFACE without its two marks, which each case sets or leaves out itself. */
  const UNMARKED = (() => {
    const c = copy(METERING_SURFACE) as Draft;
    delete c.views[0].agent;
    delete c.signals[0].agent;
    return c;
  })();
  /** UNMARKED with the mark on its one view, metering.site-day. */
  const marked = (c: Draft) => (c.views[0].agent = "read");
  /** UNMARKED with the mark on its one watcher, metering.connection. */
  const watched = (c: Draft) => (c.signals[0].agent = "read");
  const issue = (path: PropertyKey[], message: string) => expect.objectContaining({ path, message });
  const unlisted = (noun: string, id: string) =>
    `"${id}" is not on the list of ${noun} an assistant may read (src/lib/gui/assistant-reads.ts)`;
  /** Any refusal by the list. */
  const onList = expect.objectContaining({ message: expect.stringContaining("is not on the list") });
  /** A view's entry that pins nothing it has, for views refused before the pin matters. */
  const bare = (id: string): AssistantRead => ({ kind: "view", id, declares: { keys: [], ext: null }, links: [] });
  /** Site-day's entry, pinning what the view declares today. */
  const siteDayEntry = (): Extract<AssistantRead, { kind: "view" }> => ({
    kind: "view",
    id: "metering.site-day",
    declares: { keys: [...SITE_DAY_KEYS], ext: { schema: "metering.site-day@2", paths: extKeyPaths(SiteDayExt) } },
    links: ["metering.day-previous"],
    withhold: { ext: ["timezoneNotice"] },
  });
  const SITE_DAY: readonly AssistantRead[] = [siteDayEntry()];
  const CONNECTION: readonly AssistantRead[] = [{ kind: "watcher", id: "metering.connection" }];

  // ADR-007 decision 8: A1's and A3's pull requests add the first entries, one each,
  // with the mark. Each of them changes this.
  it("lists metering.site-day, metering.connection, operations.investigation, the three tenant views and Site checks' two views and nothing else", () => {
    expect(ASSISTANT_READS.map((r) => `${r.kind} ${r.id}`)).toEqual([
      "view metering.site-day",
      "watcher metering.connection",
      "view operations.investigation",
      "view tenant.home",
      "view tenant.usage-month",
      "view tenant.usage-day",
      "view checks.runs",
      "view checks.run",
    ]);
  });

  describe("Site checks' entries (#525)", () => {
    const entry = (id: string) => ASSISTANT_READS.find((r) => r.id === id) as Extract<AssistantRead, { kind: "view" }>;

    it("are the real contribution's, which registers with the real list", () => {
      expect(SITE_CHECKS_SURFACE.views?.map((v) => [v.id, v.agent])).toEqual([
        ["checks.runs", "read"],
        ["checks.run", "read"],
      ]);
      expect(() => parseContribution(SITE_CHECKS_SURFACE, CATALOG)).not.toThrow();
      expect([...entry("checks.runs").declares.keys].sort()).toEqual([...RUNS_KEYS].sort());
      expect(entry("checks.runs").declares.ext).toEqual({ schema: RUNS_EXT_SCHEMA, paths: extKeyPaths(RunsExt) });
      expect([...entry("checks.run").declares.keys].sort()).toEqual([...RUN_KEYS].sort());
      expect(entry("checks.run").declares.ext).toEqual({ schema: RUN_EXT_SCHEMA, paths: extKeyPaths(RunExt) });
    });

    it("withhold every run title, line comment and line revision, hand an assistant no link, and serve an agent client", () => {
      expect(entry("checks.runs").withhold).toEqual({ ext: ["runs.title"] });
      expect(entry("checks.run").withhold).toEqual({ ext: ["lines.comment", "lines.revision", "title"] });
      for (const id of ["checks.runs", "checks.run"]) {
        expect(entry(id).links, id).toEqual([]);
        expect(entry(id).agentClient, id).toBe(true);
      }
    });

    it("refuses the real contribution with a field added to the run view's ext", () => {
      const wider = RunExt.extend({ startedBy: z.string().max(64).optional() });
      const error = refusal((c) => (c.views[1].ext = { ...c.views[1].ext, zod: wider }), CATALOG, SITE_CHECKS_SURFACE, ASSISTANT_READS);
      expect(error.issues).toHaveLength(1);
      expect(error.issues[0].message).toContain(`"checks.run"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts`);
      expect(error.issues[0].message).toContain("startedBy");
    });
  });

  describe("tenant.usage-day's entry (#302)", () => {
    const listed = ASSISTANT_READS.find((r) => r.id === "tenant.usage-day") as Extract<AssistantRead, { kind: "view" }>;
    const others = ASSISTANT_READS.filter((r) => r.id !== "tenant.usage-day");

    it("is the real contribution's, which registers with the real list", () => {
      expect(TENANT_APP_SURFACE.views?.[2]).toMatchObject({ id: "tenant.usage-day", scope: "tenant", agent: "read" });
      expect(() => parseContribution(TENANT_APP_SURFACE, CATALOG)).not.toThrow();
      // The same as the view declares and the walk finds today: the entry is pasted, never computed.
      expect([...listed.declares.keys].sort()).toEqual([...TENANT_USAGE_DAY_KEYS].sort());
      expect(listed.declares.ext).toEqual({ schema: TENANT_USAGE_DAY_EXT_SCHEMA, paths: extKeyPaths(TenantUsageDayExt) });
    });

    it("hands an assistant no link, withholds nothing, and serves the tenant's own agent client", () => {
      expect(listed.links).toEqual([]);
      expect(listed).not.toHaveProperty("withhold");
      expect(listed.agentClient).toBe(true);
    });

    it("refuses the real contribution with one more key", () => {
      const error = refusal((c) => (c.views[2].declares.keys = [...c.views[2].declares.keys, "meter"]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 2, "declares", "keys"],
          `"tenant.usage-day"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: keys (not in the entry: meter)`,
        ),
      ]);
    });

    it("refuses the real contribution with a field added to its ext", () => {
      const wider = TenantUsageDayExt.extend({ meterIds: z.array(z.string().max(64)).max(50).optional() });
      const error = refusal((c) => (c.views[2].ext = { ...c.views[2].ext, zod: wider }), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 2, "ext", "zod"],
          `"tenant.usage-day"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: ext paths (not in the entry: meterIds)`,
        ),
      ]);
    });

    it("refuses the real contribution if its hours go under a key prefix", () => {
      const error = refusal((c) => (c.views[2].declares.prefixes = ["hour."]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toContainEqual(
        issue(["views", 2, "agent"], "a view an assistant may read declares its keys by name, not by prefix"),
      );
    });

    it("refuses the real contribution without its entry", () => {
      const error = refusal(() => {}, CATALOG, TENANT_APP_SURFACE, others);
      expect(error.issues).toEqual([issue(["views", 2, "agent"], unlisted("views", "tenant.usage-day"))]);
    });
  });

  describe("tenant.usage-month's entry (#302)", () => {
    const listed = ASSISTANT_READS.find((r) => r.id === "tenant.usage-month") as Extract<AssistantRead, { kind: "view" }>;
    const others = ASSISTANT_READS.filter((r) => r.id !== "tenant.usage-month");

    it("is the real contribution's, which registers with the real list", () => {
      expect(TENANT_APP_SURFACE.views?.[1]).toMatchObject({ id: "tenant.usage-month", scope: "tenant", agent: "read" });
      expect(() => parseContribution(TENANT_APP_SURFACE, CATALOG)).not.toThrow();
      // The same as the view declares and the walk finds today: the entry is pasted, never computed.
      expect([...listed.declares.keys].sort()).toEqual([...TENANT_USAGE_MONTH_KEYS].sort());
      expect(listed.declares.ext).toEqual({ schema: TENANT_USAGE_MONTH_EXT_SCHEMA, paths: extKeyPaths(TenantUsageMonthExt) });
    });

    it("hands an assistant no link, withholds nothing, and serves the tenant's own agent client", () => {
      expect(listed.links).toEqual([]);
      expect(listed).not.toHaveProperty("withhold");
      expect(listed.agentClient).toBe(true);
    });

    it("refuses the real contribution with one more key", () => {
      const error = refusal((c) => (c.views[1].declares.keys = [...c.views[1].declares.keys, "meter"]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 1, "declares", "keys"],
          `"tenant.usage-month"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: keys (not in the entry: meter)`,
        ),
      ]);
    });

    it("refuses the real contribution with a field added to its ext", () => {
      const wider = TenantUsageMonthExt.extend({ meters: z.array(z.string().max(64)).max(50).optional() });
      const error = refusal((c) => (c.views[1].ext = { ...c.views[1].ext, zod: wider }), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 1, "ext", "zod"],
          `"tenant.usage-month"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: ext paths (not in the entry: meters)`,
        ),
      ]);
    });

    it("refuses the real contribution if its days go under a key prefix", () => {
      const error = refusal((c) => (c.views[1].declares.prefixes = ["day."]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toContainEqual(
        issue(["views", 1, "agent"], "a view an assistant may read declares its keys by name, not by prefix"),
      );
    });

    it("refuses the real contribution without its entry", () => {
      const error = refusal(() => {}, CATALOG, TENANT_APP_SURFACE, others);
      expect(error.issues).toEqual([issue(["views", 1, "agent"], unlisted("views", "tenant.usage-month"))]);
    });
  });

  describe("tenant.home's entry (#302)", () => {
    const listed = ASSISTANT_READS.find((r) => r.id === "tenant.home") as Extract<AssistantRead, { kind: "view" }>;
    const others = ASSISTANT_READS.filter((r) => r.id !== "tenant.home");

    it("is the real contribution's, which registers with the real list", () => {
      expect(TENANT_APP_SURFACE.views?.[0]).toMatchObject({ id: "tenant.home", scope: "tenant", agent: "read" });
      expect(() => parseContribution(TENANT_APP_SURFACE, CATALOG)).not.toThrow();
      // The same as the view declares today: the entry is pasted, never computed.
      expect([...listed.declares.keys].sort()).toEqual([...TENANT_HOME_KEYS].sort());
      expect(listed.declares.ext).toBeNull();
    });

    it("hands an assistant no link, withholds nothing, and serves the tenant's own agent client", () => {
      expect(listed).toEqual({
        kind: "view",
        id: "tenant.home",
        declares: { keys: ["unit", "microgrid", "month", "monthNote", "meters"], ext: null },
        links: [],
        agentClient: true,
      });
    });

    it("refuses the real contribution with one more key", () => {
      const error = refusal((c) => (c.views[0].declares.keys = [...c.views[0].declares.keys, "phone"]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 0, "declares", "keys"],
          `"tenant.home"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: keys (not in the entry: phone)`,
        ),
      ]);
    });

    it("refuses the real contribution if its meters go back under a key prefix", () => {
      const error = refusal((c) => (c.views[0].declares.prefixes = ["meter."]), CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
      expect(error.issues).toContainEqual(
        issue(["views", 0, "agent"], "a view an assistant may read declares its keys by name, not by prefix"),
      );
    });

    it("refuses the real contribution without its entry", () => {
      const error = refusal(() => {}, CATALOG, TENANT_APP_SURFACE, others);
      expect(error.issues).toEqual([issue(["views", 0, "agent"], unlisted("views", "tenant.home"))]);
    });
  });

  describe("metering.site-day's entry", () => {
    const listed = ASSISTANT_READS.find((r) => r.id === "metering.site-day") as Extract<AssistantRead, { kind: "view" }>;

    it("is the real contribution's, which registers with the real list", () => {
      expect(METERING_SURFACE.views?.[0]).toMatchObject({ id: "metering.site-day", agent: "read" });
      expect(() => parseContribution(METERING_SURFACE, CATALOG)).not.toThrow();
      // The same as the walk finds today: the entry is pasted, never computed.
      expect([...listed.declares.keys].sort()).toEqual([...SITE_DAY_KEYS].sort());
      expect(listed.declares.ext).toEqual({ schema: "metering.site-day@2", paths: extKeyPaths(SiteDayExt) });
    });

    it("withholds the time zone notice and never lists its link", () => {
      expect(listed.withhold).toEqual({ ext: ["timezoneNotice"] });
      expect(listed.links).not.toContain("metering.set-timezone");
    });

    it("refuses the real contribution with one more key", () => {
      const error = refusal((c) => (c.views[0].declares.keys = [...c.views[0].declares.keys, "revenue"]), CATALOG, METERING_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([
        issue(
          ["views", 0, "declares", "keys"],
          `"metering.site-day"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: keys (not in the entry: revenue)`,
        ),
      ]);
    });

    it("refuses the real contribution without its entry", () => {
      const error = refusal(() => {}, CATALOG, METERING_SURFACE, CONNECTION);
      expect(error.issues).toEqual([issue(["views", 0, "agent"], unlisted("views", "metering.site-day"))]);
    });
  });

  describe("metering.connection's entry", () => {
    const listed = ASSISTANT_READS.find((r) => r.id === "metering.connection");

    it("is the real contribution's, which registers with the real list", () => {
      expect(METERING_SURFACE.signals?.[0]).toMatchObject({ id: "metering.connection", agent: "read" });
      expect(() => parseContribution(METERING_SURFACE, CATALOG)).not.toThrow();
    });

    it("pins the id and nothing else: a signal's fields are the contract's", () => {
      expect(listed).toEqual({ kind: "watcher", id: "metering.connection" });
    });

    it("refuses the real contribution without its entry", () => {
      const error = refusal(() => {}, CATALOG, METERING_SURFACE, SITE_DAY);
      expect(error.issues).toEqual([issue(["signals", 0, "agent"], unlisted("watchers", "metering.connection"))]);
    });

    it("refuses the mark on the watcher once its id differs from the entry's", () => {
      const error = refusal((c) => (c.signals[0].id = "metering.connection-state"), CATALOG, METERING_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([issue(["signals", 0, "agent"], unlisted("watchers", "metering.connection-state"))]);
    });

    it("lists no other metering watcher: the edge status watcher stays unmarked", () => {
      expect(METERING_SURFACE.signals?.find((s) => s.id === "metering.edge-status")).not.toHaveProperty("agent");
      const error = refusal((c) => (c.signals[1].agent = "read"), CATALOG, METERING_SURFACE, ASSISTANT_READS);
      expect(error.issues).toEqual([issue(["signals", 1, "agent"], unlisted("watchers", "metering.edge-status"))]);
    });
  });

  describe("views", () => {
    it("accepts the mark on a listed view about an organization's records that takes no signals", () => {
      const c = copy(UNMARKED) as Draft;
      marked(c);
      expect(c.views[0].params).toEqual({ id: "microgrid" });
      expect(parseContribution(c, CATALOG, SITE_DAY).contribution.views?.[0].agent).toBe("read");
    });

    it("refuses the mark on a view that is not on the list", () => {
      const error = refusal(marked, CATALOG, UNMARKED, []);
      expect(error.issues).toEqual([issue(["views", 0, "agent"], unlisted("views", "metering.site-day"))]);
    });

    it("refuses the mark on a view listed as a watcher", () => {
      const error = refusal(marked, CATALOG, UNMARKED, [{ kind: "watcher", id: "metering.site-day" }]);
      expect(error.issues).toEqual([issue(["views", 0, "agent"], unlisted("views", "metering.site-day"))]);
    });

    it("refuses the mark on each of billing's views, even listed", () => {
      const listed = BILLING_SURFACE.views!.map((v) => bare(v.id));
      const error = refusal((c) => c.views.forEach((v: Draft) => (v.agent = "read")), CATALOG, BILLING_SURFACE, listed);
      for (const i of BILLING_SURFACE.views!.keys())
        expect(error.issues).toContainEqual(issue(["views", i, "agent"], "a billing view cannot be read by an assistant"));
      expect(error.issues).not.toContainEqual(onList);
    });

    it("refuses the mark on payments' views, even listed", () => {
      const error = refusal(marked, CATALOG, PAYMENTS_SURFACE, [bare(PAYMENTS_SURFACE.views![0].id)]);
      expect(error.issues).toContainEqual(issue(["views", 0, "agent"], "a payments view cannot be read by an assistant"));
      expect(error.issues).not.toContainEqual(onList);
    });

    // Decided by the contributing plugin, whatever the view's id: the same view
    // contributed by each of these is refused, alongside the alias and
    // ownership issues it also raises there.
    it.each(["billing", "payments", "pesapal", "sms-reminders"])(
      "refuses the mark on a listed view contributed by %s",
      (plugin) => {
        const error = refusal((c) => Object.assign(c, { plugin }) && marked(c), CATALOG, UNMARKED, SITE_DAY);
        expect(error.issues).toContainEqual(issue(["views", 0, "agent"], `a ${plugin} view cannot be read by an assistant`));
      },
    );

    it.each(["tenant", "device", "rateSchedule", "billingPeriod", "lineItem", "paymentAttempt"])(
      "refuses the mark on a listed view whose path names a %s",
      (kind) => {
        const error = refusal(
          (c) => Object.assign(c.views[0], { params: { id: kind } }) && marked(c),
          CATALOG,
          UNMARKED,
          SITE_DAY,
        );
        expect(error.issues).toEqual([issue(["views", 0, "agent"], `a view whose path names a ${kind} cannot be read by an assistant`)]);
      },
    );

    // Metering does not declare the kind, so the param is refused for that too;
    // the mark's refusal is the one asked about.
    it("refuses the mark on a listed view whose path names a tenant's access", () => {
      const kind = "community.tenant-access";
      const error = refusal((c) => Object.assign(c.views[0], { params: { id: kind } }) && marked(c), CATALOG, METERING_SURFACE, SITE_DAY);
      expect(error.issues).toContainEqual(issue(["views", 0, "agent"], `a view whose path names a ${kind} cannot be read by an assistant`));
    });

    // A listed view of a plugin whose views may be listed, so the navigation
    // it is reached from is the only thing that refuses the mark. nav[2] is
    // metering's configure legacy entry, pointed here at site-day's own path.
    it.each([
      ["configure navigation", (c: Draft) => Object.assign(c.nav[0], { group: "configure" }), "configure"],
      ["system navigation", (c: Draft) => Object.assign(c.nav[0], { group: "system" }), "system"],
      ["a configure legacy href", (c: Draft) => Object.assign(c.nav[2], { href: "/microgrids/[id]/operations" }), "configure"],
      [
        "a configure legacy href with renamed placeholders",
        (c: Draft) => Object.assign(c.nav[2], { href: "/microgrids/[microgridId]/operations" }),
        "configure",
      ],
    ] as const)("refuses the mark on a listed view reached from %s", (_where, reach, group) => {
      const error = refusal(
        (c) => {
          reach(c);
          marked(c);
        },
        CATALOG,
        UNMARKED,
        SITE_DAY,
      );
      expect(error.issues).toEqual([issue(["views", 0, "agent"], `a view reached from ${group} navigation cannot be read by an assistant`)]);
    });

    it("refuses the mark on a listed view that takes signals", () => {
      const error = refusal(
        (c) => {
          delete c.views[0].attach;
          Object.assign(c.views[0], { takesSignals: true });
          marked(c);
        },
        CATALOG,
        UNMARKED,
        SITE_DAY,
      );
      expect(error.issues).toEqual([issue(["views", 0, "agent"], "a view that takes signals cannot be read by an assistant")]);
    });

    it("refuses the mark on a listed view that declares a key prefix", () => {
      const error = refusal(
        (c) => {
          c.views[0].declares.prefixes = ["reading."];
          marked(c);
        },
        CATALOG,
        UNMARKED,
        SITE_DAY,
      );
      expect(error.issues).toEqual([
        issue(["views", 0, "agent"], "a view an assistant may read declares its keys by name, not by prefix"),
      ]);
    });

    it("accepts the mark on a listed view whose prefix list is empty", () => {
      const c = copy(UNMARKED) as Draft;
      c.views[0].declares.prefixes = [];
      marked(c);
      expect(parseContribution(c, CATALOG, SITE_DAY).contribution.views?.[0].agent).toBe("read");
    });

    // ADR-007 decision 10 (RFC #259 § 5): a tenant view's mark is checked as
    // any view's. The host serves it only to an agent client signed in as
    // that tenant (dispatchTenantView in ../view.ts).
    describe("a tenant view", () => {
      /**
       * tenant.usage-day's entry, pinning what the view declares today, as
       * any tenant view's would. All three tenant views are marked and
       * listed (#302), so the day view stands in for an unmarked one here:
       * UNMARKED_TENANT is the real contribution with its mark taken off,
       * checked against the real list without its entry.
       */
      const dayEntry = (): Extract<AssistantRead, { kind: "view" }> => ({
        kind: "view",
        id: "tenant.usage-day",
        declares: {
          keys: [...TENANT_USAGE_DAY_KEYS],
          ext: { schema: TENANT_USAGE_DAY_EXT_SCHEMA, paths: extKeyPaths(TenantUsageDayExt) },
        },
        links: [],
      });
      const UNMARKED_TENANT = (() => {
        const c = copy(TENANT_APP_SURFACE) as Draft;
        delete c.views[2].agent;
        return c;
      })();
      const markDay = (c: Draft) => (c.views[2].agent = "read");
      /** The real list without the day's entry, which tenant.home and tenant.usage-month, marked in the real contribution, need. */
      const WITHOUT_DAY = ASSISTANT_READS.filter((r) => r.id !== "tenant.usage-day");
      const withDay = (entry: AssistantRead) => [...WITHOUT_DAY, entry];

      it("may carry the mark once listed and pinned, as any view may", () => {
        expect(UNMARKED_TENANT.views[2]).toMatchObject({ id: "tenant.usage-day", scope: "tenant" });
        expect(UNMARKED_TENANT.views[2]).not.toHaveProperty("agent");
        expect(() => parseContribution(UNMARKED_TENANT, CATALOG, WITHOUT_DAY)).not.toThrow();
        const c = copy(UNMARKED_TENANT) as Draft;
        markDay(c);
        expect(parseContribution(c, CATALOG, withDay(dayEntry())).contribution.views?.[2].agent).toBe("read");
      });

      it("is refused the mark while it is not on the list", () => {
        const error = refusal(markDay, CATALOG, UNMARKED_TENANT, WITHOUT_DAY);
        expect(error.issues).toEqual([issue(["views", 2, "agent"], unlisted("views", "tenant.usage-day"))]);
      });

      it("is refused the mark while its declaration differs from its entry", () => {
        const error = refusal(markDay, CATALOG, UNMARKED_TENANT, withDay({ ...dayEntry(), declares: { ...dayEntry().declares, keys: [] } }));
        expect(error.issues).toContainEqual(expect.objectContaining({ path: ["views", 2, "declares", "keys"] }));
      });

      it("is refused the mark, listed, while it declares a key prefix", () => {
        const error = refusal(
          (c) => {
            markDay(c);
            c.views[2].declares.prefixes = ["hour."];
          },
          CATALOG,
          UNMARKED_TENANT,
          withDay(dayEntry()),
        );
        expect(error.issues).toContainEqual(
          issue(["views", 2, "agent"], "a view an assistant may read declares its keys by name, not by prefix"),
        );
        expect(error.issues).not.toContainEqual(onList);
      });
    });

    // TENANT_VIEWS_ONLY: the tenant app reads "per view" only so that its
    // tenant views may be listed. Any other view it contributes would reach a
    // staff member's assistant, so neither the mark nor a list entry passes,
    // whatever ASSISTANT_READING says.
    describe("a tenant app view that is not a tenant view", () => {
      const NOT_TENANT = "a tenant-app view that is not a tenant view cannot be read by an assistant";
      const NOT_LISTABLE = `a tenant-app view that is not a tenant view cannot be on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)`;
      const asTenantApp = (c: Draft) => Object.assign(c, { plugin: "tenant-app" });

      it("is the rule's only plugin", () => {
        expect([...TENANT_VIEWS_ONLY]).toEqual(["tenant-app"]);
        expect(ASSISTANT_READING["tenant-app"]).toBe("per view");
      });

      it.each(["organization", "installation"] as const)("is refused the mark, listed and pinned, on a view of scope %s", (scope) => {
        const error = refusal(
          (c) => asTenantApp(c) && Object.assign(c.views[0], { scope }) && marked(c),
          CATALOG,
          UNMARKED,
          SITE_DAY,
        );
        expect(error.issues).toContainEqual(issue(["views", 0, "agent"], NOT_TENANT));
        expect(error.issues).toContainEqual(issue(["views", 0, "agent"], NOT_LISTABLE));
      });

      it("is refused a list entry even unmarked", () => {
        const error = refusal(asTenantApp, CATALOG, UNMARKED, SITE_DAY);
        expect(error.issues).toContainEqual(issue(["views", 0, "agent"], NOT_LISTABLE));
        expect(error.issues).not.toContainEqual(issue(["views", 0, "agent"], NOT_TENANT));
      });

      it("leaves the tenant app's own tenant views to the list and the pin", () => {
        expect(() => parseContribution(TENANT_APP_SURFACE, CATALOG)).not.toThrow();
        const c = copy(TENANT_APP_SURFACE) as Draft;
        expect(c.views.every((v: Draft) => v.scope === "tenant")).toBe(true);
      });
    });
  });

  // ADR-007 decision 8: a marked view's declaration is pinned by its entry.
  describe("the pin", () => {
    const differs = (what: string) => expect.stringContaining(`"metering.site-day"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: ${what}`);
    /** UNMARKED marked, refused against `entry` (site-day's, changed by `edit`). */
    const pinned = (change: (c: Draft) => void, edit: (e: ReturnType<typeof siteDayEntry>) => void = () => {}) => {
      const entry = siteDayEntry();
      edit(entry);
      return refusal(
        (c) => {
          marked(c);
          change(c);
        },
        CATALOG,
        UNMARKED,
        [entry],
      );
    };

    it("accepts a marked view whose declaration is its entry's, keys in any order", () => {
      const entry = siteDayEntry();
      const c = copy(UNMARKED) as Draft;
      marked(c);
      c.views[0].declares.keys = [...SITE_DAY_KEYS].reverse();
      expect(parseContribution(c, CATALOG, [entry]).contribution.views?.[0].agent).toBe("read");
    });

    it("refuses a key the view adds, and one it drops", () => {
      const added = pinned((c) => (c.views[0].declares.keys = [...SITE_DAY_KEYS, "revenue"]));
      expect(added.issues).toEqual([issue(["views", 0, "declares", "keys"], differs("keys (not in the entry: revenue)"))]);
      const dropped = pinned((c) => (c.views[0].declares.keys = SITE_DAY_KEYS.filter((k) => k !== "soc")));
      // The examples' soc series is now undeclared too.
      expect(dropped.issues).toContainEqual(issue(["views", 0, "declares", "keys"], differs("keys (not in the view: soc)")));
    });

    it("refuses an entry that names a key twice", () => {
      const error = pinned(() => {}, (e) => (e.declares = { ...e.declares, keys: [...e.declares.keys, "soc"] }));
      expect(error.issues).toEqual([issue(["views", 0, "declares", "keys"], differs("the entry names a key twice"))]);
    });

    it("refuses an entry that names an ext path twice", () => {
      const error = pinned(() => {}, (e) => (e.declares = { ...e.declares, ext: { ...e.declares.ext!, paths: [...e.declares.ext!.paths, "date"] } }));
      expect(error.issues).toEqual([issue(["views", 0, "ext", "zod"], differs("the entry names an ext path twice"))]);
    });

    it("refuses a new ext version, and an ext the entry does not pin", () => {
      const v3 = pinned((c) => (c.views[0].ext = { ...c.views[0].ext, schema: "metering.site-day@3" }));
      expect(v3.issues).toContainEqual(
        issue(["views", 0, "ext", "schema"], differs("ext schema (the view's is metering.site-day@3, the entry's metering.site-day@2)")),
      );
      const none = pinned(() => {}, (e) => (e.declares = { ...e.declares, ext: null }));
      expect(none.issues).toContainEqual(
        issue(["views", 0, "ext", "schema"], differs("ext schema (the view's is metering.site-day@2, the entry's none)")),
      );
    });

    it("refuses a field added to the ext at any depth", () => {
      const options = (SiteDayExt._zod.def as unknown as { options: z.ZodObject[] }).options;
      const wider = z.discriminatedUnion("state", [
        options[0].extend({ sources: (options[0].shape.sources as z.ZodObject).extend({ wind: z.boolean().optional() }) }),
        options[1],
        options[2],
      ]);
      const error = pinned((c) => (c.views[0].ext = { ...c.views[0].ext, zod: wider }));
      expect(error.issues).toEqual([issue(["views", 0, "ext", "zod"], differs("ext paths (not in the entry: sources.wind)"))]);
    });

    it("refuses an entry that withholds a path it does not pin, or one that cannot be withheld", () => {
      const unpinned = pinned(() => {}, (e) => (e.withhold = { ext: ["address"] }));
      expect(unpinned.issues).toEqual([
        issue(["views", 0, "ext"], `"metering.site-day"'s entry in src/lib/gui/assistant-reads.ts withholds "address", which is not one of its pinned ext paths`),
      ]);
      const required = pinned(() => {}, (e) => (e.withhold = { ext: ["notes"] }));
      expect(required.issues).toEqual([
        issue(
          ["views", 0, "ext"],
          `"metering.site-day"'s entry in src/lib/gui/assistant-reads.ts withholds "notes", which the ext schema does not let be null everywhere it is, nor optional everywhere`,
        ),
      ]);
    });

    it("refuses a link id of another plugin's", () => {
      const error = pinned(() => {}, (e) => (e.links = ["metering.day-previous", "billing.savings"]));
      expect(error.issues).toEqual([
        issue(["views", 0, "agent"], `"metering.site-day"'s entry in src/lib/gui/assistant-reads.ts lists the link "billing.savings", which must start with the alias "metering."`),
      ]);
    });

    it("does not pin a view that is listed but not marked", () => {
      const entry = siteDayEntry();
      entry.declares = { keys: [], ext: null };
      expect(() => parseContribution(UNMARKED, CATALOG, [entry])).not.toThrow();
    });
  });

  describe("watchers", () => {
    it("accepts the mark on a listed watcher", () => {
      const c = copy(UNMARKED) as Draft;
      watched(c);
      expect(parseContribution(c, CATALOG, CONNECTION).contribution.signals?.[0].agent).toBe("read");
    });

    it("refuses the mark on a watcher that is not on the list", () => {
      const error = refusal(watched, CATALOG, UNMARKED, []);
      expect(error.issues).toEqual([issue(["signals", 0, "agent"], unlisted("watchers", "metering.connection"))]);
    });

    it("refuses the mark on a watcher listed as a view", () => {
      const error = refusal(watched, CATALOG, UNMARKED, [bare("metering.connection")]);
      expect(error.issues).toEqual([issue(["signals", 0, "agent"], unlisted("watchers", "metering.connection"))]);
    });

    it.each([
      ["billing", BILLING_SURFACE],
      ["payments", PAYMENTS_SURFACE],
    ] as const)("refuses the mark on every %s watcher, even listed", (plugin, base) => {
      const listed = base.signals!.map((s) => ({ kind: "watcher" as const, id: s.id }));
      const error = refusal((c) => c.signals.forEach((s: Draft) => (s.agent = "read")), CATALOG, base, listed);
      expect(error.issues).toEqual(
        base.signals!.map((_, i) => issue(["signals", i, "agent"], `a ${plugin} watcher cannot be read by an assistant`)),
      );
    });

    // TENANT_VIEWS_ONLY: the tenant app's views may be listed as tenant views,
    // which the host serves only to the tenant's own agent client; a watcher's
    // signals have no such limit, so no tenant app watcher passes.
    describe("of the tenant app", () => {
      /** TENANT_APP_SURFACE with UNMARKED's watcher, renamed to the tenant app's alias. */
      const withWatcher = (c: Draft) => {
        c.signals = [{ ...copy(UNMARKED.signals![0]), id: "tenant.connection" }];
      };
      const markedWatcher = (c: Draft) => {
        withWatcher(c);
        c.signals[0].agent = "read";
      };
      const NOT_READ = "a tenant-app watcher cannot be read by an assistant";
      const NOT_LISTABLE = `a tenant-app watcher cannot be on the list of watchers an assistant may read (src/lib/gui/assistant-reads.ts)`;
      /** The real list, which tenant.home, marked in the real contribution, needs, and the watcher's entry. */
      const LISTED: readonly AssistantRead[] = [...ASSISTANT_READS, { kind: "watcher", id: "tenant.connection" }];

      it("registers unmarked and unlisted", () => {
        const c = copy(TENANT_APP_SURFACE) as Draft;
        withWatcher(c);
        expect(() => parseContribution(c, CATALOG, ASSISTANT_READS)).not.toThrow();
      });

      it("refuses the mark on a listed watcher", () => {
        const error = refusal(markedWatcher, CATALOG, TENANT_APP_SURFACE, LISTED);
        expect(error.issues).toEqual([issue(["signals", 0, "agent"], NOT_READ), issue(["signals", 0, "agent"], NOT_LISTABLE)]);
      });

      it("refuses the mark on an unlisted watcher", () => {
        const error = refusal(markedWatcher, CATALOG, TENANT_APP_SURFACE, ASSISTANT_READS);
        expect(error.issues).toEqual([
          issue(["signals", 0, "agent"], NOT_READ),
          issue(["signals", 0, "agent"], unlisted("watchers", "tenant.connection")),
        ]);
      });

      it("refuses a list entry on an unmarked watcher", () => {
        const error = refusal(withWatcher, CATALOG, TENANT_APP_SURFACE, LISTED);
        expect(error.issues).toEqual([issue(["signals", 0, "agent"], NOT_LISTABLE)]);
      });
    });

    it("refuses a mark other than read", () => {
      const error = refusal((c) => (c.signals[0].agent = "write"), CATALOG, UNMARKED, CONNECTION);
      expect(error.issues).toContainEqual(expect.objectContaining({ path: ["signals", 0, "agent"] }));
    });
  });

  it("has a decision for every plugin in the catalog, and none for a plugin outside it", () => {
    // A new plugin needs a decision before its views can be marked or refused
    // on purpose; one missing here is refused at registration.
    expect(Object.keys(ASSISTANT_READING).sort()).toEqual(MGM_BUNDLED_PLUGINS.map((p) => p.name).sort());
  });

  it("reads the operations plugin per view, and the plugins ADR-007 keeps from an assistant not at all", () => {
    // ADR-007 decision 9, decided by the pull request that lists the
    // investigation view (#133 A3-5): the operations plugin's views may be
    // marked one by one, each on the list. Billing, payments and Pesapal carry
    // bills, payments and tenants and stay refused; the tenant app is "per
    // view" for tenant views only (#259 D2); the assistant plugin contributes
    // nothing to read; Notifying holds people's own subscriptions and the
    // mail sent to them, and contributes nothing yet (#468); Monitoring
    // contributes nothing yet, and its incidents wait for their own listing
    // (#471, RFC #454 non-goals); ERPNext contributes nothing yet, and what
    // it will show are billing records under another name (RFC #494). Site
    // checks is "per view" since its two views were listed (#525), with run
    // titles and comments withheld and no photo in either (ADR-013 decision
    // 7). If a plugin moves between these, this changes with the decision
    // that moves it.
    expect(ASSISTANT_READING.operations).toBe("per view");
    expect(ASSISTANT_READING["site-checks"]).toBe("per view");
    expect(
      Object.entries(ASSISTANT_READING)
        .filter(([, reading]) => reading === "refused")
        .map(([plugin]) => plugin)
        .sort(),
    ).toEqual(["assistant", "billing", "erpnext", "monitoring", "notifying", "payments", "pesapal"]);
  });
});

describe("strictProblems", () => {
  it.each([
    ["z.object", z.object({ a: z.string() })],
    ["z.looseObject", z.looseObject({ a: z.string() })],
    ["catchall", z.strictObject({}).catchall(z.string())],
    ["any", z.strictObject({ a: z.any() })],
    ["unknown", z.strictObject({ a: z.unknown() })],
    ["an open record", z.record(z.string(), z.unknown())],
    ["a record with string keys", z.record(z.string(), z.string())],
    ["a record keyed by a union with a string", z.record(z.union([z.literal("a"), z.string()]), z.number())],
    ["an open record inside a strict object", z.strictObject({ meta: z.record(z.string(), z.string()) })],
    ["lazy", z.lazy(() => z.string())],
    ["a transform", z.string().transform(Number)],
    ["custom", z.custom<string>(() => true)],
    ["a loose object in a union", z.union([z.string(), z.object({})])],
    ["any in a tuple", z.tuple([z.any()])],
    ["any as a tuple's rest", z.tuple([z.string()]).rest(z.any())],
    ["any under a wrapper", z.strictObject({ a: z.any().optional() })],
    ["a nested loose object", z.strictObject({ a: z.array(z.strictObject({ b: z.object({}) })) })],
  ])("refuses %s", (_name, schema) => {
    expect(strictProblems(schema)).not.toEqual([]);
  });

  it("gives the path inside the schema", () => {
    expect(strictProblems(z.strictObject({ a: z.strictObject({ b: z.any() }) }))).toEqual([
      { path: ["a", "b"], message: "ext schemas may not use any" },
    ]);
  });

  it("accepts strict data shapes", () => {
    const schema = z.strictObject({
      nested: z.strictObject({ n: z.number().int(), s: z.string().optional() }),
      list: z.array(z.strictObject({ ok: z.boolean() })).readonly(),
      pair: z.tuple([z.string(), z.number().nullable()]),
      either: z.discriminatedUnion("t", [z.strictObject({ t: z.literal("a") }), z.strictObject({ t: z.literal("b") })]),
      byKind: z.record(z.enum(["x", "y"]), z.number()),
      byLiteral: z.record(z.literal("only"), z.string()),
      byLiterals: z.record(z.union([z.literal("a"), z.literal("b")]), z.boolean()),
      level: z.enum(["low", "high"]).default("low"),
      nothing: z.null(),
    });
    expect(strictProblems(schema)).toEqual([]);
  });
});

describe("extKeyPaths", () => {
  it("names every property at any depth, dotted, sorted and once", () => {
    const schema = z.strictObject({
      b: z.strictObject({ y: z.number(), x: z.string().nullable() }).optional(),
      a: z.array(z.strictObject({ item: z.boolean() })).readonly(),
      pair: z.tuple([z.strictObject({ first: z.string() }), z.number()]),
      either: z.union([z.strictObject({ t: z.literal("a"), only: z.string() }), z.strictObject({ t: z.literal("b") })]),
      byKind: z.record(z.enum(["k1", "k2"]), z.strictObject({ n: z.number() })),
      byLiteral: z.record(z.union([z.literal("one"), z.literal("two")]), z.string()),
      level: z.enum(["low", "high"]).default("low"),
    });
    expect(extKeyPaths(schema)).toEqual([
      "a", "a.item",
      "b", "b.x", "b.y",
      "byKind", "byKind.k1", "byKind.k1.n", "byKind.k2", "byKind.k2.n",
      "byLiteral", "byLiteral.one", "byLiteral.two",
      "either", "either.only", "either.t",
      "level",
      "pair", "pair.first",
    ]);
  });

  it("gives a schema used twice its paths at each place", () => {
    const range = z.strictObject({ start: z.string() });
    expect(extKeyPaths(z.strictObject({ cuts: z.array(range), dark: z.array(range) }))).toEqual(["cuts", "cuts.start", "dark", "dark.start"]);
  });

  it("ends a walk through a schema that holds itself", () => {
    const node = z.strictObject({
      name: z.string(),
      get next() {
        return node.optional();
      },
    });
    expect(extKeyPaths(node)).toEqual(["name", "next"]);
  });
});

describe("withholdMode", () => {
  const schema = z.discriminatedUnion("t", [
    z.strictObject({ t: z.literal("a"), notice: z.string().nullable(), hint: z.string().optional(), both: z.string().nullable(), list: z.array(z.strictObject({ note: z.string().nullable() })) }),
    z.strictObject({ t: z.literal("b"), notice: z.string().nullable().readonly(), hint: z.string().nullable().optional(), both: z.string().optional() }),
  ]);

  it.each([
    ["nullable in every option", "notice", "null"],
    ["optional in every option", "hint", "omit"],
    ["nullable in one option and optional in the other", "both", null],
    ["required", "t", null],
    ["inside an array's items", "list.note", "null"],
    ["not in the schema", "address", null],
  ] as const)("answers for a path %s", (_name, path, mode) => {
    expect(withholdMode(schema, path)).toBe(mode);
  });
});

describe("contributionSchema", () => {
  it("accepts every Contribution the contract types allow", () => {
    expectTypeOf<Contribution>().toExtend<z.input<typeof contributionSchema>>();
  });
});
