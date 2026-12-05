/**
 * The operations plugin's GUI contribution (#133 A2-13; ADR-007 decision 9):
 * it passes the host's registration rules as the catalog stands, its
 * investigation view is the one view marked for an assistant (A3-5) and the
 * list's entry is pinned to it, its list view is not marked, its kind is its
 * own, and no other plugin may use it.
 *
 * What the files and the compiler can check (the routes, the schemas, the
 * loaders' reads) is gui-surface.test.ts's, which boots the same contribution
 * through the runtime root.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ASSISTANT_READS, type AssistantRead } from "@/lib/gui/assistant-reads";
import {
  SurfaceContributionError,
  parseContribution,
  type SurfaceCatalog,
} from "@/lib/gui/host/server/contribution-schema";
import { METERING_SURFACE } from "@/lib/metering/surface";
import {
  MGM_BUNDLED_PLUGINS,
  OPERATION_ENTITY_KIND,
  getRouteOwner,
  matchCatalogPage,
  type BundledPlugin,
} from "@/lib/plugins/bundled";
import { OPERATIONS_SURFACE } from "../surface";
import {
  CANCEL_INVESTIGATION_BODY_VERSION,
  CancelInvestigationBody,
  ASSIST_INVESTIGATION_BODY_VERSION,
  AssistInvestigationBody,
  CONTINUE_INVESTIGATION_BODY_VERSION,
  ContinueInvestigationBody,
  START_INVESTIGATION_BODY_VERSION,
  StartInvestigationBody,
} from "../schemas";

const CATALOG: SurfaceCatalog = { plugins: MGM_BUNDLED_PLUGINS };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = Record<string, any>;

/** Copies plain objects and arrays; functions and zod schemas stay shared. */
function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T;
  return v;
}

/** The messages the host refuses `base` with after `change`, or [] when it accepts it. */
function refused(base: object, change: (c: Draft) => void): string[] {
  const c = copy(base) as Draft;
  change(c);
  try {
    parseContribution(c, CATALOG);
  } catch (error) {
    if (error instanceof SurfaceContributionError) return error.issues.map((i) => i.message);
    throw error;
  }
  return [];
}

