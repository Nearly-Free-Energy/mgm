/**
 * The OpenAPI document of the described API (../openapi.ts), against the
 * registry it is generated from and the committed docs/api/openapi.json:
 * - the committed file is what the runtime root's surface snapshot
 *   generates, byte for byte, so a change to an action, a host schema, a
 *   host route's entry or an error code fails here until the file is
 *   written again with `npm run api:openapi` (which runs this file with
 *   MGM_WRITE_OPENAPI=1, writing the file before it compares);
 * - the document lists every registered action once, under its route, as
 *   the action catalog describes it, and every host route file under
 *   src/app/api/gui with the methods it exports;
 * - its references resolve, its path parameters match its paths, and the
 *   gate's codes it names on an action route agree with UNGATED_WRITES;
 * - every write it describes names middleware's cross_site_request at 403,
 *   as middleware answers it on every write route not in
 *   OWN_PAGES_EXEMPT_WRITES, and no read names it;
 * - generating it is deterministic, whatever order the registry holds
 *   things in.
 * The self-tests feed the generator actions the registry does not hold yet:
 * several on one route, one that runs while its plugin is off, an
 * unreleased route and a plugin's own kind of record.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { GUI_CONTRACT, type Json } from "@/lib/gui/contract";
import type { ActionDef } from "@/lib/gui/surface";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { UNGATED_WRITES, apiRouteFiles, exemptionKey, handlerSources } from "@/lib/runtime/__tests__/route-rules";
import { CROSS_SITE_REFUSAL, OWN_PAGES_EXEMPT_WRITES } from "@/lib/security/cross-site";
import { describeAction } from "../catalog";
import { HOST_CODES, PREPARE_AGAIN, listedCodes } from "../error-codes";
import {
  EMPTY_BODY_ROUTES,
  HOST_ROUTES,
  HOST_SCHEMAS,
  openApiDocument,
  renderOpenApi,
  type DescribedSurface,
  type OpenApiDocument,
} from "../openapi";
import type { RegisteredAction } from "../surface-registry";

const REPO = path.resolve(__dirname, "../../../../../..");
const DOCUMENT = "docs/api/openapi.json";
const WRITE = process.env.MGM_WRITE_OPENAPI === "1";

type Obj = Record<string, Json>;
type Operation = Obj & { responses: Record<string, Obj>; "x-mgm-actions"?: Obj[]; parameters?: Obj[] };

const operations = (doc: OpenApiDocument) =>
  Object.entries(doc.paths as Record<string, Record<string, Operation>>).flatMap(([p, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path: p, method, op })),
  );
const codesOf = (op: Operation) => Object.values(op.responses).flatMap((r) => (r["x-mgm-codes"] as string[] | undefined) ?? []);

/** The JSON Pointer of the first place `a` and `b` differ, or null when they are equal. */
function firstDifference(a: unknown, b: unknown, at = ""): string | null {
  if (a === b) return null;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return at || "/";
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) {
    const found = firstDifference((a as Obj)[key], (b as Obj)[key], `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    if (found) return found;
  }
  return Object.keys(a).join() === Object.keys(b).join() ? null : `${at || "/"} (key order)`;
}

/** Every `$ref` in `doc` that does not resolve, and every keyword an inline schema of an OpenAPI document should not carry. */
function referenceProblems(doc: Json): string[] {
  const problems: string[] = [];
  const resolve = (ref: string): boolean => {
    let node: Json | undefined = doc;
    for (const raw of ref.slice(2).split("/")) {
      const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
      if (node === null || typeof node !== "object" || Array.isArray(node) || !Object.hasOwn(node, key)) return false;
      node = node[key];
    }
    return true;
  };
  const walk = (node: Json, at: string) => {
    if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${at}/${i}`));
    if (node === null || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      // Extensions carry data as the catalog serves it, not schemas of the document.
      if (key.startsWith("x-")) continue;
      if (key === "$ref" && (typeof child !== "string" || !child.startsWith("#/") || !resolve(child))) problems.push(`${at}: ${String(child)}`);
      if (key === "$defs" || key === "$id" || key === "$schema") problems.push(`${at}/${key}`);
      walk(child, `${at}/${key}`);
    }
  };
  walk(doc, "");
  return problems;
}

