/**
 * The evaluation library does no filesystem, network, clock or model work, so
 * a runner outside CI can reuse it with the document's text in hand. A scan,
 * not a proof, as the investigator's own purity test is.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "..");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
const ALLOWED = [/^\.\//, /^\.\.\/site-day-result$/, /^zod$/];
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the evaluation library is pure", () => {
  it("has source files to scan", () => {
    expect(FILES).toEqual(expect.arrayContaining(["expectations.ts", "run-record.ts", "score.ts", "unsupported-claims.ts"]));
  });

  it.each(FILES)("%s imports nothing but pure modules", (file) => {
    const text = code(readFileSync(path.join(DIR, file), "utf8")).replace(/^\s*import\s+type\s[^;]+;/gm, "");
    for (const [, specifier] of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      expect(ALLOWED.some((ok) => ok.test(specifier)), `${file} imports ${specifier}`).toBe(true);
    }
  });

  it.each(FILES)("%s reads no file, clock, randomness, environment or network", (file) => {
    const text = code(readFileSync(path.join(DIR, file), "utf8"));
    for (const forbidden of [/\bDate\b/, /Math\.random/, /\bcrypto\b/, /\bprocess\b/, /\bfetch\b/, /\bfs\b/, /\bawait\b/, /\bconsole\b/]) {
      expect(text, `${file} matches ${forbidden}`).not.toMatch(forbidden);
    }
  });
});
