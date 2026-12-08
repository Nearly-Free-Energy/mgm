/**
 * The evaluation runner of #133 A3 (A3-13), run by a maintainer, never by CI
 * (docs/agent-evaluation.md § 10):
 *
 *   npm run evaluation -- run --disposable --out DIR [--arms deterministic,agent] [--cases C01,C02]
 *                             [--repeats 5] [--app-url http://127.0.0.1:3000] [--cookie-name NAME]
 *   npm run evaluation -- form [--cases C01,C02]                 the manual arm's blank answer form, on stdout
 *   npm run evaluation -- import-manual --form FILE --out DIR    the filled form's records into DIR
 *   npm run evaluation -- packet --out DIR                       DIR/packet.md from DIR's records and log
 *
 * `run` drives arms 2 and 3 on the disposable seeded installation
 * (./installation.ts, ./batch.ts) and renders the packet. Run it again with
 * the same --out to carry on: it skips every run already recorded, so passes
 * split over days by the run cap add up to one evaluation. `run` refuses a
 * checkout with uncommitted changes to the code (tracked or not), so the
 * commit a record names is this checkout's code. It cannot see which code the
 * app at --app-url runs: start the app from this same checkout. The manual
 * arm's records take the evaluation's commit, or the checkout's when the
 * manual arm is imported first.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  CASE_KEYS,
  parseCaseDays,
  parseCaseExpectations,
  readAnswerForm,
  renderAnswerForm,
  renderPacket,
  type CaseKey,
} from "../../src/lib/operations/evaluation/index.ts";
import { runBatch } from "./batch.ts";
import { openInstallation } from "./installation.ts";
import { findEvaluation, openStore, readEvaluation, type Evaluation, type FileStore } from "./store.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CASES_DOC = path.join(REPO_ROOT, "docs/investigation-cases.md");
const SEED_SOURCE = path.join(REPO_ROOT, "src/lib/metering/fixture/site-samples.ts");
export const AGENT_REPEATS = 5;

const USAGE = `Usage:
  npm run evaluation -- run --disposable --out DIR [--arms deterministic,agent] [--cases C01,C02]
                            [--repeats ${AGENT_REPEATS}] [--app-url http://127.0.0.1:3000] [--cookie-name NAME]
  npm run evaluation -- form [--cases C01,C02]
  npm run evaluation -- import-manual --form FILE --out DIR
  npm run evaluation -- packet --out DIR

See docs/agent-evaluation.md § 10. Synthetic data only: run it on a disposable installation.`;

/** SITE_FIXTURE_SEED, read from its source so the runner needs nothing else of the fixture. */
export function fixtureSeed(source: string): string {
  const seed = /export const SITE_FIXTURE_SEED = "([^"]+)";/.exec(source)?.[1];
  if (!seed) throw new Error("SITE_FIXTURE_SEED was not found in src/lib/metering/fixture/site-samples.ts");
  return seed;
}

function git(...args: string[]): string {
  const out = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")} failed`);
  return out.stdout.trim();
}

/**
 * The paths whose code the app, the runner or the seed run, the cases document the runner
 * takes its case days and expected results from, and the protocol the packet cites.
 */
export const CODE_PATHS = [
  "src",
  "scripts",
  "supabase",
  "packages",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "docs/investigation-cases.md",
  "docs/agent-evaluation.md",
];

/** The commit the checkout is at, refusing uncommitted changes to the code or those documents, new files included (ignored ones aside). */
function cleanCommit(): string {
  if (git("status", "--porcelain", "--", ...CODE_PATHS)) {
    throw new Error("the checkout has uncommitted changes to its code or its evaluation documents; commit or discard them, so the records name what ran");
  }
  return git("rev-parse", "HEAD");
}

