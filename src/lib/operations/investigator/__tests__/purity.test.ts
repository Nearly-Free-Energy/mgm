/**
 * The investigator is a pure function (#133 A2-12): no clock, randomness,
 * network, environment, database, model or framework. Its source files are
 * scanned for what would break that. A scan, not a proof: it catches the
 * obvious ways in (an import, `Date`, `Math.random`, `async`), which is what
 * a later edit is likeliest to add; the determinism tests in cases.test.ts
 * are the behavioural half.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "..");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".ts"));

/** Runtime import specifiers the investigator may use: its own files, the result and evidence modules. */
const ALLOWED = [/^\.\//, /^\.\.\/site-day-result$/, /^@\/lib\/metering\/site-day-evidence$/];

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the investigator is pure", () => {
  it("has source files to scan", () => {
    expect(FILES).toEqual(expect.arrayContaining(["index.ts", "escalation.ts", "read-day.ts"]));
  });

  it.each(FILES)("%s imports nothing but pure modules", (file) => {
    const text = code(readFileSync(path.join(DIR, file), "utf8")).replace(/^\s*import\s+type\s[^;]+;/gm, "");
    for (const [, specifier] of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      expect(ALLOWED.some((ok) => ok.test(specifier)), `${file} imports ${specifier}`).toBe(true);
    }
  });

  it.each(FILES)("%s reads no clock, randomness, environment or network and awaits nothing", (file) => {
    const text = code(readFileSync(path.join(DIR, file), "utf8"));
    for (const forbidden of [/\bDate\b/, /Math\.random/, /\bcrypto\b/, /\bprocess\b/, /\bfetch\b/, /\basync\b/, /\bawait\b/, /\bconsole\b/]) {
      expect(text, `${file} matches ${forbidden}`).not.toMatch(forbidden);
    }
  });
});