describe("OPERATIONS_SURFACE", () => {
  it("is accepted by the host's registration rules", () => {
    expect(parseContribution(OPERATIONS_SURFACE, CATALOG)).toMatchObject({ plugin: "operations", alias: "operations" });
  });

  it("contributes the three views, the four actions and the plugin's one entity kind", () => {
    expect(OPERATIONS_SURFACE.views?.map((v) => [v.id, v.kind, v.path])).toEqual([
      ["operations.investigations", "collection", "/microgrids/[id]/investigations"],
      ["operations.investigation", "record", "/microgrids/[id]/investigations/[operationId]"],
      ["operations.investigation-run", "record", "/microgrids/[id]/investigations/[operationId]/run"],
    ]);
    expect(OPERATIONS_SURFACE.actions?.map((a) => [a.id, a.method, a.path, a.repeat, a.humanOnly, a.targeted])).toEqual([
      ["operations.start-investigation", "POST", "/api/microgrids/[id]/investigations", "unsafe", true, false],
      ["operations.continue-investigation", "POST", "/api/microgrids/[id]/investigations/[operationId]/continue", "safe", true, false],
      ["operations.assist-investigation", "POST", "/api/microgrids/[id]/investigations/[operationId]/assist", "safe", true, false],
      ["operations.cancel-investigation", "POST", "/api/microgrids/[id]/investigations/[operationId]/cancel", "safe", true, false],
    ]);
    expect(OPERATIONS_SURFACE.entities?.map((e) => e.kind)).toEqual([OPERATION_ENTITY_KIND]);
    // Only Ask the assistant is external (it sends data to the model provider once a harness reaches
    // one) and so only it is prepared; the others write inside MGM and confirm, or not, with no step of their own.
    expect(OPERATIONS_SURFACE.actions?.map((a) => [a.id, a.risk, a.prepare !== undefined])).toEqual([
      ["operations.start-investigation", "write", false],
      ["operations.continue-investigation", "write", false],
      ["operations.assist-investigation", "external", true],
      ["operations.cancel-investigation", "write", false],
    ]);
    // No action leaves its default while the plugin is off: all four are disabled then.
    expect(OPERATIONS_SURFACE.actions?.every((a) => a.whilePluginOff === undefined)).toBe(true);
    // No navigation entry: the microgrid's tab and the links between the views reach both.
    expect(OPERATIONS_SURFACE.nav).toBeUndefined();
  });

  it("marks the investigation view for an assistant and nothing else, and the read list names exactly that view", () => {
    const [list, one, runView] = OPERATIONS_SURFACE.views!;
    expect(list.agent).toBeUndefined();
    expect(one.agent).toBe("read");
    // The assistant's run is a section the read interface withholds: it is neither marked nor listed.
    expect(runView.agent).toBeUndefined();
    expect(ASSISTANT_READS.filter((r) => r.id.startsWith("operations.")).map((r) => [r.kind, r.id])).toEqual([
      ["view", "operations.investigation"],
    ]);
    // No signals, so no watcher to mark; none of the actions is a read.
    expect(OPERATIONS_SURFACE.signals).toBeUndefined();
  });

  it("refuses the mark on the list view: the plugin is read per view, and the list view is not on the list", () => {
    const marked = refused(OPERATIONS_SURFACE, (c) => (c.views[0].agent = "read"));
    expect(marked).toEqual(['"operations.investigations" is not on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)']);
  });

  it("refuses the investigation view's mark without its entry, and while the entry is not for a view", () => {
    const noEntry = (reads: AssistantRead[]) => {
      try {
        parseContribution(OPERATIONS_SURFACE, CATALOG, reads);
      } catch (error) {
        if (error instanceof SurfaceContributionError) return error.issues.map((i) => i.message);
        throw error;
      }
      return [];
    };
    const unlisted = '"operations.investigation" is not on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)';
    expect(noEntry([])).toEqual([unlisted]);
    expect(noEntry([{ kind: "watcher", id: "operations.investigation" }])).toEqual([unlisted]);
  });

  // The plugin is read per view and the view is listed, so each of these is the
  // check that is left to refuse the mark, and each still does.
  it.each([
    ["a tenant segment", (c: Draft) => {
      c.views[1].params.id = "tenant";
    }, "a view whose path names a tenant cannot be read by an assistant"],
    ["a device segment", (c: Draft) => {
      c.views[1].params.id = "device";
    }, "a view whose path names a device cannot be read by an assistant"],
    ["a billing period segment", (c: Draft) => {
      c.views[1].params.id = "billingPeriod";
    }, "a view whose path names a billingPeriod cannot be read by an assistant"],
    ["a payment attempt segment", (c: Draft) => {
      c.views[1].params.id = "paymentAttempt";
    }, "a view whose path names a paymentAttempt cannot be read by an assistant"],
    ["a key prefix", (c: Draft) => {
      c.views[1].declares.prefixes = ["finding_"];
    }, "a view an assistant may read declares its keys by name, not by prefix"],
    ["signals", (c: Draft) => {
      c.views[1].takesSignals = true;
    }, "a view that takes signals cannot be read by an assistant"],
  ] as const)("still refuses the investigation view's mark with %s, though it is listed", (_what, change, message) => {
    const out = refused(OPERATIONS_SURFACE, change);
    expect(out).toContain(message);
    expect(out).not.toContain('"operations.investigation" is not on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)');
  });

  it("still refuses the mark from configure or system navigation", () => {
    for (const group of ["configure", "system"]) {
      const out = refused(OPERATIONS_SURFACE, (c) => {
        c.nav = [{ id: "operations.investigation-nav", title: "Investigation", icon: "devices", group, order: 1, view: "operations.investigation" }];
      });
      expect(out).toContain(`a view reached from ${group} navigation cannot be read by an assistant`);
    }
  });

  it("still refuses the mark on every view of billing, payments and Pesapal", () => {
    // The investigation view contributed by another plugin is refused by the plugin's reading, listed or not.
    for (const plugin of ["billing", "payments", "pesapal"]) {
      expect(refused(OPERATIONS_SURFACE, (c) => (c.plugin = plugin))).toContain(`a ${plugin} view cannot be read by an assistant`);
    }
  });

  it("attaches the list to a microgrid as a tab, the investigation to nothing, and the run to the investigation as a section", () => {
    const [list, one, runView] = OPERATIONS_SURFACE.views!;
    expect(list.attach).toMatchObject({ to: "microgrid", hint: "tab" });
    expect(list.attach?.whilePluginOff).toBeUndefined();
    expect(one.attach).toBeUndefined();
    // A section, so it is listed while the plugin is off and loads with the gate's notice.
    expect(runView.attach).toMatchObject({ to: { view: "operations.investigation" }, hint: "section" });
  });

  it("refuses the assistant mark on the run view, which is not on the read list", () => {
    const marked = refused(OPERATIONS_SURFACE, (c) => (c.views[2].agent = "read"));
    expect(marked).toEqual(['"operations.investigation-run" is not on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)']);
  });

  it("leaves the investigation view's declared keys as the read list pins them: the run's keys are another view's", () => {
    const [, one, runView] = OPERATIONS_SURFACE.views!;
    const pinned = ASSISTANT_READS.find((r) => r.id === "operations.investigation");
    expect(pinned && "declares" in pinned ? [...pinned.declares.keys].sort() : null).toEqual([...one.declares.keys].sort());
    for (const key of runView.declares.keys) expect(one.declares.keys, key).not.toContain(key);
  });

  it("is on the catalog's pages and routes: each view's path is a page of the plugin, each action's route is its own", () => {
    for (const view of OPERATIONS_SURFACE.views ?? []) {
      expect(getRouteOwner(view.path)?.name, view.path).toBe("operations");
    }
    for (const action of OPERATIONS_SURFACE.actions ?? []) {
      expect(getRouteOwner(action.path)?.name, action.path).toBe("operations");
    }
    const match = matchCatalogPage("/microgrids/m1/investigations/o1");
    expect(match?.plugin.name).toBe("operations");
    expect(match?.page.params).toEqual({ id: "microgrid", operationId: OPERATION_ENTITY_KIND });
    expect(match?.values).toEqual({ id: "m1", operationId: "o1" });
  });
});

