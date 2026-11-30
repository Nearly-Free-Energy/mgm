/**
 * Import-boundary test for the assistant harness (#133 A3-1, RFC #259 § 5).
 *
 * Nothing under src/lib/assistant/ reaches MGM's records except through a
 * `ReadPort` that a later pull request implements elsewhere. So a file here
 * imports only relative modules, zod and the pure result schema, and names no
 * database client, composer, service role, `dispatchView` or
 * `readForAssistant`. Comments are stripped before matching, since this
 * directory's comments name what it must not touch. Type-only imports are
 * stripped too, as `src/lib/operations/__tests__/import-boundary.test.ts`
 * does: they carry no runtime dependency.
 *
 * If the harness ever needs another package or a module of MGM, add it to
 * ALLOWED_IMPORTS in a reviewed change; this list is an allow-list on purpose,
 * so a new reach fails until someone has decided.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const ALLOWED_IMPORTS = ["zod", "@/lib/operations/site-day-result"];
const FORBIDDEN_NAMES =
  /SERVICE_ROLE|\b(createServiceClient|createClient|dispatchView|readForAssistant|assistantSignals|collectSignals|organizationSignals|compose[A-Z]\w*|mgmSurface|assistantGate)\b/;

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function specifiers(source: string): string[] {
  const withoutTypeImports = source.replace(/^\s*import\s+type\s[^;]+;/gm, "");
  return [
    ...withoutTypeImports.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g),
  ].map((match) => match[1]);
}

/** Every reason `source`, a file of src/lib/assistant/, breaks the boundary. */
export function boundaryProblems(source: string): string[] {
  const code = stripComments(source);
  const problems = specifiers(code)
    .filter((specifier) => !specifier.startsWith(".") && !ALLOWED_IMPORTS.includes(specifier))
    .map((specifier) => `imports ${specifier}`);
  const name = FORBIDDEN_NAMES.exec(code);
  if (name) problems.push(`names ${name[0]}`);
  if (/\bimport\s*\(\s*[^"'\s)]/.test(code)) problems.push("imports a computed module");
  return problems;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (entry === "__tests__") return [];
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(entry) ? [full] : [];
  });
}

describe("assistant import boundary", () => {
  it("reads the harness's files", () => {
    const files = sourceFiles(ROOT).map((file) => path.relative(ROOT, file));
    expect(files).toEqual(expect.arrayContaining(["harness/runner.ts", "harness/registry.ts", "harness/ports.ts"]));
  });

  it("no file reaches a database client, a composer, the service role or a host read", () => {
    const offenders = sourceFiles(ROOT).flatMap((file) =>
      boundaryProblems(readFileSync(file, "utf8")).map((problem) => `${path.relative(ROOT, file)} ${problem}`),
    );
    expect(offenders, `\nBoundary violations:\n  ${offenders.join("\n  ")}\nRead through a ReadPort instead.\n`).toEqual([]);
  });

  describe("the check itself", () => {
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
        "const c = createServiceClient();",
      ]) {
        expect(boundaryProblems(source), source).not.toEqual([]);
      }
    });

    it("allows relative modules, zod and the pure result schema, and ignores comments", () => {
      expect(
        boundaryProblems(
          [
            'import { z } from "zod";',
            'import { siteDayResultSchema } from "@/lib/operations/site-day-result";',
            'import type { Thing } from "@/lib/gui/assistant-reads";',
            'import { a } from "./a";',
            "// readForAssistant and dispatchView are named here only to say they are not imported.",
            "/* createServiceClient */",
          ].join("\n"),
        ),
      ).toEqual([]);
    });
  });
});
