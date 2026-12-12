/**
 * The detectors are pure (RFC #454 § 4.2): no clock but the reading's own
 * time, no database, no network, and no OpenEMS type. Every pure module of
 * the capability may import only other pure modules of it at run time, and,
 * as a type only, Metering's provider-neutral shape.
 *
 * Which modules are pure: every module under src/lib/monitoring but the
 * plugin's wiring, which is listed by name below (PLUGIN_MODULES, and
 * everything under infrastructure/). So a new module is held to the pure
 * rule until it is listed there, and a pure module cannot reach the plugin's
 * wiring, the database client or anything outside src/lib/monitoring through
 * a relative path: each relative specifier is resolved to the file it names
 * and must stay under src/lib/monitoring and be pure (#456's review note 5).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(__dirname, "..");

/**
 * The plugin's wiring (#471, MON 4; #472, MON 5): the capability, its reader
 * and repository interface, the composers and the Cordis declarations; the
 * monitoring-evaluate job's: the incident topic (which imports Notifying's
 * contract and zod), the platform plugin, the job's run, its steps in a
 * worker scope and its heartbeat; and its surface (#473, MON 6): the root's
 * registered detectors, the action's body schema, the route's answers, the
 * contribution and its root plugin, and the views' and watchers' loaders,
 * models and examples under surface/, which build GUI models and read
 * through a person's client. They may import outside the capability; a pure
 * module may not import them. The job's plan of one microgrid's evaluation
 * (evaluate.ts) stays pure.
 */
const PLUGIN_MODULES = new Set([
  "capability.ts",
  "compose.ts",
  "reader.ts",
  "repository.ts",
  "scope.ts",
  "incident-topic.ts",
  "platform-plugin.ts",
  "run.ts",
  "worker.ts",
  "heartbeat.ts",
  "registered.ts",
  "schemas.ts",
  "responses.ts",
  "surface.ts",
  "surface-plugin.ts",
]);
const PLUGIN_DIRECTORIES = new Set(["infrastructure", "surface"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const isPure = (file: string) => {
  const relative = path.relative(ROOT, file);
  const [first] = relative.split(path.sep);
  return !PLUGIN_MODULES.has(relative) && !PLUGIN_DIRECTORIES.has(first);
};

/** What `import … from` and `export … from` statements name, run-time or type-only. */
const specifiers = (text: string, typeOnly: boolean) =>
  [...text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)]
    .filter((match) => Boolean(match[1]) === typeOnly)
    .map((match) => match[2]);

/** A side-effect import, a dynamic import or a require: none is allowed at all. */
const OTHER_LOADS = /^\s*import\s+["']|\bimport\s*\(|\brequire\s*\(/m;

/**
 * The file a relative specifier names, as TypeScript resolves it here
 * (`./x` to x.ts or x/index.ts), or the bare path when no file is found, so
 * a specifier that names nothing is still judged by where it points.
 */
function resolveRelative(from: string, specifier: string): string {
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, path.join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return base;
}

/** Why a pure module's relative specifier is refused, or null when it names a pure module of the capability. */
function relativeProblem(from: string, specifier: string): string | null {
  const target = resolveRelative(from, specifier);
  const inside = path.relative(ROOT, target);
  if (inside.startsWith("..") || path.isAbsolute(inside)) return `${specifier} leaves src/lib/monitoring`;
  if (!existsSync(target)) return `${specifier} names no module`;
  if (!isPure(target)) return `${specifier} reaches the plugin's wiring (${inside})`;
  return null;
}

describe("monitoring purity", () => {
  const files = sources(ROOT).filter(isPure);

  it("finds the capability's pure modules, and every listed plugin module exists", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const name of PLUGIN_MODULES) expect(existsSync(path.join(ROOT, name)), name).toBe(true);
  });

  it.each(files.map((file) => [path.relative(ROOT, file), file]))("%s imports only pure modules of its own", (_name, file) => {
    const text = readFileSync(file, "utf8");
    const runTime = specifiers(text, false);
    const typeOnly = specifiers(text, true);
    expect(runTime.filter((s) => !s.startsWith("."))).toEqual([]);
    expect(typeOnly.filter((s) => !s.startsWith(".") && s !== "@/lib/metering/types")).toEqual([]);
    const problems = [...runTime, ...typeOnly]
      .filter((s) => s.startsWith("."))
      .map((s) => relativeProblem(file, s))
      .filter((problem): problem is string => problem !== null);
    expect(problems).toEqual([]);
    expect(text).not.toMatch(OTHER_LOADS);
  });

  it.each([
    ['export { x } from "@/lib/openems/client";'],
    ['export * from "@/lib/supabase/server";'],
    ['import { x } from "@/lib/openems";'],
  ])("would see a run-time dependency in %s", (line) => {
    expect(specifiers(line, false)).toHaveLength(1);
  });

  it.each([['const m = await import("@/lib/openems");'], ['const m = require("@/lib/openems");'], ['import "@/lib/openems";']])(
    "would refuse %s",
    (line) => {
      expect(line).toMatch(OTHER_LOADS);
    }
  );

  it("would refuse a relative specifier that leaves the capability, names nothing, or reaches its wiring", () => {
    const step = path.join(ROOT, "step.ts");
    const detector = path.join(ROOT, "detectors", "grid-outage.ts");
    expect(relativeProblem(step, "../metering/types")).toMatch(/leaves src\/lib\/monitoring/);
    expect(relativeProblem(detector, "../../supabase/server")).toMatch(/leaves src\/lib\/monitoring/);
    expect(relativeProblem(step, "./no-such-module")).toMatch(/names no module/);
    expect(relativeProblem(step, "./compose")).toMatch(/reaches the plugin's wiring/);
    expect(relativeProblem(detector, "../infrastructure/supabase-repository")).toMatch(/reaches the plugin's wiring/);
    // And lets one pure module name another.
    expect(relativeProblem(detector, "../step")).toBeNull();
    expect(relativeProblem(step, "./types")).toBeNull();
  });

  it.each(files.map((file) => [path.relative(ROOT, file), file]))("%s reads no clock and no randomness", (_name, file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/Date\.now|new Date\(|performance\.now|Math\.random|\bfetch\(/);
  });
});
