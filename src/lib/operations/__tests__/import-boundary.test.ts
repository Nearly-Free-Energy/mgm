/**
 * Import-boundary test for the operations plugin (#133 A2-11).
 *
 * The capability and its domain-adjacent modules consume the
 * `OperationsRepository` interface and metering's contract only: never a
 * database client, server helper, auth helper, plugin-state reader or
 * framework module. Persistence lives in `infrastructure/`, request wiring in
 * `compose.ts`. Nothing in the plugin imports the service-role client at all:
 * the write functions are closed to it (20261126190000, header item 6).
 *
 * Type-only imports (`import type ...`) are stripped before matching: they
 * carry no runtime dependency.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

const PLUGIN_ROOT = path.resolve(__dirname, "..");
const GUARDED = [
  "capability.ts",
  "reader.ts",
  "repository.ts",
  "types.ts",
  "errors.ts",
  "site-day-result.ts",
  // The assisted step's orchestration and registration are pure; the gate and composer are wiring (A3-7).
  "assisted-step.ts",
  "assisted-wiring.ts",
];

// Runtime import specifiers the domain layer must never touch.
const FORBIDDEN = [
  "@/lib/supabase/",
  "@supabase/",
  "@/lib/auth/",
  "@/lib/plugins/",
  "@/lib/runtime/",
  "@/lib/openems",
  "@/components/",
  "next/",
  "cordis",
];

function runtimeImports(source: string): string[] {
  const withoutTypeImports = source.replace(/^\s*import\s+type\s[^;]+;/gm, "");
  return [...withoutTypeImports.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (entry === "__tests__") return [];
    return statSync(full).isDirectory() ? sourceFiles(full) : entry.endsWith(".ts") ? [full] : [];
  });
}

describe("operations import boundary", () => {
  it("domain files import only pure modules, the repository and metering's contract", () => {
    const offenders: string[] = [];
    for (const relative of GUARDED) {
      const text = readFileSync(path.join(PLUGIN_ROOT, relative), "utf8");
      for (const specifier of runtimeImports(text)) {
        if (!specifier.startsWith(".") && FORBIDDEN.some((denied) => specifier === denied || specifier.startsWith(denied))) {
          offenders.push(`${relative} imports ${specifier}`);
        }
      }
    }
    expect(
      offenders,
      `\nBoundary violations (operations domain reaching past the repository):\n  ${offenders.join("\n  ")}\n` +
        `Move the dependency into infrastructure/ or compose.ts.\n`
    ).toEqual([]);
  });

  it("no file of the plugin reaches the service role", () => {
    const offenders = sourceFiles(PLUGIN_ROOT).filter((file) =>
      /createServiceClient|supabase\/service|SERVICE_ROLE/.test(readFileSync(file, "utf8"))
    );
    expect(offenders.map((file) => path.relative(PLUGIN_ROOT, file))).toEqual([]);
  });

  it("writes only through the database's write functions", () => {
    const text = readFileSync(path.join(PLUGIN_ROOT, "infrastructure", "supabase-repository.ts"), "utf8");
    // A direct write to either table would be refused by the database (no
    // API role holds a write privilege on them); it would also be a bypass
    // of the functions' checks if a privilege were ever granted back.
    expect(text).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    expect([...text.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "fn_operation_agent_run_finish",
      "fn_operation_agent_run_reserve",
      "fn_operation_capture",
      "fn_operation_create",
      "fn_operation_result",
      "fn_operation_transition",
    ]);
  });
});
