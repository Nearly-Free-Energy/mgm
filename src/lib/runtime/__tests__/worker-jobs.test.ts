/**
 * WORKER_JOBS against its SQL mirror, `fn_worker_job_spec` (RFC #398 § 4.6).
 * The CHECKs on `mgm_workers.job` and every reader in the database
 * (`fn_worker_run_settle`, the dispatcher, the workers view) take a job's
 * plugin, scope, kind, failure limit and while-off behaviour from the
 * function; the application and its tests take them from WORKER_JOBS. A
 * difference would, for example, flag a worker at one limit in the view and
 * another in code, or let a worker row exist for a job the code does not run.
 *
 * The function is read from the newest migration that defines it, as
 * default-off-plugins.test.ts reads the plugin lists, so the test needs no
 * database. A migration that writes the function in another shape than the
 * one its comment gives (20261208120000) fails here until the parser learns
 * it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { WORKER_JOBS } from "../worker-jobs";
import { scheduleIntervalSeconds } from "../worker-schedule";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

interface SpecEntry {
  plugin: string;
  scope: string;
  kind: string;
  failureLimit: number;
  whileOff: string;
}

/**
 * The body of the newest migration's `CREATE [OR REPLACE] FUNCTION public.fn_worker_job_spec`.
 * A migration that drops the function and creates it again without OR
 * REPLACE counts too, or the test would compare WORKER_JOBS with an older body.
 */
function newestSpecBody(): { file: string; body: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const start = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_worker_job_spec\s*\(/i.exec(sql);
    if (!start) continue;
    const body = /AS\s+\$\$([\s\S]*?)\$\$/.exec(sql.slice(start.index));
    if (!body) throw new Error(`${file}: could not find the body of fn_worker_job_spec`);
    return { file, body: body[1] };
  }
  throw new Error("No migration defines fn_worker_job_spec");
}

const ENTRY = new RegExp(
  [
    String.raw`WHEN\s+'([^']+)'\s+THEN\s+`,
    String.raw`plugin\s*:=\s*'([^']+)'\s*;\s*`,
    String.raw`scope\s*:=\s*'([^']+)'\s*;\s*`,
    String.raw`kind\s*:=\s*'([^']+)'\s*;\s*`,
    String.raw`failure_limit\s*:=\s*(\d+)\s*;\s*`,
    String.raw`while_off\s*:=\s*'([^']+)'\s*;`,
  ].join(""),
  "g",
);

/**
 * The jobs a body of fn_worker_job_spec answers for. The whole body must be
 * one of two shapes, so nothing outside the parsed WHENs can change what the
 * function answers (an ELSE that assigns, an assignment before the CASE, or
 * one more after while_off):
 *   - no job:   BEGIN NULL; END;
 *   - jobs:     BEGIN CASE _job <WHEN entry>... ELSE NULL; END CASE; END;
 * Throws otherwise, so a new shape cannot pass as "no jobs".
 */
function parseSpec(body: string): Record<string, SpecEntry> {
  const code = body.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
  if (/^BEGIN NULL ?; END ?;?$/i.test(code)) return {};
  const shape = /^BEGIN CASE _job (.*) ELSE NULL ?; END CASE ?; END ?;?$/i.exec(code);
  if (!shape) throw new Error("fn_worker_job_spec is not in the documented shape (BEGIN NULL; END; or one CASE _job … ELSE NULL; END CASE;)");
  const block = shape[1];
  const entries: Record<string, SpecEntry> = {};
  for (const m of block.matchAll(ENTRY)) {
    if (m[1] in entries) throw new Error(`fn_worker_job_spec answers for ${m[1]} twice`);
    entries[m[1]] = { plugin: m[2], scope: m[3], kind: m[4], failureLimit: Number(m[5]), whileOff: m[6] };
  }
  const rest = block.replace(ENTRY, "").trim();
  if (rest !== "" || Object.keys(entries).length === 0) {
    throw new Error(`fn_worker_job_spec's CASE holds something other than WHEN entries: ${rest.slice(0, 80) || "(none)"}`);
  }
  return entries;
}

