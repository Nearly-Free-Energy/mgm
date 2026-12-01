/**
 * Where the model credential may be read and where the test double may be
 * imported (#133 A3-11). A source scan, as `no-browser-env-config.test.ts`
 * is: it finds the names in code with the TypeScript parser, so a comment
 * cannot hide a call.
 *
 * - `.reveal(` is called only by a provider adapter under
 *   src/lib/assistant-models/, never by the config module, the registry,
 *   the harness or anything else, so the credential's text reaches only the
 *   request an adapter builds.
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
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SELF = path.join(REPO_ROOT, "src", "lib", "assistant-models", "__tests__", "model-provider-boundary.test.ts");
/** The files that may call reveal(): provider adapters, which are named here. */
const ADAPTERS = new Set<string>([]);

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

/** Calls of a member named `reveal`, and every module specifier, found in code. */
function scan(source: string, file = "x.ts"): { reveals: number; specifiers: string[] } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let reveals = 0;
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "reveal") reveals += 1;
      if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) && callee.argumentExpression.text === "reveal") reveals += 1;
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

const all = files(SRC).filter((file) => file !== SELF);

describe("the model credential's reach", () => {
  it("is revealed by no file but a named adapter", () => {
    const callers = all.filter((file) => !isTest(file) && scanFile(file).reveals > 0).map(rel);
    expect(callers.filter((file) => !ADAPTERS.has(file))).toEqual([]);
  });

  it("finds a call of reveal() however it is written, and not one in a comment or a string", () => {
    expect(scan("const t = c.reveal();").reveals).toBe(1);
    expect(scan("const t = c?.['reveal']();").reveals).toBe(1);
    expect(scan("// c.reveal()\nconst s = 'c.reveal()';").reveals).toBe(0);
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