describe("the OpenAPI document", () => {
  let surface: DescribedSurface;
  let doc: OpenApiDocument;
  let rendered: string;
  beforeAll(async () => {
    surface = (await getMgmRuntime()).mgmSurface.snapshot();
    doc = openApiDocument(surface);
    rendered = renderOpenApi(doc);
  });
  afterAll(() => resetMgmRuntimeForTests());

  it(`is the committed ${DOCUMENT}`, () => {
    const file = path.join(REPO, DOCUMENT);
    if (WRITE) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, rendered);
    }
    expect(existsSync(file), `${DOCUMENT} is missing: run npm run api:openapi`).toBe(true);
    const committed = readFileSync(file, "utf8");
    if (committed !== rendered) {
      const at = firstDifference(JSON.parse(committed), doc) ?? "its formatting";
      expect.fail(`${DOCUMENT} is not what the registry generates (first difference: ${at}). Run npm run api:openapi and commit it.`);
    }
  });

  it("is the same whatever order the registry holds actions and views in", () => {
    const reversed = { actions: new Map([...surface.actions].reverse()), views: [...surface.views].reverse() };
    expect(renderOpenApi(openApiDocument(reversed))).toBe(rendered);
  });

  it("lists every registered action once, under its route, as the catalog describes it", () => {
    const listed = operations(doc).flatMap(({ path: p, method, op }) => (op["x-mgm-actions"] ?? []).map((action) => ({ p, method, action })));
    expect(listed.map((l) => l.action.id).sort()).toEqual([...surface.actions.keys()].sort());
    for (const { p, method, action } of listed) {
      const registered = surface.actions.get(action.id as ActionDef["id"])!;
      expect(action).toEqual(JSON.parse(JSON.stringify(describeAction(registered))));
      expect(p).toBe(registered.def.path.replace(/\[([^\]]+)\]/g, "{$1}"));
      expect(method).toBe(registered.def.method.toLowerCase());
    }
  });

  it("describes every host route file under src/app/api/gui with the methods it exports", () => {
    const handler = /export\s+(?:async\s+function|function|const)\s+(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g;
    const files = apiRouteFiles(path.join(REPO, "src/app/api/gui")).flatMap(({ route, text }) =>
      [...text.matchAll(handler)].map(([, method]) => `${method} ${route}`),
    );
    expect(HOST_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(files.sort());
    const hostPaths = operations(doc).filter(({ path: p }) => p.startsWith("/api/gui/"));
    expect(hostPaths.map(({ path: p, method }) => `${method.toUpperCase()} ${p}`).sort()).toEqual(files.sort());
  });

  it("has references that resolve, schemas with no $defs, and path parameters that match its paths", () => {
    expect(referenceProblems(doc)).toEqual([]);
    for (const { path: p, method, op } of operations(doc)) {
      const named = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const params = (op.parameters ?? []).filter((x) => x.in === "path").map((x) => x.name);
      expect(params, `${method} ${p}`).toEqual(named);
    }
    const ids = operations(doc).map(({ op }) => op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lets a request carry no body exactly where the route's handler reads an empty one as {}", () => {
    // The ways a route reads an empty body today: inline, as the billing
    // period delete does ((await request.clone().text()).trim() === "", or
    // !== "" around the parse), or through parseJsonBody's whenEmpty option
    // (src/lib/validation/parse-body.ts). If a route comes to read one another
    // way, add it here, or this test stops seeing that route.
    const readsEmpty = /\.text\(\)\)\.trim\(\)\s*[!=]==\s*(?:""|'')|\bwhenEmpty\s*:/;
    const routes = new Map([...surface.actions.values()].map(({ def }) => [`${def.method} ${def.path}`, def] as const));
    const reading = [...routes].flatMap(([key, def]) => {
      const text = readFileSync(path.join(REPO, "src/app", def.path, "route.ts"), "utf8");
      return readsEmpty.test(handlerSources(text).get(def.method) ?? "") ? [key] : [];
    });
    expect([...EMPTY_BODY_ROUTES].sort(), "EMPTY_BODY_ROUTES (openapi.ts) names the action routes that read an empty body as {}").toEqual(reading.sort());
    for (const { method, op } of operations(doc)) {
      const actions = op["x-mgm-actions"];
      if (!actions) continue;
      const key = `${method.toUpperCase()} ${actions[0].path as string}`;
      expect((op.requestBody as Obj).required, key).toBe(!EMPTY_BODY_ROUTES.has(key));
    }
  });

  it("names the gate's codes on exactly the action routes UNGATED_WRITES does not exempt", () => {
    for (const { method, op } of operations(doc)) {
      const actions = op["x-mgm-actions"];
      if (!actions) continue;
      const key = exemptionKey(method.toUpperCase(), actions[0].path as string);
      const gateCodes = codesOf(op).filter((c) => /_(disabled|gate_unavailable)$/.test(c));
      const plugin = actions[0].plugin as string;
      const core = MGM_BUNDLED_PLUGINS.find((p) => p.name === plugin)?.core ?? false;
      expect(gateCodes.length > 0, key).toBe(!core && !Object.hasOwn(UNGATED_WRITES, key));
    }
  });

  it("says on every action route's refusal that its codes are partial, and on no host route's", () => {
    for (const { path: p, method, op } of operations(doc)) {
      const action = op["x-mgm-actions"] !== undefined;
      for (const [status, response] of Object.entries(op.responses)) {
        if (status.startsWith("2") || status === "default" || "$ref" in response) continue;
        const json = (response.content as Obj | undefined)?.["application/json"];
        if (!json) continue;
        expect(response["x-mgm-codes-complete"], `${method} ${p} ${status}`).toBe(action ? false : undefined);
        const schema = JSON.stringify((json as Obj).schema);
        expect(schema.includes(action ? "ActionRefusal" : "HostFailureBody"), `${method} ${p} ${status}`).toBe(true);
      }
      if (action) expect(op.responses["401"]["x-mgm-codes-complete"], `${method} ${p}`).toBe(false);
    }
  });

  it("names middleware's cross_site_request at 403 on every write it describes, none of them exempt, and on no read", () => {
    let writes = 0;
    for (const { path: p, method, op } of operations(doc)) {
      const at = `${method.toUpperCase()} ${p}`;
      const named = ((op.responses["403"]?.["x-mgm-codes"] as string[] | undefined) ?? []).includes(CROSS_SITE_REFUSAL.code);
      expect(named, at).toBe(method !== "get");
      if (method === "get") continue;
      writes += 1;
      const route = (op["x-mgm-actions"]?.[0]?.path as string | undefined) ?? p;
      expect(Object.hasOwn(OWN_PAGES_EXEMPT_WRITES, exemptionKey(method.toUpperCase(), route)), at).toBe(false);
      expect(JSON.stringify(op.responses["403"].content), at).toContain("CrossSiteRefusal");
    }
    expect(writes).toBeGreaterThan(1);
  });

  it("names only listed codes on the host's routes, and every host code a route answers", () => {
    const plugins = MGM_BUNDLED_PLUGINS.filter((p) => !p.core).map((p) => p.name);
    const listed = new Set(listedCodes(plugins.flatMap((p) => [[p, "disabled"] as const, [p, "unavailable"] as const]), []).map((c) => c.code));
    const named = new Set(operations(doc).filter(({ path: p }) => p.startsWith("/api/gui/")).flatMap(({ op }) => codesOf(op)));
    for (const code of named) expect(listed.has(code), code).toBe(true);
    for (const [code, entry] of Object.entries(HOST_CODES)) if (entry.status.length > 0) expect(named.has(code), code).toBe(true);
    const published = (doc["x-mgm-error-codes"] as Obj[]).map((c) => c.code as string);
    for (const code of named) expect(published, code).toContain(code);
  });

  it("lists every code any operation names, once, at each status it is named at", () => {
    const list = doc["x-mgm-error-codes"] as Obj[];
    const published = new Map(list.map((c) => [c.code as string, c]));
    expect(published.size).toBe(list.length);
    for (const { path: p, method, op } of operations(doc)) {
      for (const [status, response] of Object.entries(op.responses)) {
        for (const code of (response["x-mgm-codes"] as string[] | undefined) ?? []) {
          const at = `${method} ${p} ${status}: ${code}`;
          expect(published.has(code), at).toBe(true);
          expect(published.get(code)?.status, at).toContain(Number(status));
        }
      }
    }
  });

  it("lists each action's prepareAgainOn codes at 409, with what they mean", () => {
    const again = [...surface.actions.values()].flatMap(({ def }) => def.prepareAgainOn ?? []);
    expect(again.length).toBeGreaterThan(0);
    const published = new Map((doc["x-mgm-error-codes"] as Obj[]).map((c) => [c.code as string, c]));
    for (const code of again) expect(published.get(code), code).toEqual({ code, status: [409], meaning: PREPARE_AGAIN.meaning });
  });

  it("describes each host shape the same as a request or an answer, so one schema serves both", () => {
    for (const [name, schema] of Object.entries(HOST_SCHEMAS)) {
      expect(z.toJSONSchema(schema, { io: "input" }), name).toEqual(z.toJSONSchema(schema, { io: "output" }));
    }
  });

  it("says the API is experimental while GUI_CONTRACT is 0.x, and is versioned by it", () => {
    const info = doc.info as Obj;
    expect(info.version).toBe(GUI_CONTRACT);
    expect(GUI_CONTRACT.startsWith("0.")).toBe(true);
    expect(info["x-mgm-stability"]).toBe("experimental");
    expect(info.description).toContain("Experimental while GUI_CONTRACT is 0.x");
    // GUI_CONTRACT does not version the actions listed, nor an action's body.
    expect(info.description).toContain("It does not version what the document lists");
    expect(info.description).toContain("`inputVersion`");
  });
});

