/**
 * The detector registry against the detector lists the database keeps
 * (20261209110000 header item 2). Three CHECKs (on the rules, the state and
 * the incidents) and two check functions (a rule's params, an incident's
 * facts) name the detectors the database accepts; each must name exactly the
 * registry's detectors but those PENDING_SQL_DETECTORS holds back, with the
 * work item that adds each.
 *
 * Each list is read from the newest migration that defines it, so the test
 * needs no database. The database-backed half, which runs params and facts
 * through both sides, is in src/lib/supabase/__tests__/monitoring_records.test.ts.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BUNDLED_DETECTORS, createDetectorRegistry } from "../registry";
import { SET_RULE_DETECTORS } from "../schemas";
import { APPLY_EVALUATIONS_MAX } from "../evaluate";

/**
 * Registered detectors the database does not accept yet, with why. Empty
 * since 20261213100000 and 20261213110000 (MON 7, #474) added the battery
 * detectors and meter-voltage to every list below. A detector registered
 * before its migration goes here with the work item that adds it, and
 * leaves in the commit that adds it there.
 */
const PENDING_SQL_DETECTORS: Readonly<Record<string, string>> = {};

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const migrations = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => ({ file, sql: readFileSync(join(MIGRATIONS_DIR, file), "utf8") }));

/** The newest migration whose SQL matches `pattern`, with the match. */
function newest(pattern: RegExp): { file: string; match: RegExpExecArray } {
  for (let i = migrations.length - 1; i >= 0; i--) {
    const match = pattern.exec(migrations[i].sql);
    if (match) return { file: migrations[i].file, match };
  }
  throw new Error(`No migration matches ${pattern}`);
}

const quoted = (list: string) => [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();

/** The body of the newest `CREATE OR REPLACE FUNCTION public.<name>(…) … AS $$ … $$`. */
function functionBody(name: string): { file: string; body: string } {
  const { file, match } = newest(new RegExp(`CREATE OR REPLACE FUNCTION\\s+public\\.${name}\\s*\\(`));
  const sql = migrations.find((m) => m.file === file)!.sql;
  const body = /AS\s+\$\$([\s\S]*?)\$\$/.exec(sql.slice(match.index));
  if (!body) throw new Error(`${file}: could not find the body of ${name}`);
  return { file, body: body[1] };
}

const expected = Object.keys(BUNDLED_DETECTORS)
  .filter((name) => !(name in PENDING_SQL_DETECTORS))
  .sort();

describe("the database's detector lists", () => {
  it("hold back only registered detectors, each with a reason", () => {
    const registered = createDetectorRegistry().list().map((d) => d.name);
    for (const [name, reason] of Object.entries(PENDING_SQL_DETECTORS)) {
      expect(registered, name).toContain(name);
      expect(reason.length, name).toBeGreaterThan(0);
    }
    expect(expected).toEqual(["battery-charge", "battery-voltage", "gateway-offline", "grid-outage", "meter-voltage"]);
  });

  it.each([
    "monitoring_rules_detector_known",
    "monitoring_detector_state_detector_known",
    "monitoring_incidents_detector_known",
  ])("%s names exactly the registry's detectors the database accepts", (constraint) => {
    const { file, match } = newest(
      new RegExp(`CONSTRAINT\\s+${constraint}\\s+CHECK\\s*\\(\\s*detector\\s*=\\s*ANY\\s*\\(\\s*ARRAY\\[([^\\]]*)\\]::TEXT\\[\\]\\s*\\)\\s*\\)`)
    );
    expect(quoted(match[1]), file).toEqual(expected);
  });

  it("fn_monitoring_rule_params_error knows exactly those detectors", () => {
    const { file, body } = functionBody("fn_monitoring_rule_params_error");
    const cases = [...body.matchAll(/WHEN\s+'([a-z-]+)'\s+THEN\s+ARRAY\[/g)].map((m) => m[1]).sort();
    expect(cases, file).toEqual(expected);
  });

  it("the monitoring.set-rule action's body offers exactly those detectors (#473)", () => {
    expect([...SET_RULE_DETECTORS].sort()).toEqual(expected);
  });

  it("fn_monitoring_apply's cap on evaluations is the plan's APPLY_EVALUATIONS_MAX (#474)", () => {
    const { file, body } = functionBody("fn_monitoring_apply");
    const cap = /jsonb_array_length\(_evaluations\)\s*>\s*(\d+)/.exec(body);
    if (!cap) throw new Error(`${file}: fn_monitoring_apply no longer caps its evaluations`);
    expect(Number(cap[1]), file).toBe(APPLY_EVALUATIONS_MAX);
  });

  it("fn_monitoring_incident_facts_error knows exactly those detectors", () => {
    const { file, body } = functionBody("fn_monitoring_incident_facts_error");
    const list = /_detector\s+NOT\s+IN\s*\(([^)]*)\)/.exec(body);
    if (!list) throw new Error(`${file}: fn_monitoring_incident_facts_error no longer lists its detectors`);
    expect(quoted(list[1]), file).toEqual(expected);
  });
});
