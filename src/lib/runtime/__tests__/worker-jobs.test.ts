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

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

interface SpecEntry {
  plugin: string;
  scope: string;
  kind: string;
  failureLimit: number;
  whileOff: string;
}

/** The body of the newest migration's `CREATE OR REPLACE FUNCTION public.fn_worker_job_spec`. */
function newestSpecBody(): { file: string; body: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const start = /CREATE OR REPLACE FUNCTION\s+(?:public\.)?fn_worker_job_spec\s*\(/.exec(sql);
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
 * The jobs a body of fn_worker_job_spec answers for. Throws when it holds a
 * WHEN this parser cannot read, so a new shape cannot pass as "no jobs".
 */
function parseSpec(body: string): Record<string, SpecEntry> {
  const code = body.replace(/--[^\n]*/g, "");
  const whens = code.match(/\bWHEN\b/g)?.length ?? 0;
  const entries: Record<string, SpecEntry> = {};
  for (const m of code.matchAll(ENTRY)) {
    if (m[1] in entries) throw new Error(`fn_worker_job_spec answers for ${m[1]} twice`);
    entries[m[1]] = { plugin: m[2], scope: m[3], kind: m[4], failureLimit: Number(m[5]), whileOff: m[6] };
  }
  if (Object.keys(entries).length !== whens) {
    throw new Error(`fn_worker_job_spec has ${whens} WHEN but ${Object.keys(entries).length} could be read`);
  }
  if (whens > 0 && !/\bCASE\s+_job\b/.test(code)) {
    throw new Error("fn_worker_job_spec's WHENs are not in a CASE _job");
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

  it("refuses a WHEN it cannot read", () => {
    expect(() => parseSpec(`CASE _job WHEN 'a' THEN plugin := 'x'; ELSE NULL; END CASE;`)).toThrow(/1 WHEN but 0/);
  });

  it("refuses a job named twice", () => {
    const when = `WHEN 'a' THEN plugin := 'p'; scope := 'org'; kind := 'database'; failure_limit := 1; while_off := 'skip';`;
    expect(() => parseSpec(`CASE _job ${when} ${when} ELSE NULL; END CASE;`)).toThrow(/twice/);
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
      const bound = job.kind === "database" ? job.statementTimeout : job.timeBound;
      expect(bound, `${name}: time bound`).toMatch(/^[1-9]\d*s$/);
      if (job.kind === "database") expect(job.function, name).toMatch(/^fn_worker_[a-z0-9_]+$/);
      else expect(job.route, name).toBe(`/api/workers/${name}`);
    }
  });
});
