/**
 * The operations plugin's GUI contribution (#133 A2-13; ADR-007 decision 9):
 * it passes the host's registration rules as the catalog stands, its two
 * views are not marked for an assistant (A3 lists the investigation view
 * later), its kind is its own, and no other plugin may use it.
 *
 * What the files and the compiler can check (the routes, the schemas, the
 * loaders' reads) is gui-surface.test.ts's, which boots the same contribution
 * through the runtime root.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";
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

  it("contributes the two views, the three actions and the plugin's one entity kind", () => {
    expect(OPERATIONS_SURFACE.views?.map((v) => [v.id, v.kind, v.path])).toEqual([
      ["operations.investigations", "collection", "/microgrids/[id]/investigations"],
      ["operations.investigation", "record", "/microgrids/[id]/investigations/[operationId]"],
    ]);
    expect(OPERATIONS_SURFACE.actions?.map((a) => [a.id, a.method, a.path, a.repeat, a.humanOnly, a.targeted])).toEqual([
      ["operations.start-investigation", "POST", "/api/microgrids/[id]/investigations", "unsafe", true, false],
      ["operations.continue-investigation", "POST", "/api/microgrids/[id]/investigations/[operationId]/continue", "safe", true, false],
      ["operations.cancel-investigation", "POST", "/api/microgrids/[id]/investigations/[operationId]/cancel", "safe", true, false],
    ]);
    expect(OPERATIONS_SURFACE.entities?.map((e) => e.kind)).toEqual([OPERATION_ENTITY_KIND]);
    // No action leaves its default while the plugin is off: all three are disabled then.
    expect(OPERATIONS_SURFACE.actions?.every((a) => a.whilePluginOff === undefined)).toBe(true);
    // No navigation entry: the microgrid's tab and the links between the views reach both.
    expect(OPERATIONS_SURFACE.nav).toBeUndefined();
  });

  it("marks neither view for an assistant, and the read list names none of them: A3 lists the investigation view", () => {
    for (const view of OPERATIONS_SURFACE.views ?? []) {
      expect(view.agent, view.id).toBeUndefined();
      expect(ASSISTANT_READS.some((r) => r.kind === "view" && r.id === view.id), view.id).toBe(false);
    }
    // The mark would be refused anyway, for the plugin and for the list.
    const marked = refused(OPERATIONS_SURFACE, (c) => (c.views[1].agent = "read"));
    expect(marked).toEqual([
      "a operations view cannot be read by an assistant",
      '"operations.investigation" is not on the list of views an assistant may read (src/lib/gui/assistant-reads.ts)',
    ]);
  });

  it("attaches the list to a microgrid as a tab, and the investigation to nothing", () => {
    const [list, one] = OPERATIONS_SURFACE.views!;
    expect(list.attach).toMatchObject({ to: "microgrid", hint: "tab" });
    expect(list.attach?.whilePluginOff).toBeUndefined();
    expect(one.attach).toBeUndefined();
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
    // The investigation view's segment, and the target and bound segment of the continue and cancel actions.
    expect(without.filter((m) => m === own)).toHaveLength(5);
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
  it("pins StartInvestigationBody at version 1: one calendar day, nothing else", () => {
    expect(START_INVESTIGATION_BODY_VERSION).toBe(1);
    const json = z.toJSONSchema(StartInvestigationBody, { io: "input" }) as Draft;
    expect(Object.keys(json.properties)).toEqual(["date"]);
    expect(json).toMatchObject({
      type: "object",
      required: ["date"],
      additionalProperties: false,
      properties: { date: { type: "string", format: "date", title: "Day" } },
    });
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
