/**
 * The investigation view's entry on the assistant read list
 * (src/lib/gui/assistant-reads.ts; #133 A3-5, ADR-007 decision 8) against the
 * view it pins. The entry's values are written out there, not imported, so
 * these tests are what compares them with the view: its declared keys, its
 * ext's schema id and key paths, and the link ids its model emits. The
 * contribution check (host/server/contribution-schema.ts) refuses the mark
 * the moment the keys, the schema id or the ext paths differ, which the first
 * block shows from the real contribution; the second block is what the check
 * cannot see: the links a model carries at run time, and what no path may be
 * named for.
 *
 * Pure: no database, no clock beyond the examples' fixed one.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ASSISTANT_READS, type AssistantRead } from "@/lib/gui/assistant-reads";
import {
  SurfaceContributionError,
  extKeyPaths,
  parseContribution,
  type SurfaceCatalog,
} from "@/lib/gui/host/server/contribution-schema";
import { createFmt } from "@/lib/gui/fmt";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { OPERATIONS_SURFACE } from "../../surface";
import { ANSWERED_RESULT, ESCALATION_RESULT, QUIET_RESULT, REFUSED_RESULT, investigation, record } from "../examples";
import { InvestigationExt, INVESTIGATION_EXT_SCHEMA } from "../investigation-ext";
import { buildInvestigationModel, INVESTIGATION_KEYS } from "../investigation-model";
import { INVESTIGATIONS_LINK } from "../names";

const CATALOG: SurfaceCatalog = { plugins: MGM_BUNDLED_PLUGINS };
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigation")!;
type ViewEntry = Extract<AssistantRead, { kind: "view" }>;
const ENTRY = ASSISTANT_READS.find((r): r is ViewEntry => r.kind === "view" && r.id === "operations.investigation")!;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Draft = Record<string, any>;

/** Copies plain objects and arrays; functions and zod schemas stay shared. */
function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T;
  return v;
}

/** The messages the host refuses the operations contribution with after `change`, against `reads`. */
function refused(change: (c: Draft) => void, reads: readonly AssistantRead[] = ASSISTANT_READS): string[] {
  const c = copy(OPERATIONS_SURFACE) as Draft;
  change(c);
  try {
    parseContribution(c, CATALOG, reads);
  } catch (error) {
    if (error instanceof SurfaceContributionError) return error.issues.map((i) => i.message);
    throw error;
  }
  return [];
}
const differs = (what: string) =>
  expect.stringContaining(`"operations.investigation"'s declaration differs from its entry in src/lib/gui/assistant-reads.ts: ${what}`);

