/**
 * Every refusal of community management's write routes carries a `code`
 * (#317), so a client of the described API, such as the CLI or a script, has
 * something stable to branch on beside the status and the text.
 *
 * The routes are the ones the plugin's actions describe
 * (COMMUNITY_MANAGEMENT_SURFACE), so a new action's route is held to this
 * too. Each route file is read as source: every `NextResponse.json(body, {
 * status })` and `Response.json` in it, with a status that is 400 or more or
 * is not a literal, must pass a body that is an object literal naming a
 * `code`, and a refusal is never built another way (`new NextResponse`). A
 * code written as a literal belongs to the plugin's namespace, or is one of
 * the access routes' older ones, which clients may already read and stay as
 * they are.
 *
 * Not seen here, and held elsewhere: the answers `parseJsonBody` gives from
 * the route's schema (schemas.test.ts compares each to the operation's and
 * checks its code), the composer's and the capability's (communityFailure
 * takes a code), and the plugin gate's (gate.test.ts). A refusal a route
 * returns from a function it imports, other than those, is not seen: if a
 * route comes to build one that way, read it here too.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { ActionDef } from "@/lib/gui/surface";
import { deleteFailureCode } from "../delete-codes";
import { COMMUNITY_MANAGEMENT_SURFACE } from "../surface";

const APP = path.resolve(__dirname, "../../../app");
const ACTIONS = COMMUNITY_MANAGEMENT_SURFACE.actions as ActionDef[];

/** The plugin's namespaces: its codes are `community_…`, `microgrid_…` or `tenant_…`. */
const NAMESPACE = /^(community|microgrid|tenant)_[a-z0-9_]+$/;
/**
 * The access routes' codes from before this rule, unprefixed. They are in
 * use, so they stay; a new code is in the namespace. If one of them is
 * renamed, remove it here.
 */
const LEGACY = new Set(["forbidden", "rate_limited", "already_has_access", "access_not_found"]);

/** The route files of the plugin's actions, by path, each once. */
function routeFiles(actions: readonly ActionDef[]): string[] {
  return [...new Set(actions.map((a) => path.join(APP, a.path, "route.ts")))];
}

