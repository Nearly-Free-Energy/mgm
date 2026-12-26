/**
 * What Monitoring and Notifying may reach of each other (RFC #454 § 3.3,
 * ADR-011 decision 1), and what Monitoring's capability may reach at all.
 *
 *   - Monitoring's code imports one Notifying module, the topic contract
 *     (`@/lib/notifying/topics`), and names one Notifying function, by the
 *     person's own client, `fn_notifying_source_counts` (its incident page's
 *     loader, MON 6). Notifying's code imports nothing of Monitoring and
 *     names none of its functions or tables.
 *   - In SQL, Monitoring's migrations call one Notifying function,
 *     `fn_notifying_enqueue`, from fn_monitoring_apply (MON 5,
 *     20261209140000), as its owner, and Notifying's migrations call nothing
 *     of Monitoring and name none of its tables.
 *   - No file of Monitoring's creates a service client: the job's route
 *     (src/app/api/workers/monitoring-evaluate/route.ts) holds it and hands
 *     it in. The capability writes only through fn_monitoring_set_rule, and
 *     the job only through its four lease-checked worker functions.
 *
 * Comments are left out before matching, so a comment that names the other
 * plugin is not a reach of it. Imports are resolved, relative ones included,
 * so `../notifying/x` counts as Notifying.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";

const SRC = path.resolve(__dirname, "..", "..", "..");
const MONITORING = path.join(SRC, "lib", "monitoring");
const NOTIFYING = path.join(SRC, "lib", "notifying");
const MIGRATIONS = path.resolve(SRC, "..", "supabase", "migrations");

/** Every .ts and .tsx file under `dir`, tests included: a test that imports the other plugin is a reach too. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry) && full !== __filename ? [full] : [];
  });
}

/** TypeScript without its comments (line and block); strings are kept. */
function stripTsComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** SQL without its comments. */
function stripSqlComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
}

/** The specifiers a file imports or re-exports, statically or dynamically. */
function specifiers(text: string): string[] {
  return [
    ...[...text.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1]),
    ...[...text.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/\bvi\.(?:mock|doMock)\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1]),
  ];
}

/** Where a specifier points, as a path under src (alias `@/` or relative), or null for a package. */
function target(from: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return path.join(SRC, specifier.slice(2));
  if (specifier.startsWith(".")) return path.resolve(path.dirname(from), specifier);
  return null;
}