describe("the operations.operation entity kind is the operations plugin's alone", () => {
  it("is refused to a view or action of the plugin that does not declare it", () => {
    const own = `"${OPERATION_ENTITY_KIND}" is neither a core entity kind nor one operations declares in entities`;
    const without = refused(OPERATIONS_SURFACE, (c) => delete c.entities);
    // The investigation view's segment, the run view's, and the target and bound segment of the continue, assist and cancel actions.
    expect(without.filter((m) => m === own)).toHaveLength(8);
  });

  it("is refused to another plugin's view, target and binding", () => {
    const borrowed = refused(METERING_SURFACE, (c) => {
      c.views[0].params.operationId = OPERATION_ENTITY_KIND;
      c.actions[0].target = OPERATION_ENTITY_KIND;
      c.actions[0].bind.path.operationId = OPERATION_ENTITY_KIND;
    });
    const message = `"${OPERATION_ENTITY_KIND}" is neither a core entity kind nor one metering declares in entities`;
    expect(borrowed.filter((m) => m === message)).toHaveLength(3);
  });

  it("cannot be declared by another plugin, whose kinds start with its own alias", () => {
    const declared = refused(METERING_SURFACE, (c) => {
      c.entities = [{ kind: OPERATION_ENTITY_KIND, organizationOf: async () => null }];
    });
    expect(declared).toContain(`"${OPERATION_ENTITY_KIND}" must start with the alias "metering."`);
  });

  it("has a page only in the operations plugin's catalog entry", () => {
    const naming = MGM_BUNDLED_PLUGINS.filter((p: BundledPlugin) =>
      p.pages.some((page) => Object.values(page.params).includes(OPERATION_ENTITY_KIND))
    );
    expect(naming.map((p) => p.name)).toEqual(["operations"]);
  });
});