describe("operations.investigation's entry pins the view", () => {
  it("is on the list, once, as a view, and the view carries the mark", () => {
    expect(ASSISTANT_READS.filter((r) => r.id === "operations.investigation")).toHaveLength(1);
    expect(ENTRY).toBeDefined();
    expect(VIEW.agent).toBe("read");
  });

  it("names the 31 declared keys, each once, and they are the keys the model builds from", () => {
    expect(ENTRY.declares.keys).toHaveLength(31);
    expect(new Set(ENTRY.declares.keys).size).toBe(31);
    expect([...ENTRY.declares.keys].sort()).toEqual([...INVESTIGATION_KEYS].sort());
    expect([...ENTRY.declares.keys].sort()).toEqual([...VIEW.declares.keys].sort());
    // Written out: no prefix stands in for a key.
    expect(VIEW.declares.prefixes ?? []).toEqual([]);
  });

  it("names the ext's schema id and every key path of its schema, each once", () => {
    expect(VIEW.ext?.schema).toBe(INVESTIGATION_EXT_SCHEMA);
    expect(ENTRY.declares.ext?.schema).toBe("operations.investigation@1");
    expect(new Set(ENTRY.declares.ext!.paths).size).toBe(ENTRY.declares.ext!.paths.length);
    expect([...ENTRY.declares.ext!.paths].sort()).toEqual(extKeyPaths(InvestigationExt));
  });

  it("is accepted with the real list, and refused when the view gains or loses a key", () => {
    expect(refused(() => {})).toEqual([]);
    expect(refused((c) => c.views[1].declares.keys.push("capturer"))).toEqual([differs("keys (not in the entry: capturer)")]);
    // The examples then name a key the view no longer declares, so those are refused too; the pin's own refusal is among them.
    expect(refused((c) => c.views[1].declares.keys.pop())).toContainEqual(differs("keys (not in the view: unavailable)"));
  });

  it("is refused when the ext gains a field at any depth, or changes its schema id", () => {
    const widened = (shape: z.ZodType) => (c: Draft) => {
      c.views[1].ext.zod = shape;
    };
    // A field next to `records`, and one inside every record.
    expect(refused(widened(InvestigationExt.extend({ captured_by: z.guid().optional() })))).toEqual([differs("ext paths (not in the entry: captured_by)")]);
    const stored = InvestigationExt.shape.records.element.options[0].extend({ capturer: z.guid().optional() });
    const records = z.array(z.discriminatedUnion("state", [stored, InvestigationExt.shape.records.element.options[1]])).max(3);
    expect(refused(widened(InvestigationExt.extend({ records })))).toEqual([differs("ext paths (not in the entry: records.capturer)")]);
    // The view's examples name the schema too, so they are refused as well; the pin's own refusal is among them.
    expect(refused((c) => (c.views[1].ext.schema = "operations.investigation@2"))).toContainEqual(
      differs("ext schema (the view's is operations.investigation@2, the entry's operations.investigation@1)"),
    );
  });

  it("is refused when the entry is not for a view, or has lost a key or a path", () => {
    const without = (edit: (e: ViewEntry) => ViewEntry): AssistantRead[] =>
      ASSISTANT_READS.map((r) => (r === ENTRY ? edit({ ...ENTRY, declares: { keys: [...ENTRY.declares.keys], ext: { schema: ENTRY.declares.ext!.schema, paths: [...ENTRY.declares.ext!.paths] } } }) : r));
    expect(refused(() => {}, without((e) => ({ ...e, declares: { ...e.declares, keys: e.declares.keys.slice(1) } })))).toEqual([
      differs("keys (not in the entry: status)"),
    ]);
    expect(
      refused(() => {}, without((e) => ({ ...e, declares: { ...e.declares, ext: { ...e.declares.ext!, paths: e.declares.ext!.paths.filter((p) => p !== "records.rows.device") } } }))),
    ).toEqual([differs("ext paths (not in the entry: records.rows.device)")]);
  });

  it("does not serve an agent client: it sets no agentClient, so the read interface refuses it as not found", () => {
    // The loader reads the operations tables under mgm_agent, which is granted none (agent_role.test.ts).
    expect(ENTRY.agentClient).toBeUndefined();
  });
});