describe("the parser of fn_worker_job_spec", () => {
  it("reads a body in the documented shape", () => {
    const body = `
      BEGIN
        CASE _job
          WHEN 'operation-retention' THEN
            plugin := 'operations'; scope := 'installation'; kind := 'database';
            failure_limit := 12; while_off := 'run';
          -- WHEN 'commented-out' THEN plugin := 'x';
          WHEN 'monitoring-evaluate' THEN
            plugin := 'monitoring'; scope := 'installation'; kind := 'application';
            failure_limit := 3; while_off := 'skip';
          ELSE NULL;
        END CASE;
      END;`;
    expect(parseSpec(body)).toEqual({
      "operation-retention": { plugin: "operations", scope: "installation", kind: "database", failureLimit: 12, whileOff: "run" },
      "monitoring-evaluate": { plugin: "monitoring", scope: "installation", kind: "application", failureLimit: 3, whileOff: "skip" },
    });
  });

  it("reads the body with no job as no job", () => {
    expect(parseSpec(`BEGIN\n  -- WORKER_JOBS is empty\n  NULL;\nEND;`)).toEqual({});
  });

  const WHEN_A = `WHEN 'a' THEN plugin := 'p'; scope := 'org'; kind := 'database'; failure_limit := 1; while_off := 'skip';`;

  it("refuses a WHEN it cannot read", () => {
    expect(() => parseSpec(`BEGIN CASE _job WHEN 'a' THEN plugin := 'x'; ELSE NULL; END CASE; END;`)).toThrow(/other than WHEN/);
  });

  it("refuses a job named twice", () => {
    expect(() => parseSpec(`BEGIN CASE _job ${WHEN_A} ${WHEN_A} ELSE NULL; END CASE; END;`)).toThrow(/twice/);
  });

  it("refuses an ELSE that answers for every other name", () => {
    expect(() =>
      parseSpec(`BEGIN CASE _job ${WHEN_A} ELSE plugin := 'p'; scope := 'org'; kind := 'database'; failure_limit := 1; while_off := 'run'; END CASE; END;`),
    ).toThrow(/documented shape/);
  });

  it("refuses an assignment before the CASE", () => {
    expect(() => parseSpec(`BEGIN scope := 'org'; CASE _job ${WHEN_A} ELSE NULL; END CASE; END;`)).toThrow(/documented shape/);
  });

  it("refuses an assignment after while_off inside a WHEN", () => {
    expect(() => parseSpec(`BEGIN CASE _job ${WHEN_A} scope := 'installation'; ELSE NULL; END CASE; END;`)).toThrow(/other than WHEN/);
  });

  it("refuses assignments in a body with no CASE", () => {
    expect(() => parseSpec(`BEGIN plugin := 'p'; scope := 'org'; END;`)).toThrow(/documented shape/);
  });
});

describe("WORKER_JOBS", () => {
  it("is what the newest migration's fn_worker_job_spec answers, field by field", () => {
    const { file, body } = newestSpecBody();
    const fromCode = Object.fromEntries(
      Object.entries(WORKER_JOBS).map(([name, job]) => [
        name,
        { plugin: job.plugin, scope: job.scope, kind: job.kind, failureLimit: job.failureLimit, whileOff: job.whileOff },
      ]),
    );
    expect(parseSpec(body), file).toEqual(fromCode);
  });

  it("names each job in lower-case words joined by hyphens, for a bundled plugin, with sound bounds", () => {
    const plugins = new Set<string>(MGM_BUNDLED_PLUGINS.map((plugin) => plugin.name));
    for (const [name, job] of Object.entries(WORKER_JOBS)) {
      expect(name, name).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
      expect(plugins.has(job.plugin), `${name}: plugin ${job.plugin}`).toBe(true);
      expect(Number.isInteger(job.failureLimit) && job.failureLimit > 0, `${name}: failureLimit`).toBe(true);
      expect(job.repeat, name).toBe("safe");
      // pg_cron's syntax: five cron fields, or an interval of 1 to 59 seconds.
      const schedule = job.schedule.trim();
      expect(schedule.split(/\s+/).length === 5 || /^[1-9]\d? seconds$/.test(schedule), `${name}: schedule`).toBe(true);
      // The workers view flags a worker with no recorded run within three of
      // its schedule's intervals (RFC #398 § 4.8), read from this schedule.
      expect(scheduleIntervalSeconds(schedule), `${name}: the workers view cannot read the schedule's interval`).not.toBeNull();
      const bound = job.kind === "database" ? job.statementTimeout : job.timeBound;
      expect(bound, `${name}: time bound`).toMatch(/^[1-9]\d*s$/);
      if (job.kind === "database") expect(job.function, name).toMatch(/^fn_worker_[a-z0-9_]+$/);
      else expect(job.route, name).toBe(`/api/workers/${name}`);
    }
  });
});
