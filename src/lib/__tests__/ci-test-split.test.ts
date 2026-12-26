import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import config from "../../../vitest.config";

// The test workflow (.github/workflows/test.yml) runs the vitest projects in
// two jobs: `Database tests` runs `npm run test:rls`, in shards (each check
// `Database tests k/N` runs `npm run test:rls -- --shard=k/N`), and `Test`
// runs `npm run test:except-rls`. A project neither script selects would run in
// no job, with nothing to say so, and one both select would run twice. This
// reads the two scripts' --project filters as vitest reads them (a name
// includes that project, `!name` excludes it, no filter or only exclusions
// means every other project) and checks that together they select every
// project in vitest.config.ts exactly once, and that each job runs its
// script. Wildcards are refused rather than modelled: if a script needs one,
// teach `selects` vitest's wildcard rule first.
const root = path.resolve(__dirname, "../../..");

const JOBS = [
  { job: "Test", script: "test:except-rls" },
  { job: "Database tests ${{ matrix.shard }}/2", script: "test:rls" },
] as const;

/** The one sharded job: its matrix must list shards 1 to N for the N its name and command use. */
const SHARDED = { job: "Database tests ${{ matrix.shard }}/2", script: "test:rls", total: 2 } as const;

function projectNames(): string[] {
  const projects = config.test?.projects ?? [];
  return projects.map((project) => {
    if (typeof project !== "object" || project === null || !("test" in project)) {
      throw new Error("vitest.config.ts: every project is expected to be an inline object");
    }
    const name = (project as { test?: { name?: unknown } }).test?.name;
    if (typeof name !== "string") throw new Error("vitest.config.ts: a project has no name");
    return name;
  });
}

function scripts(): Record<string, string> {
  return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
}

/** The --project filters a script passes, in either `--project x` or `--project=x` form. */
function projectFilters(command: string): string[] {
  const words = command.trim().split(/\s+/);
  expect(words.slice(0, 2), `"${command}" runs vitest run`).toEqual(["vitest", "run"]);
  const filters: string[] = [];
  words.forEach((word, i) => {
    if (word === "--project") filters.push(words[i + 1] ?? "");
    else if (word.startsWith("--project=")) filters.push(word.slice("--project=".length));
  });
  return filters;
}

function selects(filters: string[], name: string): boolean {
  const include = filters.filter((f) => !f.startsWith("!"));
  const exclude = filters.filter((f) => f.startsWith("!")).map((f) => f.slice(1));
  return (include.length === 0 || include.includes(name)) && !exclude.includes(name);
}

/** The text of each job in the workflow, keyed by its `name:`. */
function workflowJobs(): Map<string, string> {
  const text = readFileSync(path.join(root, ".github/workflows/test.yml"), "utf8");
  const jobsAt = text.search(/^jobs:\s*$/m);
  expect(jobsAt, "test.yml has a jobs: key").toBeGreaterThanOrEqual(0);
  const blocks = text.slice(jobsAt).split(/^ {2}(?=[A-Za-z0-9_-]+:\s*$)/m).slice(1);
  const jobs = new Map<string, string>();
  for (const block of blocks) {
    const name = block.match(/^ {4}name:\s*(.+?)\s*$/m)?.[1];
    if (name) jobs.set(name.replace(/^['"]|['"]$/g, ""), block);
  }
  return jobs;
}

describe("the test workflow runs every vitest project once", () => {
  const names = projectNames();
  const all = scripts();

  it("finds the projects", () => {
    expect(names).toContain("rls");
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(JOBS)("$script filters by plain project names that exist", ({ script }) => {
    const command = all[script];
    expect(command, `package.json has a "${script}" script`).toBeTypeOf("string");
    const filters = projectFilters(command);
    expect(filters.length).toBeGreaterThan(0);
    for (const filter of filters) {
      expect(filter, "a filter is a project name or !name, without wildcards").toMatch(/^!?[\w-]+$/);
      expect(names).toContain(filter.replace(/^!/, ""));
    }
  });

  it.each(projectNames())("project %s is run by exactly one job", (name) => {
    const by = JOBS.filter(({ script }) => selects(projectFilters(all[script]), name));
    expect(by.map(({ job }) => job)).toHaveLength(1);
  });

  it.each(JOBS)("job $job runs npm run $script", ({ job, script }) => {
    const block = workflowJobs().get(job);
    expect(block, `test.yml has a job named ${job}`).toBeDefined();
    const run = script.replace(":", "\\:");
    const shard = job === SHARDED.job ? ` -- --shard=\\$\\{\\{ matrix\\.shard \\}\\}/${SHARDED.total}` : "";
    expect(block).toMatch(new RegExp(`^\\s+npm run ${run}${shard}\\s*$`, "m"));
  });

  // A shard left out of the matrix would leave its files run by no job, with
  // every check green; a shard listed twice would run its files twice.
  it("the sharded job's matrix lists shards 1 to N, and its name and command use that N", () => {
    const block = workflowJobs().get(SHARDED.job);
    expect(block, `test.yml has a job named ${SHARDED.job}`).toBeDefined();
    const listed = block!.match(/^ {8}shard:\s*\[([^\]]*)\]\s*$/m)?.[1];
    expect(listed, "the job's matrix lists its shards on one line").toBeDefined();
    const shards = listed!.split(",").map((n) => Number(n.trim()));
    expect(shards).toEqual(Array.from({ length: SHARDED.total }, (_, i) => i + 1));
    expect(SHARDED.job.endsWith(`/${SHARDED.total}`)).toBe(true);
    expect(block).toMatch(/^ {6}fail-fast:\s*false\s*$/m);
  });

  // A whole-suite `npm test` or `vitest run` in either job would run every
  // project there again. `npm test -- <file>` (the fresh-install key check)
  // runs one named file and is allowed.
  it("runs no whole-suite npm test or vitest run in the workflow", () => {
    for (const [job, block] of workflowJobs()) {
      for (const line of block.split("\n")) {
        const command = line.trim();
        if (command.startsWith("#")) continue;
        expect(command, `${job}: ${command}`).not.toMatch(/^(npm test|npx vitest run|vitest run)\s*$/);
        if (/^npm test\b/.test(command)) {
          expect(command, `${job}: ${command}`).toMatch(/^npm test -- \S+\.test\.tsx?$/);
        }
      }
    }
  });
});