describe("the action input schemas", () => {
  it("pins StartInvestigationBody at version 2: one calendar day, and the choice to ask the assistant", () => {
    // Version 2 added `assist` (#133 A3-8); version 1 was the day alone.
    expect(START_INVESTIGATION_BODY_VERSION).toBe(2);
    const json = z.toJSONSchema(StartInvestigationBody, { io: "input" }) as Draft;
    expect(Object.keys(json.properties)).toEqual(["date", "assist"]);
    expect(json).toMatchObject({
      type: "object",
      required: ["date"],
      additionalProperties: false,
      properties: { date: { type: "string", format: "date", title: "Day" }, assist: { type: "boolean", title: "Ask the assistant" } },
    });
  });

  it("takes the choice to ask the assistant as a boolean, and nothing else beside the day", () => {
    expect(StartInvestigationBody.safeParse({ date: "2026-09-04", assist: true }).success).toBe(true);
    expect(StartInvestigationBody.safeParse({ date: "2026-09-04", assist: false }).success).toBe(true);
    for (const assist of ["true", 1, null, "yes"]) {
      expect(StartInvestigationBody.safeParse({ date: "2026-09-04", assist }).success, String(assist)).toBe(false);
    }
  });

  it("pins AssistInvestigationBody at version 2: an optional confirmation with the step's digest, nothing else", () => {
    expect(ASSIST_INVESTIGATION_BODY_VERSION).toBe(2);
    // The route refuses a request with no confirmation itself (428), so the schema takes one without.
    expect(AssistInvestigationBody.safeParse({}).success).toBe(true);
    expect(AssistInvestigationBody.safeParse({ confirmation: { digest: "abc", acknowledged: [] } }).success).toBe(true);
    expect(AssistInvestigationBody.safeParse({ confirmation: { digest: "abc", acknowledged: [], typed: "x" } }).success).toBe(true);
    for (const body of [
      { assist: true },
      { confirmation: { acknowledged: [] } },
      { confirmation: { digest: "", acknowledged: [] } },
      { confirmation: { digest: "d".repeat(201), acknowledged: [] } },
      { confirmation: { digest: "abc" } },
      { confirmation: { digest: "abc", acknowledged: [], extra: 1 } },
      { confirmation: "abc" },
      null,
      [],
      "x",
    ]) {
      expect(AssistInvestigationBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("accepts a real calendar day and refuses anything else", () => {
    expect(StartInvestigationBody.safeParse({ date: "2026-09-04" }).success).toBe(true);
    expect(StartInvestigationBody.safeParse({ date: "2024-02-29" }).success).toBe(true);
    for (const body of [{}, { date: "2026-02-30" }, { date: "0042-01-01" }, { date: "04/09/2026" }, { date: 20260904 }, { date: "2026-09-04", extra: true }]) {
      expect(StartInvestigationBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("pins CancelInvestigationBody at version 1: an empty object", () => {
    expect(CANCEL_INVESTIGATION_BODY_VERSION).toBe(1);
    expect(CancelInvestigationBody.safeParse({}).success).toBe(true);
    expect(CancelInvestigationBody.safeParse({ confirmation: { acknowledged: [] } }).success).toBe(false);
    expect(CancelInvestigationBody.safeParse(null).success).toBe(false);
  });

  it("pins ContinueInvestigationBody at version 1: an empty object", () => {
    expect(CONTINUE_INVESTIGATION_BODY_VERSION).toBe(1);
    expect(ContinueInvestigationBody.safeParse({}).success).toBe(true);
    expect(ContinueInvestigationBody.safeParse({ date: "2026-09-04" }).success).toBe(false);
    expect(ContinueInvestigationBody.safeParse(null).success).toBe(false);
  });
});
