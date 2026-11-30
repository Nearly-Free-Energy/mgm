/**
 * Import-boundary test for the assistant harness (#133 A3-1, RFC #259 § 5).
 *
 * Nothing under src/lib/assistant/ reaches MGM's records except through a
 * `ReadPort` that a later pull request implements elsewhere. So a source file
 * here imports only relative modules that stay inside this directory, zod and
 * the pure result schema and the pure investigator, and names no database client, composer, service
 * role, `dispatchView` or `readForAssistant`.
 *
 * The check reads each file with the TypeScript parser, not regular
 * expressions: a comment, or a string that holds `/*`, cannot hide an import,
 * and an import is found whatever its form (`import`, `export … from`,
 * `import x = require()`, `require()`, a dynamic `import()`). Type-only
 * imports are skipped, as `src/lib/operations/__tests__/import-boundary.test.ts`
 * skips them: they carry no runtime dependency. Every source file is read,
 * of every JavaScript and TypeScript extension, test directories included: a
 * file under `__tests__` that production code imports is production code. A
 * test file may also import `vitest`, Node's own modules and the assistant
 * read list (`@/lib/gui/assistant-reads`, data the guard test feeds the
 * registry from), and nothing else the production files may not.
 *
 * If the harness ever needs another package or a module of MGM, add it to
 * ALLOWED_IMPORTS in a reviewed change; this list is an allow-list on purpose,
 * so a new reach fails until someone has decided. If a new syntax reaches a
 * module that the walk below does not see, add it to `importsOf`.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "..");
// The investigator is the one calculation the harness binds (calculations.ts, A3-7): a pure module
// with its own purity test, whose inputs here are rows and nothing else.
const ALLOWED_IMPORTS = ["zod", "@/lib/operations/site-day-result", "@/lib/operations/investigator"];
// A test also reads the assistant read list as data, which feeds the registry guard.
const TEST_ONLY_IMPORTS = (specifier: string) =>
  specifier === "vitest" || specifier.startsWith("node:") || specifier === "@/lib/gui/assistant-reads";
const FORBIDDEN_NAMES =
  /SERVICE_ROLE|\b(createServiceClient|createClient|dispatchView|readForAssistant|assistantSignals|collectSignals|organizationSignals|compose[A-Z]\w*|mgmSurface|assistantGate)\b/;
/** This file lists the forbidden names, so it is the one file not read for them. */
const SELF = path.join(ROOT, "__tests__", "import-boundary.test.ts");
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const KIND_BY_EXT: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};

/** What a file imports (null for a module named by a computed value) and every identifier or string it holds. */
function importsOf(source: string, file: string): { imports: (string | null)[]; texts: string[] } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, KIND_BY_EXT[path.extname(file)] ?? ts.ScriptKind.TS);
  const imports: (string | null)[] = [];
  const texts: string[] = [];
  const literal = (node: ts.Node | undefined) => (node && ts.isStringLiteralLike(node) ? node.text : null);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly) imports.push(literal(node.moduleSpecifier));
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly) imports.push(literal(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference) && !node.isTypeOnly) imports.push(literal(node.moduleReference.expression));
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
        imports.push(literal(node.arguments[0]));
      }
    }
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isPrivateIdentifier(node)) texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { imports, texts };
}

/** True when a relative `specifier`, written in `file`, resolves to a path inside src/lib/assistant/. */
function staysInside(specifier: string, file: string): boolean {
  const resolved = path.resolve(path.dirname(file), specifier);
  return resolved === ROOT || resolved.startsWith(ROOT + path.sep);
}

/**
 * Every reason `source`, the text of `file` (an absolute path inside
 * src/lib/assistant/), breaks the boundary. A relative specifier is allowed
 * only while it resolves inside this directory: `../../supabase/service`
 * names no forbidden word and is still the service role.
 */
export function boundaryProblems(source: string, file: string): string[] {
  const { imports, texts } = importsOf(source, file);
  const inTests = file.split(path.sep).includes("__tests__");
  const problems: string[] = [];
  for (const specifier of imports) {
    if (specifier === null) problems.push("imports a computed module");
    else if (specifier.startsWith(".")) {
      if (!staysInside(specifier, file)) problems.push(`imports ${specifier}, outside src/lib/assistant/`);
    } else if (!ALLOWED_IMPORTS.includes(specifier) && !(inTests && TEST_ONLY_IMPORTS(specifier))) {
      problems.push(`imports ${specifier}`);
    }
  }
  for (const text of texts) {
    const name = FORBIDDEN_NAMES.exec(text);
    if (name) {
      problems.push(`names ${name[0]}`);
      break;
    }
  }
  return problems;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return SOURCE_EXT.test(entry) && full !== SELF ? [full] : [];
  });
}