/** What a scan found wrong in one file, as `file:line: what`. */
function problemsIn(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const where = (node: ts.Node) => `${path.relative(APP, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const problems: string[] = [];

  const property = (object: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined =>
    object.properties.find(
      (p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ts.isIdentifier(p.name) && p.name.text === name
    );

  /** A status that is 400 or more, or one we cannot read, is a refusal. */
  const refuses = (init: ts.ObjectLiteralExpression | undefined): boolean => {
    const status = init && property(init, "status");
    if (!status) return false;
    if (ts.isPropertyAssignment(status) && ts.isNumericLiteral(status.initializer)) return Number(status.initializer.text) >= 400;
    return true;
  };

  const checkLiteral = (node: ts.Expression) => {
    if (!ts.isStringLiteralLike(node)) return;
    if (!NAMESPACE.test(node.text) && !LEGACY.has(node.text)) problems.push(`${where(node)}: the code "${node.text}" is not in the plugin's namespace`);
  };

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: target, name } = node.expression;
      if (name.text === "json" && ts.isIdentifier(target) && (target.text === "NextResponse" || target.text === "Response")) {
        const [body, init] = node.arguments;
        const options = init && ts.isObjectLiteralExpression(init) ? init : undefined;
        if (init && !options) problems.push(`${where(node)}: answers with a status that is not an object literal`);
        else if (refuses(options)) {
          const code = body && ts.isObjectLiteralExpression(body) ? property(body, "code") : undefined;
          if (!code) problems.push(`${where(node)}: a refusal without a code`);
          else if (ts.isPropertyAssignment(code)) checkLiteral(code.initializer);
        }
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /^(Next)?Response$/.test(node.expression.text)) {
      const init = node.arguments?.[1];
      if (init && ts.isObjectLiteralExpression(init) && refuses(init)) problems.push(`${where(node)}: a refusal built with new ${node.expression.text}, which carries no code`);
    }
    // The access routes' `answer(status, error, code)`.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "answer" && node.arguments[2]) {
      checkLiteral(node.arguments[2]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

describe("community management's write routes give every refusal a code", () => {
  it("scans the routes of all twelve actions", () => {
    expect(ACTIONS).toHaveLength(12);
    expect(routeFiles(ACTIONS).map((f) => path.relative(APP, f))).toEqual([
      "api/communities/route.ts",
      "api/communities/[id]/route.ts",
      "api/microgrids/route.ts",
      "api/microgrids/[id]/route.ts",
      "api/tenants/with-meter/route.ts",
      "api/tenants/[id]/route.ts",
      "api/tenants/[id]/access/route.ts",
      "api/tenants/[id]/access/[accessId]/route.ts",
      "api/tenants/[id]/access/[accessId]/apps/end/route.ts",
    ]);
  });

  it("finds no refusal without one", () => {
    const problems = routeFiles(ACTIONS).flatMap((file) => problemsIn(file, readFileSync(file, "utf8")));
    expect(problems).toEqual([]);
  });

  describe("the scan", () => {
    const scan = (body: string) => problemsIn("/x/app/api/x/route.ts", `import { NextResponse } from "next/server";\n${body}`);

    it("passes a refusal with a code, however it is written", () => {
      expect(scan('NextResponse.json({ error: "x", code: "tenant_gone" }, { status: 404 });')).toEqual([]);
      expect(scan('const code = deleteFailureCode("community", f); NextResponse.json({ error, code }, { status });')).toEqual([]);
      expect(scan('NextResponse.json({ error: "x", code: pick(f), ...rest }, { status: mapped.status });')).toEqual([]);
      expect(scan('NextResponse.json({ community }, { status: 201 }); NextResponse.json({ ok: true });')).toEqual([]);
      expect(scan('new NextResponse(null, { status: 204 });')).toEqual([]);
    });

    it("refuses a refusal without one", () => {
      expect(scan('NextResponse.json({ error: "x" }, { status: 400 });')).toHaveLength(1);
      expect(scan('NextResponse.json({ error: "x" }, { status: 500 });')).toHaveLength(1);
      expect(scan('NextResponse.json({ error: "x", reason: "forbidden" }, { status });')).toHaveLength(1);
      expect(scan('NextResponse.json(errorBody("x"), { status: 404 });')).toHaveLength(1);
      expect(scan('NextResponse.json(body, { status: 409 });')).toHaveLength(1);
      expect(scan('Response.json({ error: "x" }, { status: 403 });')).toHaveLength(1);
      expect(scan('new NextResponse("nope", { status: 403 });')).toHaveLength(1);
      expect(scan('NextResponse.json({ error: "x" }, init);')).toHaveLength(1);
    });

    it("refuses a code outside the plugin's namespace, as a property or an answer() argument", () => {
      expect(scan('NextResponse.json({ error: "x", code: "bad_request" }, { status: 400 });')).toHaveLength(1);
      expect(scan('NextResponse.json({ error: "x", code: "Tenant_Gone" }, { status: 400 });')).toHaveLength(1);
      expect(scan('answer(400, "x", "bad_request");')).toHaveLength(1);
      expect(scan('answer(403, "x", "forbidden"); answer(404, "x", "tenant_not_found");')).toEqual([]);
    });
  });

  it("names the delete refusals' codes in the namespace, one for each failure", () => {
    const failures = ["billing_kept", "forbidden", "conflict", "failed"] as const;
    const codes = (["community", "microgrid"] as const).flatMap((entity) => failures.map((f) => deleteFailureCode(entity, f)));
    expect(codes).toEqual([
      "community_has_billing_history",
      "community_forbidden",
      "community_delete_conflict",
      "community_delete_failed",
      "microgrid_has_billing_history",
      "community_forbidden",
      "microgrid_delete_conflict",
      "microgrid_delete_failed",
    ]);
    for (const code of codes) expect(code).toMatch(NAMESPACE);
  });
});
