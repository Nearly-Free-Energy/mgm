/**
 * Where the model credential may be read and where the test double may be
 * imported (#133 A3-11). A source scan, as `no-browser-env-config.test.ts`
 * is: it finds the names in code with the TypeScript parser, so a comment
 * cannot hide a call.
 *
 * - Any reference to a member named `reveal` (a call, `c.reveal.call(c)`,
 *   `c.reveal.bind(c)()`, `Reflect.apply(c.reveal, c, [])`, a destructured
 *   `{ reveal }`, `c["reveal"]`, the string "reveal" handed to `Reflect.get`)
 *   is made only by a provider adapter under src/lib/assistant-models/, never
 *   by the config module, the registry, the harness or anything else, so the
 *   credential's text reaches only the request an adapter builds. The
 *   declaration in `credential.ts` is not a reference. Source files under `src/` and
 *   `packages/` are scanned, tests excepted (a test may call it to check
 *   what it holds; a test is not shipped). A name built at run time
 *   (`c[name]`) is not seen: no code in either tree does that, and a review
 *   is what keeps it so.
 * - `test-plugin.ts` (the double that needs no credential) is imported only
 *   by tests.
 * - The credential's setting is never named with a NEXT_PUBLIC prefix.
 *
 * If an adapter moves out of src/lib/assistant-models/, or a second kind of
 * reader of the credential appears, change ADAPTERS here in a reviewed change.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const SRC = path.join(REPO_ROOT, "src");
const PACKAGES = path.join(REPO_ROOT, "packages");
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SELF = path.join(REPO_ROOT, "src", "lib", "assistant-models", "__tests__", "model-provider-boundary.test.ts");
/**
 * The files that may refer to reveal: provider adapters, which are named here (#133 A3-12 added the Messages API adapter, which
 * puts the key in one request header and nowhere else). The class that declares it refers to it nowhere.
 */
const ADAPTERS = new Set<string>(["src/lib/assistant-models/anthropic-messages.ts"]);

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) files(full, out);
    else if (SOURCE.test(entry)) out.push(full);
  }
  return out;
}

const rel = (file: string) => path.relative(REPO_ROOT, file).split(path.sep).join("/");
const isTest = (file: string) => TEST.test(file) || file.split(path.sep).includes("__tests__");

/**
 * Non-type references to a member named `reveal`, and every module specifier,
 * found in code. A reference is a property access (`c.reveal`, `c?.reveal`,
 * so also the `c.reveal` of `.call`, `.bind` and `Reflect.apply`), a
 * destructured or shorthand name in an object pattern or literal, or the
 * string "reveal" outside a type (`c["reveal"]`, `Reflect.get(c, "reveal")`).
 * A member's own declaration and anything in a type (`Pick<C, "reveal">`,
 * `typeof c.reveal`) are not references. If a way to name a member that this
 * misses is found, add it here with its self-test.
 */
function scan(source: string, file = "x.ts"): { reveals: number; specifiers: string[] } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let reveals = 0;
  const specifiers: string[] = [];
  const named = (name: ts.Node | undefined): boolean =>
    name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === "reveal";
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "reveal") reveals += 1;
    else if (ts.isBindingElement(node) && named(node.propertyName ?? (ts.isObjectBindingPattern(node.parent) ? node.name : undefined))) reveals += 1;
    else if (ts.isShorthandPropertyAssignment(node) && node.name.text === "reveal") reveals += 1;
    else if (ts.isPropertyAssignment(node) && named(node.name)) reveals += 1;
    else if (ts.isStringLiteralLike(node) && node.text === "reveal" && !ts.isLiteralTypeNode(node.parent) && !ts.isPropertyAssignment(node.parent) && !ts.isBindingElement(node.parent) && !ts.isImportDeclaration(node.parent)) reveals += 1;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        specifiers.push(node.arguments[0].text);
      }
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { reveals, specifiers };
}

const scanFile = (file: string) => scan(readFileSync(file, "utf8"), file);

const all = [...files(SRC), ...files(PACKAGES)].filter((file) => file !== SELF);

describe("the model credential's reach", () => {
  it("is referred to by no file but a named adapter", () => {
    const callers = all.filter((file) => !isTest(file) && scanFile(file).reveals > 0).map(rel);
    expect(callers.filter((file) => !ADAPTERS.has(file))).toEqual([]);
  });

  it("is referred to by the adapter, once, to build one request's header, and by nothing else", () => {
    const callers = all.filter((file) => !isTest(file) && scanFile(file).reveals > 0).map(rel);
    expect(callers).toEqual([...ADAPTERS]);
    const [adapter] = [...ADAPTERS];
    expect(scanFile(path.join(REPO_ROOT, adapter)).reveals).toBe(1);
  });

  it("finds a reference to reveal however it is written, and not one in a comment, a type or a declaration", () => {
    for (const code of [
      "const t = c.reveal();",
      "const t = c?.['reveal']();",
      "const t = c.reveal.call(c);",
      "const t = c.reveal.bind(c)();",
      "const t = Reflect.apply(c.reveal, c, []);",
      "const t = Reflect.get(c, 'reveal').call(c);",
      "const { reveal } = c;",
      "const { reveal: r } = c;",
      "const { 'reveal': r } = c;",
      "let r; ({ reveal: r } = c);",
      "let reveal; ({ reveal } = c);",
      "const f = c.reveal;",
      "const t = (c as any)[`reveal`]();",
    ]) {
      expect(scan(code).reveals, code).toBeGreaterThan(0);
    }
    for (const code of [
      "// c.reveal()\nconst s = 'c.reveal()';",
      "/** c.reveal */ type R = ModelCredential['reveal'];",
      "type R = typeof c.reveal;",
      "type P = Pick<ModelCredential, 'reveal'>;",
      "interface I { reveal(): string }",
      "class K { reveal() { return ''; } }",
      "const s = 'revealed';",
    ]) {
      expect(scan(code).reveals, code).toBe(0);
    }
  });

  it("scans packages/ as well as src/", () => {
    expect(all.some((file) => rel(file).startsWith("src/"))).toBe(true);
    expect(all.some((file) => rel(file).startsWith("packages/mgm-cli/src/"))).toBe(true);
  });

  it("is never named as a NEXT_PUBLIC setting", () => {
    const named = all.filter((file) => /NEXT_PUBLIC_[A-Z_]*ANTHROPIC/.test(readFileSync(file, "utf8"))).map(rel);
    expect(named).toEqual([]);
  });
});

describe("the test double", () => {
  it("finds an import of it however it is written", () => {
    expect(scan("import { a } from '@/lib/assistant-models/test-plugin';").specifiers).toEqual(["@/lib/assistant-models/test-plugin"]);
    expect(scan("const m = await import('./test-plugin');").specifiers).toEqual(["./test-plugin"]);
  });

  it("is the only file of its name, and is imported by tests only", () => {
    expect(all.filter((file) => /(^|[\\/])test-plugin\.[cm]?[jt]sx?$/.test(file)).map(rel)).toEqual(["src/lib/assistant-models/test-plugin.ts"]);
    const importers = all
      .filter((file) => !isTest(file))
      .filter((file) => scanFile(file).specifiers.some((specifier) => /(^|\/)test-plugin$/.test(specifier)))
      .map(rel);
    expect(importers).toEqual([]);
  });
});
