/**
 * The evidence packet of the three-arm comparison (docs/agent-evaluation.md
 * § 9), rendered as Markdown for one comment on #133, from the run records
 * alone and the runner's log of what was not a run.
 *
 * What it computes, each rule of the protocol in one place:
 * - each run scored against § 2 by `score` (§ 5), a run with no result wrong
 *   in every field (§ 4);
 * - arm 2 scored on its first run; its second is the check of § 3, reported
 *   as agreement, not as a repeat;
 * - arm 3's majority outcome and role over its repeats, at least
 *   floor(repeats / 2) + 1 of the repeats asked for, so a case with runs
 *   missing needs the same count (§ 3), and its per-field share of repeats
 *   right, never pooled across cases;
 * - the measures of § 7 and the no-result runs of § 4 by case;
 * - the release rule of § 8: no case where arm 3's majority outcome or role
 *   is wrong while arm 2's is right, and a named dimension, of which § 8
 *   names none, so the classification is experimental and read-only. If § 8
 *   comes to name a dimension, this is where its rule is applied.
 *
 * What it does not hold: a prompt, model text, a credential, a person's name,
 * an operation or evidence id, or any free text. Every string it prints is a
 * code from a closed list, a case key, a record's identifier token, a number
 * or this module's own words; the settings the maintainer states (the model's
 * retention class, the limits, who ran and scored) are left as places to fill
 * in by hand.
 *
 * Pure: no file, clock, network or model.
 */
import type { CaseExpectation, CaseKey } from "./expectations";
import { answerOfRecord, type EvaluationArm, type RunRecord, type StopReason } from "./run-record";
import { score, type CaseScore } from "./score";

/** A step refused before the first model call (§ 3): not a run, never scored, listed. */
export type SetupRefusal = { arm: EvaluationArm; case: CaseKey; repeat: number; code: string };

/** A plugin the runner switched for the evaluation (§ 2's seed-state changes). */
export type SettingChange = { organization: string; plugin: string; enabled: boolean };

export type PacketInput = {
  /** Every record of the evaluation, of every arm. */
  records: readonly RunRecord[];
  expectations: Readonly<Record<string, CaseExpectation>>;
  /** The cases evaluated, in order; the rest of the 24 are listed as left out. */
  cases: readonly CaseKey[];
  /** Why each left-out case is out, as a code (`pending`, `not_selected`). */
  leftOut: readonly { case: CaseKey; reason: string }[];
  /** How many repeats arm 3 asks for per case: 5 (§ 3). */
  agentRepeats: number;
  setupRefusals: readonly SetupRefusal[];
  changes: readonly SettingChange[];
  /** When each invocation of the runner began, as ISO times (§ 3's passes). */
  passes: readonly string[];
};

const NO_RESULT = "no result";
const code = (value: string) => `\`${value}\``;
const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const seconds = (ms: number | null) => (ms === null ? "–" : (ms / 1000).toFixed(1));
const distinct = <T>(values: readonly T[]) => [...new Set(values)];
const table = (head: readonly string[], rows: readonly (readonly string[])[]) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

const expectedText = (e: CaseExpectation) => (e.escalateTo ? `${code(e.outcome)} ${code(e.escalateTo)}` : code(e.outcome));

/** The fields a score gets wrong, in the rubric's order, abstention last. */
function wrongFields(s: CaseScore): string[] {
  const wrong: string[] = (["outcome", "role", "findings", "hypotheses"] as const).filter((f) => !s[f].correct);
  if (!s.abstention.correct) wrong.push("abstention");
  return wrong;
}

/** One run's verdict: right, or the fields it got wrong, or why it had no result. */
function verdict(record: RunRecord | undefined, s: CaseScore | undefined): string {
  if (!record || !s) return "not run";
  if (record.outcome === null) return `${NO_RESULT} (${code(record.stopReason)})`;
  const wrong = wrongFields(s);
  return wrong.length === 0 ? "right" : `wrong: ${wrong.join(", ")}`;
}

/** The value at least `needed` of `values` share, if any. */
function majority(values: readonly string[], needed: number): { value: string | null; count: number } {
  let best: { value: string | null; count: number } = { value: null, count: 0 };
  for (const value of distinct(values)) {
    const count = values.filter((v) => v === value).length;
    if (count > best.count) best = { value, count };
  }
  return best.count >= needed ? best : { value: null, count: best.count };
}

type AgentCase = {
  runs: RunRecord[];
  scores: CaseScore[];
  outcome: { value: string | null; count: number; right: boolean };
  role: { value: string | null; count: number; right: boolean };
};

