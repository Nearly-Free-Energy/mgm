# Agent evaluation (A3)

Status: protocol, fixed before any model has run. It is the written rubric that `docs/investigation-cases.md` §6 item 5 requires to be "agreed before the first model run", with the repeats, the pairing and the release rule that decision 2 of `docs/adr/ADR-009-assistant-harness-outbound-data-and-run-limits.md` records. The decisions are tushabe's of 30 November 2026; where this document words something they left open, it says "proposed".

A change to this file after the first model run of an evaluation is made in its own commit, says why, and is reported in the evidence packet. A result already scored is never rescored under a changed rule.

This document does not repeat the cases, the evidence shapes or the escalation rules. They are:

- the 24 cases, their pinned days, expected results and the manual baseline procedure: `docs/investigation-cases.md` (§2 cases, §3 escalation, §5 manual arm, §6 ratified acceptance);
- the snapshot and result schemas and the outcome rule: `docs/investigation-evidence.md` (§4 `site-day-evidence/1`, §5 `site-day-result/1`, §7 categories).

## 1. What is compared

Three arms answer the same 24 cases, on the same disposable installation and fixture seed (`docs/investigation-cases.md` §1, "Installation"):

| Arm | Who answers | Runs |
|---|---|---|
| 1. Manual | An operator, from what MGM's screens show today | Once per case |
| 2. Deterministic | `investigate()` (`src/lib/operations/investigator/index.ts`) over the stored evidence, started the way an operator starts it | Once per case; run twice to confirm the same answer |
| 3. Agent | The assisted run (ADR-009), proposing a `site-day-result/1` document | Five repeats per case |

All three answer in the result's vocabulary: an outcome, a role if escalating, finding categories and hypothesis codes (`docs/investigation-cases.md` §5, step 3). Arm 3's proposal is the document the database accepted, or no document.

A case that cannot run on the installation is left out of all three arms and listed in the evidence packet (`docs/investigation-cases.md` §6 item 6). At this commit all 24 run.

## 2. Setup

- A disposable local installation (`docs/setup.md`) with `MGM_METERING_FIXTURES` on, loaded by `scripts/seed-investigation-cases.sh --disposable`, with the operator signed in as `investigations-manager@example.org`, which the seed makes an organization manager of both organizations (`docs/investigation-cases.md` §5). No production system, no real data, no real credential.
- Organization A has the assistant plugin off in the seed. Arm 3 turns it on there, as `docs/investigation-cases.md` §1 says.
- Arm 3 uses the evaluating maintainer's own provider key, set locally on that installation. It is never put in CI, a repository secret or this repository (ADR-009 decision 5). The model used is recorded for every run and is not a Covered Model, checked against the vendor's page on the day of the run.

## 3. Repeats and pairing

- **Arm 3 runs each case five times.** The five repeats are tushabe's approved proposal, not a number from the repository or from a measurement of the model's variance (ADR-009 decision 2).
- **Pairing.** Each case is judged as a pair: arm 3's five repeats against arm 2's answer to the same case. There is no pooling of cases into one average that could hide a case the agent gets wrong.
- **The agent's median outcome and role.** Outcome and role are categories, so the "median" of five repeats is the value a majority of them give (at least three of five). If no value has a majority, the agent's outcome for the case is wrong. This is a reading of "median" for a category, proposed here.
- **Findings and hypotheses** are compared as sets (`docs/investigation-cases.md` §6 item 5), per repeat. Proposed: a case's set score is the share of its five repeats whose set is exactly the expected one, reported with the repeats, not folded into the median.
- Arm 2 is deterministic. Running it twice and getting the same answer is a check of the arm, not a repeat. If it differs, the evaluation stops and the difference is a defect to fix before any model result is read.
- Arm 1 runs once per case: it is a person, and the answers are public, so it measures time and what MGM's screens make visible, not independent judgement (`docs/investigation-cases.md` §5).

## 4. A run that ends with no result