describe("what the pin cannot see", () => {
  // Every shape the view builds: running with nothing, a read with each result, a refused read, an unreadable record and
  // result, a failure, and the others' endings.
  const fmt = createFmt({ locale: "en-GB" });
  const evidenceId = record(1).id;
  const models = [
    buildInvestigationModel({ investigation: investigation(1), evidence: [], fmt }),
    buildInvestigationModel({ investigation: investigation(2), evidence: [record(1)], fmt }),
    buildInvestigationModel({ investigation: investigation(3, { status: "completed", result: ESCALATION_RESULT(evidenceId) }), evidence: [record(1)], fmt }),
    buildInvestigationModel({ investigation: investigation(4, { status: "completed", result: ANSWERED_RESULT(evidenceId) }), evidence: [record(1)], fmt }),
    buildInvestigationModel({ investigation: investigation(5, { status: "completed", result: QUIET_RESULT }), evidence: [record(1)], fmt }),
    buildInvestigationModel({
      investigation: investigation(6, { status: "completed", result: REFUSED_RESULT(evidenceId) }),
      evidence: [record(1, { outcome: "refused", refusal: "provider_unavailable" })],
      fmt,
    }),
    buildInvestigationModel({ investigation: investigation(7, { status: "completed", result: { nonsense: true } }), evidence: [record(1, { readable: false })], fmt }),
    buildInvestigationModel({ investigation: investigation(8, { status: "failed", failureCode: "access_refused", endedAt: "2026-11-21T08:31:00Z" }), evidence: [], fmt }),
    buildInvestigationModel({ investigation: investigation(9, { status: "cancelled", endedAt: "2026-11-21T08:31:00Z" }), evidence: [record(1)], fmt }),
  ];

  const linkIds = (model: unknown): string[] => {
    const out: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== "object") return;
      for (const [key, child] of Object.entries(node)) {
        if (key === "links" && Array.isArray(child)) for (const l of child) out.push((l as { id: string }).id);
        else walk(child);
      }
    };
    walk(model);
    return out;
  };

  it("emits only the one link the entry allows, in every state", () => {
    expect(ENTRY.links).toEqual([INVESTIGATIONS_LINK]);
    for (const model of models) expect(new Set(linkIds(model))).toEqual(new Set([INVESTIGATIONS_LINK]));
  });

  it("declares every field key the model builds, so no key is outside the pinned 31", () => {
    const keys = new Set(ENTRY.declares.keys);
    for (const model of models)
      for (const section of model.body.sections) for (const field of section.fields) expect(keys.has(field.key), field.key).toBe(true);
  });

  it("holds no path or key named for a person, a name, an address, a tenant or contact detail", () => {
    // ADR-007 decision 6: staff user ids, tenant ids and names, device names, addresses and contact detail stay out of a model.
    // A word of this kind in a name would be a review failure; `by` alone is the calculation's version and provider, and
    // `evidence_captured` is the capture time, not who captured. `tenantMetersEveningKwh` is the sum of the evening's
    // meters, a reading, not a tenant.
    const words = new Set([
      "capturer", "creator", "actor", "user", "email", "phone", "contact", "tenant", "name", "address", "country",
      "lat", "lng", "credential", "password", "secret", "token", "owner", "person", "staff",
    ]);
    const tokens = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[._]/);
    const named = (name: string) => tokens(name).some((t) => words.has(t)) || /(^|[._])(captured|created|ended|updated)_?by$/i.test(name) || /(captured|created|ended|updated)By$/.test(name);
    for (const path of ENTRY.declares.ext!.paths) {
      const leaf = path.split(".").at(-1)!;
      if (leaf === "tenantMetersEveningKwh") continue;
      expect(named(leaf), path).toBe(false);
    }
    for (const key of ENTRY.declares.keys) expect(named(key), key).toBe(false);
    // The check bites: the names it exists for are caught.
    for (const bad of ["capturer", "captured_by", "createdBy", "ended_by", "tenant_name", "userId", "email", "device_name"])
      expect(named(bad), bad).toBe(true);
  });

  it("withholds no ext path, because no path holds anything decision 6 keeps out, and says so", () => {
    expect(ENTRY.withhold).toBeUndefined();
  });

  it("holds no staff user id in any model it builds, whatever the stored row held", () => {
    // The capability copies named columns only (toInvestigation, toEvidence), so a row's staff user ids never reach the
    // builders; this shows the builders emit no uuid but the ones the entry allows: the operation's, an evidence id or a device id.
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
    const staff = "00000000-0000-4000-8000-00000000f0f0";
    const withStaff = investigation(10, { status: "completed", result: ANSWERED_RESULT(evidenceId), ...({ createdBy: staff, endedBy: staff } as object) });
    const model = buildInvestigationModel({ investigation: withStaff, evidence: [{ ...record(1), ...({ capturedBy: staff } as object) }], fmt });
    expect(JSON.stringify(model)).not.toContain(staff);
    expect((JSON.stringify(model).match(uuid) ?? []).length).toBeGreaterThan(0);
  });
});