describe("openApiDocument, on actions the registry does not hold yet", () => {
  const Body = z.strictObject({ note: z.string().max(10), confirmation: z.strictObject({ typed: z.string() }).optional() });
  const action = (id: string, over: Record<string, unknown> = {}, plugin = "billing"): RegisteredAction =>
    ({
      plugin,
      def: {
        id,
        title: `Title of ${id}`,
        target: "lineItem",
        input: Body,
        inputVersion: 1,
        repeat: "safe",
        method: "POST",
        path: "/api/billing-line-items/[lineItemId]/usage",
        bind: { path: { lineItemId: "lineItem" } },
        risk: "money",
        confirm: "confirm",
        humanOnly: true,
        ...over,
      },
    }) as unknown as RegisteredAction;
  const generate = (...actions: RegisteredAction[]) =>
    openApiDocument({ actions: new Map(actions.map((a) => [a.def.id, a])), views: [] });
  const operationOf = (doc: OpenApiDocument, p: string, method = "post") =>
    (doc.paths as Record<string, Record<string, Operation>>)[p][method];

  it("describes the actions sent to one route as one operation, each listed as the catalog lists it", () => {
    const doc = generate(action("billing.zz-b"), action("billing.zz-a", { prepareAgainOn: ["zz_changed"] }));
    const op = operationOf(doc, "/api/billing-line-items/{lineItemId}/usage");
    expect(op["x-mgm-actions"]!.map((a) => a.id)).toEqual(["billing.zz-a", "billing.zz-b"]);
    expect(op.summary).toBe("Title of billing.zz-a; Title of billing.zz-b");
    expect(op.operationId).toBe("postBillingLineItemsLineItemIdUsage");
    expect(op["x-mgm-released"]).toBe(true);
    expect(op.parameters).toEqual([
      expect.objectContaining({ name: "lineItemId", in: "path", required: true, schema: { type: "string", format: "uuid" }, "x-mgm-entity-kind": "lineItem" }),
    ]);
    // The route's whole body, `confirmation` included, which the catalog's input leaves out.
    const body = (op.requestBody as Obj).content as Record<string, Obj>;
    expect(Object.keys((body["application/json"].schema as Obj).properties as Obj)).toEqual(["note", "confirmation"]);
    expect(op.responses["400"]["x-mgm-codes"]).toEqual(["invalid_body"]);
    expect(op.responses["409"]["x-mgm-codes"]).toEqual(["billing_disabled", "zz_changed"]);
    expect((doc["x-mgm-error-codes"] as Obj[]).find((c) => c.code === "zz_changed")).toEqual({
      code: "zz_changed",
      status: [409],
      meaning: PREPARE_AGAIN.meaning,
    });
    expect(op.responses["503"]["x-mgm-codes"]).toEqual(["billing_gate_unavailable"]);
    // The route answers 401 too, when Supabase Auth refuses a session middleware let through.
    expect(op.responses["401"]).toMatchObject({
      content: { "application/json": { schema: { anyOf: [{ $ref: "#/components/schemas/ActionRefusal" }, { $ref: "#/components/schemas/SessionRequired" }] } } },
      "x-mgm-codes": [],
      "x-mgm-codes-complete": false,
    });
    // Middleware's 403 for a write, beside any 403 of the route's own.
    expect(op.responses["403"]).toMatchObject({
      content: { "application/json": { schema: { anyOf: [{ $ref: "#/components/schemas/ActionRefusal" }, { $ref: "#/components/schemas/CrossSiteRefusal" }] } } },
      "x-mgm-codes": ["cross_site_request"],
      "x-mgm-codes-complete": false,
    });
    // A JSON object lists integer-like keys first, whatever the order they were added in.
    expect(Object.keys(op.responses)).toEqual(["400", "401", "403", "409", "503", "2XX", "default"]);
  });

  it("names no gate code on a route its actions are sent to while their plugin is off", () => {
    const doc = generate(action("payments.zz", { whilePluginOff: "enabled" }, "payments"));
    const op = operationOf(doc, "/api/billing-line-items/{lineItemId}/usage");
    expect(codesOf(op)).toEqual(["invalid_body", "cross_site_request"]);
    expect((doc["x-mgm-error-codes"] as Obj[]).map((c) => c.code)).not.toContain("payments_disabled");
    expect(op.tags).toEqual(["payments"]);
  });

  it("describes the multipart body of a route whose actions take a file, and its invalid_body", () => {
    const file = { field: "file", label: "Logo image", accept: ["image/png", "image/jpeg"], maxBytes: 2048 };
    const doc = generate(action("billing.zz", { input: z.strictObject({}), confirm: "none", file }));
    const op = operationOf(doc, "/api/billing-line-items/{lineItemId}/usage");
    expect(op.requestBody).toEqual({
      required: true,
      description: "The route takes multipart/form-data, not JSON: the file in `file` and nothing else.",
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            properties: {
              file: {
                type: "string",
                contentMediaType: "application/octet-stream",
                description: "Logo image: image/png, image/jpeg, at most 2048 bytes.",
                "x-mgm-max-bytes": 2048,
              },
            },
            required: ["file"],
            additionalProperties: false,
          },
          encoding: { file: { contentType: "image/png, image/jpeg" } },
        },
      },
    });
    // The route reads its form data, not parseJsonBody, and refuses the file
    // with invalid_body at its field (gui-surface.test.ts, check 2).
    expect(codesOf(op)).toContain("invalid_body");
    expect(op["x-mgm-actions"]![0].file).toEqual(file);
  });

  it("refuses actions that share a route but not one file", () => {
    const file = { field: "file", label: "Logo image", accept: ["image/png"], maxBytes: 2048 };
    expect(() => generate(action("billing.zz-a", { file }), action("billing.zz-b"))).toThrow(/do not all take the same file/);
  });

  it("marks a route this release does not serve, with middleware's plain-text 404", () => {
    const doc = generate(action("billing.zz", { path: "/api/zz-unreleased/[lineItemId]" }));
    const op = operationOf(doc, "/api/zz-unreleased/{lineItemId}");
    expect(op["x-mgm-released"]).toBe(false);
    expect(Object.keys(op.responses["404"].content as Obj)).toEqual(["text/plain"]);
    // The host's catalog is released with the CLI (#300).
    expect(operationOf(doc, "/api/gui/catalog", "get")["x-mgm-released"]).toBe(true);
  });

  it("describes a segment of a plugin's own kind with the id it takes", () => {
    const doc = generate(action("billing.zz", { bind: { path: { lineItemId: "billing.zz-kind" } } }));
    const [param] = operationOf(doc, "/api/billing-line-items/{lineItemId}/usage").parameters!;
    expect(param.schema).toEqual({ type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" });
  });

  it("describes the body of actions that share a route with different inputs as anyOf those inputs, each once", () => {
    const other = z.strictObject({ other: z.number() });
    const doc = generate(action("billing.zz-a"), action("billing.zz-b", { input: other }), action("billing.zz-c", { input: other }));
    const body = (operationOf(doc, "/api/billing-line-items/{lineItemId}/usage").requestBody as Obj).content as Obj;
    const schema = (body["application/json"] as Obj).schema as Obj;
    expect((schema.anyOf as Obj[]).map((s) => Object.keys(s.properties as Obj))).toHaveLength(2);
    expect(JSON.stringify(schema.anyOf)).toContain('"other"');
  });

  it("refuses actions that share a route but bind one segment to two kinds", () => {
    expect(() => generate(action("billing.zz-a"), action("billing.zz-b", { bind: { path: { lineItemId: "tenant" } } }))).toThrow(
      "do not all bind [lineItemId] to one kind",
    );
  });

  it("refuses an input it cannot describe inline", () => {
    type Node = { next?: Node };
    const node: z.ZodType<Node> = z.lazy(() => z.strictObject({ next: node.optional() }));
    expect(() => generate(action("billing.zz", { input: z.strictObject({ node }) }))).toThrow("refers to a part of itself");
  });

  it("finds the first difference between two documents", () => {
    expect(firstDifference({ a: { b: [1, 2] } }, { a: { b: [1, 3] } })).toBe("/a/b/1");
    expect(firstDifference({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe("/ (key order)");
    expect(firstDifference({ a: 1 }, { a: 1 })).toBeNull();
  });
});