export function caseList(value: string | undefined): CaseKey[] {
  if (!value) return [...CASE_KEYS];
  const keys = value.split(",").map((k) => k.trim().toUpperCase());
  const unknown = keys.filter((k) => !(CASE_KEYS as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`--cases names no case ${unknown.join(", ")}; the cases are C01 to C24`);
  return CASE_KEYS.filter((k) => keys.includes(k));
}

/** The cases document as committed at the evaluation's commit, so a packet is scored against the expected results the records name, whatever the checkout holds now. */
function casesAt(commit: string): string {
  return git("show", `${commit}:${path.relative(REPO_ROOT, CASES_DOC)}`);
}

function writePacket(store: FileStore, evaluation: Evaluation): string {
  const expectations = parseCaseExpectations(casesAt(evaluation.commit));
  return store.writePacket(
    renderPacket({
      records: store.records(),
      expectations,
      cases: evaluation.cases,
      leftOut: CASE_KEYS.filter((k) => !evaluation.cases.includes(k)).map((k) => ({ case: k, reason: "not_selected" })),
      agentRepeats: evaluation.agentRepeats,
      setupRefusals: store.setupRefusals(),
      changes: store.changes(),
      passes: store.passes(),
    })
  );
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      disposable: { type: "boolean" },
      out: { type: "string" },
      arms: { type: "string" },
      cases: { type: "string" },
      repeats: { type: "string" },
      "app-url": { type: "string" },
      "cookie-name": { type: "string" },
      form: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const say = (line: string) => console.log(line);

  if (command === "form") {
    process.stdout.write(renderAnswerForm(caseList(values.cases)));
    return 0;
  }
  if (!values.out) throw new Error(`${command} needs --out DIR`);
  const out = path.resolve(values.out);

  if (command === "packet") {
    const evaluation = readEvaluation(out);
    say(`packet written to ${writePacket(openStore(out, evaluation), evaluation)}`);
    return 0;
  }

  if (command === "import-manual") {
    if (!values.form) throw new Error("import-manual needs --form FILE");
    const evaluation = findEvaluation(out) ?? { commit: cleanCommit(), seed: fixtureSeed(readFileSync(SEED_SOURCE, "utf8")), agentRepeats: AGENT_REPEATS, cases: [...CASE_KEYS] };
    const reading = readAnswerForm(readFileSync(values.form, "utf8"), { commit: evaluation.commit, seed: evaluation.seed });
    if (reading.problems.length) {
      for (const problem of reading.problems) console.error(problem);
      console.error("Nothing was imported; fix the form and import it again.");
      return 1;
    }
    const store = openStore(out, evaluation);
    for (const record of reading.records) store.write(record);
    say(`${reading.records.length} manual records written${reading.unanswered.length ? `; not answered: ${reading.unanswered.join(", ")}` : ""}`);
    say(`packet written to ${writePacket(store, evaluation)}`);
    return 0;
  }

  if (command !== "run") throw new Error(`unknown command ${command}\n${USAGE}`);
  if (!values.disposable) throw new Error("run needs --disposable: it writes investigations and turns the assistant on, so it runs only on a disposable installation");
  const arms = (values.arms ?? "deterministic,agent").split(",").map((a) => a.trim());
  if (arms.some((a) => a !== "deterministic" && a !== "agent")) throw new Error("--arms takes deterministic, agent or both");
  const agentRepeats = Number(values.repeats ?? AGENT_REPEATS);
  if (!Number.isInteger(agentRepeats) || agentRepeats < 1 || agentRepeats > 100) throw new Error("--repeats is a whole number from 1 to 100");

  const cases = caseList(values.cases);
  const commit = cleanCommit();
  const doc = casesAt(commit);
  const evaluation: Evaluation = { commit, seed: fixtureSeed(readFileSync(SEED_SOURCE, "utf8")), agentRepeats, cases };
  const store = openStore(out, evaluation);
  const installation = await openInstallation({ repoRoot: REPO_ROOT, appUrl: values["app-url"] ?? "http://127.0.0.1:3000", cookieName: values["cookie-name"] });
  const targets = await installation.targets(parseCaseDays(doc), cases);

  const result = await runBatch({
    installation,
    store,
    targets,
    expectations: parseCaseExpectations(doc),
    arms: arms as ("deterministic" | "agent")[],
    agentRepeats,
    commit: evaluation.commit,
    seed: evaluation.seed,
    say,
  });
  say(`packet written to ${writePacket(store, readEvaluation(out))}`);

  if (result.stopped) {
    const why = {
      no_reference: "arm 2 has no stored result for these cases yet; run arm 2 first",
      deterministic_differs: "arm 2's two runs stored different results; that is a defect to fix before any model result is read (§ 3)",
      deterministic_wrong: "arm 2 is not right on every field; check that the app runs with MGM_METERING_FIXTURES on and the seed is loaded",
    }[result.stopped.reason];
    console.error(`Stopped before arm 3: ${why} (${result.stopped.cases.join(", ")}).`);
    return 1;
  }
  for (const cap of result.capped) {
    say(`The run cap refused organization ${cap.organization}'s next run${cap.freesAt ? `; a slot frees at ${cap.freesAt}` : ""}.`);
  }
  if (result.remaining) say(`${result.remaining} arm 3 runs remain. Run the same command again later with the same --out to carry on.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  );
}