const within = (file: string, dir: string) => {
  const relative = path.relative(dir, file);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** Each reach of `into` from the files under `from`, as "file → specifier". */
function reaches(from: string, into: string): { file: string; specifier: string; target: string }[] {
  return sources(from).flatMap((file) =>
    specifiers(stripTsComments(readFileSync(file, "utf8"))).flatMap((specifier) => {
      const pointed = target(file, specifier);
      return pointed && within(pointed, into) ? [{ file: path.relative(SRC, file), specifier, target: path.relative(SRC, pointed) }] : [];
    })
  );
}

/** The database functions a text names, by prefix. */
const functionNames = (text: string, prefix: string) =>
  [...new Set([...text.matchAll(new RegExp(`\\b(${prefix}[a-z_]+)\\b`, "g"))].map((m) => m[1]))].sort();

const migrations = (word: string) =>
  readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql") && file.includes(word))
    .map((file) => ({ file, sql: stripSqlComments(readFileSync(path.join(MIGRATIONS, file), "utf8")) }));

describe("Monitoring and Notifying: what each reaches of the other", () => {
  it("finds both plugins' code and migrations", () => {
    expect(existsSync(MONITORING) && existsSync(NOTIFYING)).toBe(true);
    expect(migrations("monitoring").length).toBeGreaterThan(0);
    expect(migrations("notifying").length).toBeGreaterThan(0);
  });

  it("Monitoring's code imports only Notifying's topic contract", () => {
    const allowed = new Set([path.join("lib", "notifying", "topics")]);
    const found = reaches(MONITORING, NOTIFYING).filter((r) => !allowed.has(r.target.replace(/\.ts$/, "")));
    expect(found).toEqual([]);
  });

  it("Notifying's code imports nothing of Monitoring", () => {
    expect(reaches(NOTIFYING, MONITORING)).toEqual([]);
  });

  it("Monitoring's code names only fn_notifying_source_counts of Notifying's functions, and Notifying's names none of Monitoring's", () => {
    const monitoringNames = sources(MONITORING).flatMap((file) =>
      functionNames(stripTsComments(readFileSync(file, "utf8")), "fn_notifying_")
    );
    expect([...new Set(monitoringNames)].filter((name) => name !== "fn_notifying_source_counts")).toEqual([]);
    for (const file of sources(NOTIFYING)) {
      const text = stripTsComments(readFileSync(file, "utf8"));
      expect(functionNames(text, "fn_monitoring_"), path.relative(SRC, file)).toEqual([]);
      expect(text, path.relative(SRC, file)).not.toMatch(/\bmonitoring_(rules|detector_state|incidents)\b/);
    }
  });

  it("Monitoring's migrations call only fn_notifying_enqueue of Notifying's functions", () => {
    for (const { file, sql } of migrations("monitoring")) {
      expect(functionNames(sql, "fn_notifying_").filter((name) => name !== "fn_notifying_enqueue"), file).toEqual([]);
    }
  });

  it("Notifying's migrations call nothing of Monitoring and name none of its tables", () => {
    for (const { file, sql } of migrations("notifying")) {
      expect(functionNames(sql, "fn_monitoring_"), file).toEqual([]);
      expect(sql, file).not.toMatch(/\bmonitoring_(rules|detector_state|incidents)\b/);
    }
  });

  it("fn_monitoring_apply calls fn_notifying_enqueue, the one Notifying function Monitoring's SQL calls, and Monitoring registers monitoring.incident through Notifying's topic contract", () => {
    // The newest migration that defines fn_monitoring_apply (MON 5, #472).
    const defining = migrations("monitoring").filter(({ sql }) => /FUNCTION\s+public\.fn_monitoring_apply\s*\(/.test(sql));
    expect(defining.length).toBeGreaterThan(0);
    const { file, sql } = defining[defining.length - 1];
    const start = sql.search(/FUNCTION\s+public\.fn_monitoring_apply\s*\(/);
    const body = /AS\s+\$\$([\s\S]*?)\$\$/.exec(sql.slice(start))?.[1] ?? "";
    expect(body, file).toMatch(/\bpublic\.fn_notifying_enqueue\s*\(/);
    expect(functionNames(body, "fn_notifying_"), file).toEqual(["fn_notifying_enqueue"]);
    // As its owner: a definer function, and no grant of fn_notifying_enqueue
    // to any role in Monitoring's migrations (notifying_records keeps it
    // executable by none).
    expect(sql.slice(start, start + 2000), file).toMatch(/SECURITY\s+DEFINER/);
    for (const { file: other, sql: text } of migrations("monitoring")) {
      expect(text, other).not.toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_notifying_enqueue/i);
    }
    // The topic is registered from Monitoring's own module, which imports the contract.
    const topicModule = readFileSync(path.join(MONITORING, "incident-topic.ts"), "utf8");
    expect(specifiers(stripTsComments(topicModule))).toContain("@/lib/notifying/topics");
    expect(readFileSync(path.join(MONITORING, "platform-plugin.ts"), "utf8")).toMatch(/noticeTopics\.register\(monitoringIncidentTopic\)/);
  });

  it("would see a relative or aliased import of the other plugin", () => {
    const file = path.join(MONITORING, "x.ts");
    expect(target(file, "../notifying/capability")).toBe(path.join(NOTIFYING, "capability"));
    expect(target(file, "@/lib/notifying/compose")).toBe(path.join(NOTIFYING, "compose"));
    expect(specifiers('const m = await import("@/lib/notifying/compose");')).toEqual(["@/lib/notifying/compose"]);
    const commented = 'const a = 1; // vi.mock("@/lib/notifying/compose")\n/* await import("@/lib/notifying/x") */';
    expect(specifiers(commented)).toHaveLength(2);
    expect(specifiers(stripTsComments(commented))).toEqual([]);
    // A URL in a string is not a comment.
    expect(stripTsComments('const u = "https://example.test/a";')).toBe('const u = "https://example.test/a";');
  });
});

describe("Monitoring's capability", () => {
  it("creates no service client in any file", () => {
    const offenders = sources(MONITORING)
      .filter((file) => !file.includes(`${path.sep}__tests__${path.sep}`))
      .filter((file) => /createServiceClient|supabase\/service|SERVICE_ROLE/.test(readFileSync(file, "utf8")));
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });

  it("the job writes only through its lease-checked worker functions", () => {
    const text = readFileSync(path.join(MONITORING, "infrastructure", "worker-repository.ts"), "utf8");
    expect(text).not.toMatch(/\.(from|insert|update|upsert|delete)\(/);
    expect([...text.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "fn_monitoring_apply",
      "fn_monitoring_due",
      "fn_monitoring_mark_attempt",
      "fn_monitoring_retain",
    ]);
  });

  it("writes only through fn_monitoring_set_rule", () => {
    const text = readFileSync(path.join(MONITORING, "infrastructure", "supabase-repository.ts"), "utf8");
    // No API role holds a write privilege on Monitoring's tables
    // (20261209110000 header item 5); a direct write would also go around
    // the function's checks if one were ever granted back.
    expect(text).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    expect([...text.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "fn_monitoring_coverage",
      "fn_monitoring_health",
      "fn_monitoring_set_rule",
    ]);
  });
});