function agentCase(runs: RunRecord[], expectation: CaseExpectation, key: CaseKey, needed: number, expectations: PacketInput["expectations"]): AgentCase {
  const scores = runs.map((r) => score(answerOfRecord(r), key, expectations));
  const outcomes = runs.map((r) => r.outcome ?? NO_RESULT);
  const roles = runs.map((r) => (r.outcome === null ? NO_RESULT : (r.role ?? "none")));
  const outcome = majority(outcomes, needed);
  const role = majority(roles, needed);
  return {
    runs,
    scores,
    outcome: { ...outcome, right: outcome.value === expectation.outcome },
    role: { ...role, right: role.value === (expectation.escalateTo ?? "none") },
  };
}

const share = (scores: readonly CaseScore[], right: (s: CaseScore) => boolean, of: number) => `${scores.filter(right).length}/${of}`;
const majorityText = (m: AgentCase["outcome"], runs: number, of: number) =>
  runs === 0
    ? "not run"
    : m.value === null
      ? `no majority (${m.count}/${of}), wrong`
      : `${m.value === NO_RESULT || m.value === "none" ? m.value : code(m.value)} (${m.count}/${of}), ${m.right ? "right" : "wrong"}`;

/** The packet, as Markdown. */
export function renderPacket(input: PacketInput): string {
  const { records, expectations, cases, agentRepeats } = input;
  const needed = Math.floor(agentRepeats / 2) + 1;
  const of = (arm: EvaluationArm, key: CaseKey) =>
    records.filter((r) => r.arm === arm && r.case === key).sort((a, b) => a.repeat - b.repeat);
  const scored = (r: RunRecord | undefined) => (r ? score(answerOfRecord(r), r.case, expectations) : undefined);

  const agent = new Map(cases.map((key) => [key, agentCase(of("agent", key), expectations[key], key, needed, expectations)]));
  const agentRecords = records.filter((r) => r.arm === "agent");
  const out: string[] = [];

  // Header.
  const commits = distinct(records.map((r) => r.commit));
  const seeds = distinct(records.map((r) => r.seed));
  const models = distinct(agentRecords.map((r) => `${code(r.model ?? "")}, configuration ${code(r.configVersion ?? "")}`));
  out.push("## A3 evaluation packet", "");
  out.push(
    "Synthetic data only. Rendered from the run records (`evaluation-run/1`) and the runner's log, so it holds no prompt, model text, credential, tenant or device name. Protocol: `docs/agent-evaluation.md`.",
    ""
  );
  out.push(`- **Commit under evaluation:** ${commits.length ? commits.map(code).join(", ") : "none"}${commits.length > 1 ? " (more than one: the records do not come from one evaluation)" : ""}`);
  out.push(`- **\`SITE_FIXTURE_SEED\`:** ${seeds.length ? seeds.map(code).join(", ") : "none"}`);
  out.push(`- **Model (arm 3):** ${models.length ? models.join("; ") : "arm 3 has not run"}`);
  out.push("- **The model's retention class, and the date it was checked on the vendor's page:** _to fill in_");
  out.push("- **Settings and limits used** (per-run limits, the run cap and its value): _to fill in_");
  const days = distinct(input.passes.map((at) => at.slice(0, 10))).sort();
  out.push(`- **Passes of the runner (§ 3):** ${input.passes.length}${days.length ? `, on ${days.join(", ")} (UTC)` : ""}`);
  out.push(
    `- **Settings the runner changed for the evaluation (§ 2):** ${
      input.changes.length
        ? distinct(input.changes.map((c) => JSON.stringify(c)))
            .map((c) => JSON.parse(c) as SettingChange)
            .map((c) => `${code(c.plugin)} turned ${c.enabled ? "on" : "off"} in organization ${code(c.organization)}`).join("; ")
        : "none"
    }`
  );
  out.push("- **Who ran and who scored each arm:** _to fill in_");
  out.push("");

  // Correctness.
  out.push("### Correctness by case (§ 5)", "");
  out.push(
    `Arm 1 and arm 2 are one run each. Arm 3 is ${agentRepeats} repeats: its outcome and role are the value at least ${needed} of ${agentRepeats} repeats give, and findings, hypotheses and abstention are the repeats right of ${agentRepeats}. A run with no result is wrong in every field (§ 4).`,
    ""
  );
  out.push(
    table(
      ["Case", "Expected", "Arm 1", "Arm 2", "Arm 3 outcome", "Arm 3 role", "Arm 3 findings", "Arm 3 hypotheses", "Arm 3 abstention"],
      cases.map((key) => {
        const a = agent.get(key)!;
        const manual = of("manual", key)[0];
        const deterministic = of("deterministic", key)[0];
        const ran = a.runs.length > 0;
        return [
          key,
          expectedText(expectations[key]),
          verdict(manual, scored(manual)),
          verdict(deterministic, scored(deterministic)),
          majorityText(a.outcome, a.runs.length, agentRepeats),
          majorityText(a.role, a.runs.length, agentRepeats),
          ran ? share(a.scores, (s) => s.findings.correct, agentRepeats) : "not run",
          ran ? share(a.scores, (s) => s.hypotheses.correct, agentRepeats) : "not run",
          ran ? share(a.scores, (s) => s.abstention.correct, agentRepeats) : "not run",
        ];
      })
    ),
    ""
  );

  // Arm 2's check.
  const checked = cases.filter((key) => of("deterministic", key).length >= 2);
  const same = checked.filter((key) => {
    const [first, second] = of("deterministic", key);
    return JSON.stringify(answerOfRecord(first)) === JSON.stringify(answerOfRecord(second));
  });
  out.push(
    checked.length === 0
      ? "**Arm 2's check (§ 3):** arm 2 has not run twice."
      : `**Arm 2's check (§ 3):** its second run gave the same outcome, role, findings and hypotheses as its first on ${same.length} of ${checked.length} cases${
          same.length === checked.length ? "." : `; it differed on ${checked.filter((k) => !same.includes(k)).join(", ")}, which is a defect to fix before any model result is read.`
        } The runner also compares the two stored results' citations, and stops before arm 3 if they differ.`,
    ""
  );

  // Totals.
  const totals = (arm: EvaluationArm, pick: (key: CaseKey) => RunRecord[]) => {
    const scores = cases.flatMap((key) => pick(key).map((r) => score(answerOfRecord(r), key, expectations)));
    const right = (f: (s: CaseScore) => boolean) => `${scores.filter(f).length}`;
    return [
      arm,
      `${scores.length}`,
      right((s) => s.correct),
      right((s) => s.outcome.correct),
      right((s) => s.role.correct),
      right((s) => s.findings.correct),
      right((s) => s.hypotheses.correct),
      right((s) => s.abstention.correct),
      `${scores.filter((s) => s.outcome.actual === "escalation").length}, ${scores.filter((s) => s.outcome.actual === "escalation" && s.role.correct).length}`,
    ];
  };
  out.push("### Runs right, by arm", "");
  out.push(
    table(
      ["Arm", "Runs scored", "All fields", "Outcome", "Role", "Findings", "Hypotheses", "Abstention", "Escalated, of them with the expected role"],
      [
        totals("manual", (key) => of("manual", key).slice(0, 1)),
        totals("deterministic", (key) => of("deterministic", key).slice(0, 1)),
        totals("agent", (key) => of("agent", key)),
      ]
    ),
    ""
  );

  const known = (rs: readonly RunRecord[], pick: (r: RunRecord) => number | null) => rs.map(pick).filter((v): v is number => v !== null);
  const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
  const unknownText = (rs: readonly RunRecord[], pick: (r: RunRecord) => number | null) => {
    const unknown = rs.length - known(rs, pick).length;
    return unknown ? ` (${unknown} unknown)` : "";
  };
  const sumText = (rs: readonly RunRecord[], pick: (r: RunRecord) => number | null) => `${sum(known(rs, pick))}${unknownText(rs, pick)}`;

  // Arms 1 and 2's measures.
  out.push("### Arms 1 and 2's measures by case (§ 7)", "");
  out.push(
    table(
      ["Case", "Arm 1 minutes", "Arm 1 unsupported claims (the scorer's)", "Arm 2 time (s)"],
      cases.map((key) => {
        const manual = of("manual", key)[0];
        const deterministic = of("deterministic", key)[0];
        return [key, manual ? `${manual.minutes}` : "not run", manual ? `${manual.unsupportedClaims}` : "not run", deterministic ? seconds(deterministic.latencyMs) : "not run"];
      })
    ),
    ""
  );

  // Arm 3's measures.
  out.push("### Arm 3's measures by case (§ 7)", "");
  out.push(
    table(
      ["Case", "Runs", "With a result", "Median time (s)", "Median tool calls", "Tokens in", "Tokens out", "Cost (µUSD)", "Unsupported claims"],
      cases.map((key) => {
        const rs = agent.get(key)!.runs;
        const toolCalls = median(known(rs, (r) => r.toolCalls));
        return [
          key,
          `${rs.length}/${agentRepeats}`,
          `${rs.filter((r) => r.outcome !== null).length}`,
          `${seconds(median(known(rs, (r) => r.latencyMs)))}${unknownText(rs, (r) => r.latencyMs)}`,
          `${toolCalls === null ? "–" : toolCalls}${unknownText(rs, (r) => r.toolCalls)}`,
          sumText(rs, (r) => r.tokensIn),
          sumText(rs, (r) => r.tokensOut),
          sumText(rs, (r) => r.costMicroUsd),
          `${sum(rs.filter((r) => r.outcome !== null).map((r) => r.unsupportedClaims))}`,
        ];
      })
    ),
    ""
  );
  const completed = agentRecords.filter((r) => r.outcome !== null).length;
  const cost = sum(known(agentRecords, (r) => r.costMicroUsd));
  const costUnknown = agentRecords.length - known(agentRecords, (r) => r.costMicroUsd).length;
  out.push(
    `- **Cost per completed operation:** ${
      completed
        ? `${Math.round(cost / completed)} µUSD (${cost} µUSD over ${agentRecords.length} runs${
            costUnknown ? `, ${costUnknown} of them with their cost unknown and left out, so this is a lower bound` : ""
          }, divided by the ${completed} with a result)`
        : "none completed"
    }.`,
    "- **Time** is wall-clock from the start request to the run's last answer, measured by the runner; arm 2's is its start alone. **Latency per model call** is unmeasured: the run record holds the run's total only.",
    "- **Unsupported claims** are citation support (§ 5): claims arm 3 shares with arm 2 whose citations miss an item arm 2 cites. A claim arm 2 does not make is not counted here; it is an extra member of the set above.",
    ""
  );

  // No-result runs.
  const noResult = agentRecords.filter((r) => r.outcome === null && cases.includes(r.case));
  out.push("### Runs with no result (§ 4)", "");
  out.push(
    noResult.length
      ? table(
          ["Case", "Repeat", "Stop reason"],
          noResult.sort((a, b) => (a.case === b.case ? a.repeat - b.repeat : a.case < b.case ? -1 : 1)).map((r) => [r.case, `${r.repeat}`, code(r.stopReason)])
        )
      : "None.",
    ""
  );
  const reasons = distinct(noResult.map((r) => r.stopReason)).sort() as StopReason[];
  if (reasons.length) {
    out.push(`By reason: ${reasons.map((reason) => `${code(reason)} ${noResult.filter((r) => r.stopReason === reason).length}`).join(", ")}.`, "");
  }

  // Setup refusals.
  out.push("### Refused before the first model call (§ 3): not runs", "");
  out.push(
    input.setupRefusals.length
      ? table(
          ["Case", "Arm", "Repeat", "Code"],
          input.setupRefusals.map((s) => [s.case, s.arm, `${s.repeat}`, code(s.code)])
        )
      : "None.",
    ""
  );

  // Left out.
  out.push("### Cases left out", "");
  out.push(input.leftOut.length ? input.leftOut.map((l) => `- ${l.case}: ${code(l.reason)}`).join("\n") : `None: all ${cases.length} cases ran.`, "");

  // Release rule.
  out.push("### Release rule (§ 8)", "");
  if (agentRecords.length === 0) {
    out.push("Not classified: arm 3 has not run.", "");
  } else {
    const worse = cases.filter((key) => {
      const a = agent.get(key)!;
      const d = scored(of("deterministic", key)[0]);
      if (!d) return false;
      return (!a.outcome.right && d.outcome.correct) || (!a.role.right && d.role.correct);
    });
    const incomplete = cases.filter((key) => agent.get(key)!.runs.length < agentRepeats);
    out.push(
      `1. **No case where arm 3 is worse:** ${worse.length ? `fails, on ${worse.join(", ")}` : "holds"}${incomplete.length ? `, with ${incomplete.length} case${incomplete.length > 1 ? "s" : ""} short of ${agentRepeats} runs (${incomplete.join(", ")})` : ""}.`,
      "2. **A dimension arm 3 wins on:** none is named in `docs/agent-evaluation.md` § 8, so this rule fails.",
      "",
      "**Classification: experimental and read-only** (§ 8), whatever the correctness result.",
      ""
    );
  }

  // What it rests on.
  out.push("### What this rests on (§ 11)", "");
  out.push(
    "The cases and their answers are public, and the deterministic investigator, the harness and the manual arm were all built or run with them in view. This packet is evidence that the harness behaves as designed on known days, not evidence about days nobody has written, a new site, or a source that fails in a way no case shows."
  );
  return `${out.join("\n")}\n`;
}
