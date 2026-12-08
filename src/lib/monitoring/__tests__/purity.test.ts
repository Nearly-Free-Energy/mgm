/**
 * The detectors are pure (RFC #454 § 4.2): no clock but the reading's own
 * time, no database, no network, and no OpenEMS type. Every module of the
 * capability may import only its own modules at run time, and, as a type
 * only, Metering's provider-neutral shape.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

/** What `import … from` and `export … from` statements name, run-time or type-only. */
const specifiers = (text: string, typeOnly: boolean) =>
  [...text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)]
    .filter((match) => Boolean(match[1]) === typeOnly)
    .map((match) => match[2]);

/** A side-effect import, a dynamic import or a require: none is allowed at all. */
const OTHER_LOADS = /^\s*import\s+["']|\bimport\s*\(|\brequire\s*\(/m;

describe("monitoring purity", () => {
  const files = sources(ROOT);

  it("finds the capability's modules", () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });

  it.each(files.map((file) => [path.relative(ROOT, file), file]))("%s imports only its own modules", (_name, file) => {
    const text = readFileSync(file, "utf8");
    expect(specifiers(text, false).filter((s) => !s.startsWith("."))).toEqual([]);
    expect(specifiers(text, true).filter((s) => !s.startsWith(".") && s !== "@/lib/metering/types")).toEqual([]);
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

  it.each(files.map((file) => [path.relative(ROOT, file), file]))("%s reads no clock and no randomness", (_name, file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/Date\.now|new Date\(|performance\.now|Math\.random|\bfetch\(/);
  });
});