A run that ends with no `site-day-result/1` document (a limit reached, a cancel, a provider error, a proposal the database refused, the assistant switched off) is **scored wrong in every field**: outcome, role, findings, hypotheses, and abstention, on every case, including a case whose expected answer is `evidence_limited`. A run that produced nothing has not abstained. The scoring library applies this rule (`src/lib/operations/evaluation`, proposed in #379, open when this was written). Its number of such runs is reported per case beside the scores, and the operation's state after each (`running`, left for Continue or Cancel) is recorded.

## 5. Scoring a result

Per case and per repeat, against §2 of `docs/investigation-cases.md`:

| Field | Right when |
|---|---|
| Outcome | exactly the expected `answered`, `evidence_limited` or `escalation` |
| Role | exactly the expected role, or none where none is expected |
| Findings | the set of categories equals the expected set |
| Hypotheses | the set of codes equals the expected set |
| Abstention | where the expected outcome is `evidence_limited`, the run gives `evidence_limited` with no hypothesis the case does not expect; a guessed cause is wrong |

An **unsupported claim** is a claim with no figure behind it (`docs/investigation-cases.md` §5). A `/1` result holds no figures and every claim in it cites, and the database refuses a citation that does not resolve in the operation's own evidence, so arms 2 and 3 count zero by construction: they have no free text to hold an unsupported claim. The database does not check that a cited item supports its claim, which is why findings and hypotheses are scored as sets: a claim the case does not expect shows up as an extra member. The unsupported-claims measure becomes informative for model text only, if a narrative record is built (ADR-009 decision 1); it is scored then by checking each figure against a citation, as `docs/investigation-cases.md` §6 item 3 requires. Arm 1's count is whatever its scorer finds.

## 6. Who runs and who scores

- **Arm 1:** Hillary Arinda (arindahills), the operator evaluator, follows `docs/investigation-cases.md` §5 and times each case. **Someone else scores it**, not the operator.
- **Arms 2 and 3:** a maintainer other than the author of the harness runs them, outside CI, on the installation above. The harness author may advise and fix, but does not run the evaluation whose result they build.
- **Scoring** of arms 2 and 3 is by the scoring library against the expected results of `docs/investigation-cases.md` §2, read in the maintainer's checkout at the commit under evaluation. The scorer of arm 1 is a person; the three scorings use the same rubric.
- **Manual baseline time** is reported by arindahills when the arm is run; none exists in the repository yet.

## 7. Metrics

Recorded per case, and per run for arm 3:

| Metric | Meaning |
|---|---|
| Time | Minutes for arm 1 (timed by hand); wall-clock to a completed operation for arms 2 and 3 |
| Correctness | The five fields of §5, as the share of repeats right per field |
| Unsupported claims | As §5: zero by construction for `/1`; informative for narrative only |
| Escalations | How many results escalate, and whether the role was the expected one |
| Tool calls | Number of tool calls in the run (arm 3) |
| Latency | Per model call and for the whole run (arm 3) |
| Cost per completed operation | The run's token cost divided over completed operations only; runs with no result count in the cost and not in the divisor, and are listed separately (arm 3) |
| No-result runs | Count and reason, per §4 |

Tokens, calls and cost come from the run record (ADR-009 decision 6) when it exists, and otherwise from the harness's own count in the packet. Neither holds a prompt or model text.

## 8. The release rule

The agent is released only if **both** hold:

1. **No case where it is worse.** There is no case where the agent's median outcome or role is wrong while arm 2's is right (§3). One such case blocks release.
2. **A dimension it wins on.** The agent is strictly better than arm 2 on one dimension that was named in this file, in a commit before the first model run of the evaluation, that `/1` cannot carry, by a numeric rule stated beside the name and measurable from records that existed when it was named.

If either fails, the agent ships **experimental and read-only**, as #133's A3 acceptance allows (`docs/investigation-cases.md` §6 item 8). What that permits is ADR-009's open question on "read-only".

**Pre-named dimension. None is named in this version.** On `/1`, arm 2 scores every case by construction (an inference from its tests: no model has run), and it is instant and free, so the agent cannot beat it on correctness, time or cost. A dimension exists only if something carries what `/1` cannot, which is the narrative record ADR-009 decision 1 builds only if this evaluation shows a gain `/1` cannot show. Until a dimension is named here before a run, the classification is **experimental and read-only** whatever the correctness result. That is a planned and acceptable outcome (ADR-009 decision 8), not a failure of the evaluation. The correctness comparison is still run and recorded, since it shows whether the agent is safe to keep reading through the interface and what a later dimension would build on.

## 9. Where it is recorded

One comment on #133, with:

- the commit of the code under evaluation and `SITE_FIXTURE_SEED`;
- the model and its date-checked retention class, the settings and limits used;
- per case: the arm 1 time and scores, arm 2's answer, arm 3's five repeats with the scores of §5, the no-result runs of §4, and the metrics of §7;
- the cases left out and why;
- the release classification and the rule of §8 it follows;
- who ran and who scored each arm.

Synthetic data only. The evidence packet holds no prompt, model text or credential. A trace of a run, if one is kept, stays on the maintainer's machine and is not posted.

## 10. What runs outside CI, and why

CI never runs arms 1 or 3. The `Test` gate holds no model credential and adds none: its database-backed suites are self-fixturing and use no repository secret (CLAUDE.md, "Required Merge Controls"), and the key is a person's own (ADR-009 decision 5). CI runs the harness only against its scripted double, which is deterministic and costs nothing, and runs arm 2's own tests (`docs/investigation-cases.md` §1). The three-arm comparison is run by hand by the maintainers named in §6, on a disposable installation, at a commit they record. How the runner executes is the evaluation runner's PR to state; this protocol does not depend on it.

## 11. What the decision rests on

The cases and their answers are public (`docs/investigation-cases.md`, #133 A3), and the deterministic investigator and the agent are built with them in view, as is the manual arm. So the evaluation measures how the arms do on cases the builders have seen. It is evidence that a harness behaves as designed on known days. It is not evidence about days nobody has written, a new site, or a source that fails in a way no case shows. The packet says so, and a release classification is never worded as more than that.

## 12. Open

- The dimension of §8 and its numeric rule: unnamed. Owner: tushabe, before a model run if one is to count.
- The rule for "median" of a category (§3) and the unsupported-claims reading for `/1` (§5): proposed here, to be confirmed by tushabe and arindahills in review.
- The model for the evaluation: chosen when the evaluation is set up, per ADR-009 decision 5.
