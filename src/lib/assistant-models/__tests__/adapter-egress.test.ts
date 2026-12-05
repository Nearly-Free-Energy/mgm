/**
 * Where the assistant's code may reach the network (#133 A3-12, ADR-009
 * decision 5). `assisted-step.test.ts` keeps `src/lib/assistant` and
 * `src/lib/operations` free of any way to reach a model; this extends the same
 * scan to `src/lib/assistant-models` with one reviewed exception, the Messages
 * API adapter, which is where a call to the provider is made and the only
 * file that does it, once, through a `fetch` it is given.
 *
 * It reads source with the TypeScript parser, so a comment cannot hide a call
 * and a string cannot fake one. If the adapter moves, or a second adapter is
 * added, change ADAPTER here in a reviewed change.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";
import { MODEL_PROVIDER_HOST_PATTERN } from "@/test/no-model-egress";

const LIB = path.resolve(__dirname, "../..");
const ROOTS = ["assistant", "operations", "assistant-models"].map((name) => path.join(LIB, name));
const ADAPTER = path.join(LIB, "assistant-models", "anthropic-messages.ts");
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (entry === "__tests__" || entry === "node_modules") return [];
    if (statSync(full).isDirectory()) return files(full);
    return SOURCE.test(entry) && !TEST.test(entry) ? [full] : [];
  });
}

const NETWORK_MODULES = /^(?:node:)?(?:https?|http2|net|tls|dgram|dns)$|^undici$|^axios$|^node-fetch$|^ws$/;

/** The ways code in this tree could reach a network: calls to a global fetch, other clients, and modules of a network. */
function reaches(source: string, file: string): { fetches: number; clients: number; modules: string[] } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let fetches = 0;
  let clients = 0;
  const modules: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (name === "fetch") fetches += 1;
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /^(?:XMLHttpRequest|WebSocket|EventSource)$/.test(node.expression.text)) clients += 1;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      if (NETWORK_MODULES.test(node.moduleSpecifier.text)) modules.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg) && NETWORK_MODULES.test(arg.text)) modules.push(arg.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { fetches, clients, modules };
}

describe("the assistant's code and the network", () => {
  const all = ROOTS.flatMap(files);

  it("reads the three trees, and finds the adapter in them", () => {
    expect(all.length).toBeGreaterThan(20);
    expect(all).toContain(ADAPTER);
  });

  it("makes a call in one file, the adapter, once, and every other file makes none and imports no network module", () => {
    const calls = all.filter((file) => reaches(readFileSync(file, "utf8"), file).fetches > 0);
    expect(calls).toEqual([ADAPTER]);
    expect(reaches(readFileSync(ADAPTER, "utf8"), ADAPTER).fetches).toBe(1);
    const others = all.filter((file) => {
      const found = reaches(readFileSync(file, "utf8"), file);
      return found.clients > 0 || found.modules.length > 0;
    });
    expect(others).toEqual([]);
  });

  it("finds a call however it is written, and not one in a comment or a string", () => {
    for (const code of ["fetch(url);", "globalThis.fetch(url, init);", "window.fetch(url)", "const send = (u) => self.fetch(u);", "new WebSocket(u);", "import https from 'node:https';", "const m = await import('undici');"]) {
      const found = reaches(code, "x.ts");
      expect(found.fetches + found.clients + found.modules.length, code).toBeGreaterThan(0);
    }
    for (const code of ["// fetch(url)\nconst s = 'fetch(url)';", "type F = typeof fetch;", "const f = deps.fetch ?? other;"]) {
      const found = reaches(code, "x.ts");
      expect(found.fetches + found.clients + found.modules.length, code).toBe(0);
    }
  });

  it("names the provider's host in one place, the configuration the adapter reads it from, and the test guard follows it", () => {
    expect(MODEL_PROVIDER_HOST_PATTERN.test(ANTHROPIC_HOST)).toBe(true);
    // A scan of source text for where the host is written (counted with split), not a check of a URL anyone sends.
    const writesHost = (file: string) => readFileSync(file, "utf8").split(ANTHROPIC_HOST).length > 1;
    const literal = all.filter((file) => writesHost(file) && !file.endsWith(path.join("config", "model-provider.ts")));
    // Settings' copy (in plugins/) and the config module name it for people; no file here repeats it, so a change of host is one change.
    expect(literal.map((file) => path.relative(LIB, file))).toEqual([]);
  });
});