describe("assistant import boundary", () => {
  it("reads the harness's files, tests and every extension included", () => {
    const files = sourceFiles(ROOT).map((file) => path.relative(ROOT, file));
    expect(files).toEqual(
      expect.arrayContaining(["harness/runner.ts", "harness/registry.ts", "harness/ports.ts", "harness/calculations.ts", path.join("harness", "__tests__", "runner.test.ts")]),
    );
    expect(files).not.toContain(path.join("__tests__", "import-boundary.test.ts"));
  });

  it("no file reaches a database client, a composer, the service role or a host read", () => {
    const offenders = sourceFiles(ROOT).flatMap((file) =>
      boundaryProblems(readFileSync(file, "utf8"), file).map((problem) => `${path.relative(ROOT, file)} ${problem}`),
    );
    expect(offenders, `\nBoundary violations:\n  ${offenders.join("\n  ")}\nRead through a ReadPort instead.\n`).toEqual([]);
  });

  describe("the check itself", () => {
    const FILE = path.join(ROOT, "harness", "probe.ts");
    const TEST_FILE = path.join(ROOT, "harness", "__tests__", "probe.test.ts");

    it("refuses what it is about", () => {
      for (const source of [
        'import { createClient } from "@/lib/supabase/server";',
        'import { x } from "@supabase/supabase-js";',
        'import { dispatchView } from "@/lib/gui/host/server/view";',
        'import { readForAssistant } from "@/lib/gui/host/server/assistant-read";',
        'import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";',
        'import { composeOperations } from "@/lib/operations/compose";',
        'export { x } from "@/lib/runtime/root";',
        'const m = await import("@/lib/supabase/service");',
        "const m = await import(name);",
        "const key = process.env.SERVICE_ROLE_KEY;",
        'const key = process.env["SERVICE_ROLE_KEY"];',
        "const c = createServiceClient();",
        'import x = require("@/lib/supabase/service");',
        'const m = require("@/lib/supabase/service");',
        "const m = require(name);",
      ]) {
        expect(boundaryProblems(source, FILE), source).not.toEqual([]);
      }
    });

    it("refuses a relative path that leaves this directory, even a namespace import that names nothing forbidden", () => {
      for (const source of [
        'import * as svc from "../../supabase/service";',
        'import * as root from "../../runtime/root";',
        'export * from "../../../lib/gui/host/server/view";',
        'import "../../../app/page";',
        'const m = require("../../supabase/service");',
        'const m = await import("../../runtime/root");',
        'import * as up from "../../assistant/../runtime/root";',
        'import * as sib from "../__tests__x/../../../lib/supabase/server";',
      ]) {
        expect(boundaryProblems(source, FILE), source).not.toEqual([]);
      }
      // A file directly in src/lib/assistant/ reaches out with one fewer step.
      expect(boundaryProblems('import * as svc from "../supabase/service";', path.join(ROOT, "top.ts"))).not.toEqual([]);
    });

    it("sees an import that comment- and string-stripping would hide", () => {
      // A string holding a block-comment opener, an import, then a string holding its closer:
      // stripping with a regular expression removes the import between them.
      const hidden = ['const a = "/*";', 'import * as svc from "../../supabase/service";', 'const b = "*/";'].join("\n");
      expect(boundaryProblems(hidden, FILE)).toEqual(["imports ../../supabase/service, outside src/lib/assistant/"]);
      const lineHidden = ['const url = "http://example.org/a"; const m = require("../../supabase/service"); // note'].join("\n");
      expect(boundaryProblems(lineHidden, FILE)).not.toEqual([]);
      // Template literals and regular expressions that look like comments.
      expect(boundaryProblems('const t = `//`; const m = require("../../runtime/root");', FILE)).not.toEqual([]);
      expect(boundaryProblems('const r = /\\/\\*/; import * as x from "../../runtime/root";', FILE)).not.toEqual([]);
    });

    it("reads test files and every extension, and gives test files vitest and node: only", () => {
      expect(boundaryProblems('import * as svc from "../../../supabase/service";', TEST_FILE)).not.toEqual([]);
      expect(boundaryProblems('import { it } from "vitest"; import * as fs from "node:fs"; import { a } from "../runner";', TEST_FILE)).toEqual([]);
      // A production file gets neither.
      expect(boundaryProblems('import { it } from "vitest";', FILE)).not.toEqual([]);
      expect(boundaryProblems('import * as fs from "node:fs";', FILE)).not.toEqual([]);
      expect(boundaryProblems('import { it } from "lodash";', TEST_FILE)).not.toEqual([]);
      expect(boundaryProblems('import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";', TEST_FILE)).toEqual([]);
      expect(boundaryProblems('import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";', FILE)).not.toEqual([]);
      expect(boundaryProblems('import { readForAssistant } from "@/lib/gui/host/server/assistant-read";', TEST_FILE)).not.toEqual([]);
      for (const name of ["x.js", "x.mjs", "x.cjs", "x.mts", "x.tsx", "x.jsx"]) {
        expect(boundaryProblems('import * as svc from "../../supabase/service";', path.join(ROOT, "harness", name)), name).not.toEqual([]);
      }
      for (const name of ["x.js", "x.mjs", "x.cjs", "x.mts", "x.tsx", "x.jsx"]) expect(SOURCE_EXT.test(name), name).toBe(true);
    });

    it("allows a relative path that stays inside this directory", () => {
      expect(boundaryProblems('import { a } from "../harness/a"; import b from "./b"; import c from "../c"; import d from ".";', FILE)).toEqual([]);
      expect(boundaryProblems('import { a } from "./a";', path.join(ROOT, "top.ts"))).toEqual([]);
    });

    it("allows relative modules, zod, the pure result schema and the pure investigator, and ignores comments and type-only imports", () => {
      expect(
        boundaryProblems(
          [
            'import { z } from "zod";',
            'import { siteDayResultSchema } from "@/lib/operations/site-day-result";',
            'import { investigate } from "@/lib/operations/investigator";',
            'import type { Thing } from "@/lib/gui/assistant-reads";',
            'export type { Other } from "@/lib/gui/assistant-reads";',
            'import { a } from "./a";',
            "// readForAssistant and dispatchView are named here only to say they are not imported.",
            "/* createServiceClient */",
          ].join("\n"),
          FILE,
        ),
      ).toEqual([]);
    });
  });
});
