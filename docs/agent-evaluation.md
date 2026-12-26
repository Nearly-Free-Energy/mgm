# Agent evaluation (A3)

Status: protocol, fixed before any model has run. It is the written rubric that `docs/investigation-cases.md` §6 item 5 requires to be "agreed before the first model run", with the repeats, the pairing and the release rule that decision 2 of `docs/adr/ADR-009-assistant-harness-outbound-data-and-run-limits.md` records. The decisions are tushabe's of 30 November 2026. The rules this document words beyond them were proposed here and confirmed by tushabe in a comment on #408 of 4 December 2026 (§12).

The five repeats, the pairing, the blocking rule and the experimental-and-read-only fallback are tushabe's decisions. The other rules here were proposed by this document and confirmed in review; §12 lists them.

A change to this file after the first model run of an evaluation is made in its own commit, says why, and is reported in the evidence packet. A result already scored is never rescored under a changed rule.

This document does not repeat the cases, the evidence shapes or the escalation rules. They are:

- the 24 cases, their pinned days, expected results and the manual baseline procedure: `docs/investigation-cases.md` (§2 cases, §3 escalation, §5 manual arm, §6 ratified acceptance);
- the snapshot and result schemas and the outcome rule: `docs/investigation-evidence.md` (§4 `site-day-evidence/1`, §5 `site-day-result/1`, §7 categories).

## 1. What is compared

Three arms answer the same 24 cases, on the same disposable installation and fixture seed (`docs/investigation-cases.md` §1, "Installation"):

| Arm | Who answers | Runs |
|---|---|---|
| 1. Manual | An operator, from what MGM's screens show today | Once per case |
| 2. Deterministic | `investigate()` (`src/lib/operations/investigator/index.ts`) over the stored evidence, started the way an operator starts it | Once per case, run twice to confirm the same answer |
| 3. Agent | The assisted run (ADR-009), proposing a `site-day-result/1` document | Five repeats per case |

All three answer in the result's vocabulary: an outcome, a role if escalating, finding categories and hypothesis codes (`docs/investigation-cases.md` §5, step 3). Arm 3's proposal is the document the database accepted, or no document.

A case that cannot run on the installation is left out of all three arms and listed in the evidence packet (`docs/investigation-cases.md` §6 item 6). At this commit all 24 run.

## 2. Setup

- A disposable local installation (`docs/setup.md`) with `MGM_METERING_FIXTURES` on, loaded by `scripts/seed-investigation-cases.sh --disposable`, with the operator signed in as `investigations-manager@example.org`, which the seed makes an organization manager of both organizations (`docs/investigation-cases.md` §5). No production system, no real data, no real credential.
- Both organizations have the assistant plugin off in the seed (`docs/investigation-cases.md` §1). Arm 3 turns it on in **both**: in organization A for every case but C14, and in organization B for C14, whose microgrid (0a) is organization B's. Organization B keeps metering off, as C14 needs. ADR-009 decision 5 is one switch (1 December 2026), so there is no separate harness consent to give; each arm 3 run is also started by the evaluating maintainer's own confirmed click on Ask the assistant. Without this, the assistant gate refuses arm 3 on C14 before any model call, and §4 would score that as a wrong run. These are seed-state changes made for arm 3 only, and the packet records them (§9).
- Arm 3 uses the evaluating maintainer's own provider key, set locally on that installation. It is never put in CI, a repository secret or this repository (ADR-009 decision 5). The model used is recorded for every run and is not a Covered Model, checked against the vendor's page on the day of the run.
- The model is Claude Sonnet 5.5 (`claude-sonnet-5-5`), chosen by tushabe on 1 December 2026 (ADR-009 decision 5) and the default of `MGM_ANTHROPIC_MODEL`; every run record names it with the request configuration's version and the procedure's version. **Its Covered Model status and the vendor's retention page for it are not verified in this repository**, and are re-checked on the day of the run and at sign-off, with the result recorded in the packet (§9). Each arm 3 run starts from a person's confirmed click on Ask the assistant: the route requires the digest of the step shown, so the evaluating maintainer runs it from the page, or from a terminal that asks for the confirmation, never with a flag that skips it (#411).

## 3. Repeats and pairing

- **Arm 3 runs each case five times.** The five repeats are tushabe's approved proposal, not a number from the repository or from a measurement of the model's variance (ADR-009 decision 2).
- **Pairing.** Each case is judged as a pair: arm 3's five repeats against arm 2's answer to the same case. There is no pooling of cases into one average that could hide a case the agent gets wrong.
- **The agent's median outcome and role.** Outcome and role are categories, so the "median" of five repeats is the value a majority of them give (at least three of five). If no value has a majority, the agent's outcome for the case is wrong.
- **Findings and hypotheses** are compared as sets (`docs/investigation-cases.md` §6 item 5), per repeat. A case's set score is the share of its five repeats whose set is exactly the expected one, reported with the repeats, not folded into the median.
- Arm 2 is deterministic, so running it twice and getting the same answer is a check of the arm, not a repeat. If it differs, the evaluation stops and the difference is a defect to fix before any model result is read.
- **Each repeat is a fresh operation.** Arm 3's five repeats of a case are five new investigations of the same pinned microgrid and date, each started the way an operator starts one, because ADR-009 allows one assisted run per operation and a stopped run leaves its operation `running`. Between repeats, an operation left `running` by a run with no result (§4) is cancelled, after its state is recorded, so that repeats do not accumulate against the database's bound of 10 running operations a microgrid (`operation_running_limit`, `docs/investigation-evidence.md` §6). The runner cancels it for the maintainer, never the harness, and the cancel is not a repeat. It cancels rather than continues: Continue stores the deterministic investigator's result, which would put arm 2's answer on an arm 3 operation.
- **What is a run.** An investigation is a run of arm 3 when it has a run record (`operation_agent_runs`), which the assist route reserves before its first model call. An assist answered with no run record, such as a refusal by the run cap (`agent_run_cap_reached`) or the running bound, the assistant switched off before the run, or a capture that failed, is **not a run**: the runner logs it with its code, the packet lists it, it is never scored as a no-result run and never dropped, and the next invocation tries it again. A run stopped after its reservation is a run and is scored by §4. A run is never run again: from before its assist until its record is written, the runner keeps it as pending, so a run it could not finish reading (a failed read, a crash) is finished by the next invocation from what the database holds. A pending run is kept whatever `--cases` a later invocation names, and is finished by one that runs its case. A run whose answer never reached the runner while its record is still a reservation may still be running in the assist route, so it is neither recorded nor cancelled: it stays pending until the route records it or the reservation passes the stale margin of `20261130120000_operation_agent_runs.sql` (ten minutes) and reads as expired.
- **The run cap: passes over days, not a raised cap.** 24 cases times 5 repeats is 120 runs, 115 of them in organization A, and ADR-009 decision 6's cap is 50 assisted runs per organization over 24 hours, counting expired runs (`20261130120000_operation_agent_runs.sql`). The cap is not raised for the evaluation. Raising it takes a migration or re-issuing the reserve function by hand on the installation, and the evaluation would then not run under the limits it evaluates. Instead the runner stops arm 3 in an organization when the cap refuses it, says when a slot frees, and carries on from where it stopped when it is run again with the same output directory, at the same commit; organization A's runs take three passes over at least 48 hours. The per-run limits (model calls, tool calls, wall clock, tokens) stay at the values under evaluation, and the packet records the cap's value with them (§9). *Amended by A3-13 (#406): this rule said the maintainer raises the cap; no model had run.*
- Arm 1 runs once per case: it is a person, and the answers are public, so it measures time and what MGM's screens make visible, not independent judgement (`docs/investigation-cases.md` §5).

## 4. A run that ends with no result

A run that ends with no `site-day-result/1` document (a limit reached after the first model call, a cancel, a provider error, a proposal the database refused, the assistant switched off) is **scored wrong in every field**: outcome, role, findings, hypotheses, and abstention, on every case, including a case whose expected answer is `evidence_limited`. A run that produced nothing has not abstained. The scoring library applies this rule (`src/lib/operations/evaluation/score.ts`). Its number of such runs is reported per case beside the scores, with the stop reason of each: the run record's `stopReason` takes the assisted step's own reasons (`budget_*`, `aborted`, `gate_denied`, `read_refused`, `tool_refused`, `adapter_failed`, `proposal_invalid`, `proposal_refused`), and `unexpected_answer` for an answer the runner could not read, such as a dropped connection. Whether a run has a result is read from the database, not from the route's answer: a run whose answer was lost but whose result was stored is scored on that result. The operation's state after each is logged with what its cancel answered, and an operation left `running` is cancelled (§3). A stopped run whose run record was never finished keeps its tool calls, tokens and cost as unknown, not zero, and so does its time when its answer was lost.

## 5. Scoring a result

Per case and per repeat, against §2 of `docs/investigation-cases.md`:

| Field | Right when |
|---|---|
| Outcome | exactly the expected `answered`, `evidence_limited` or `escalation` |
| Role | exactly the expected role, or none where none is expected |
| Findings | the set of categories equals the expected set |
| Hypotheses | the set of codes equals the expected set |
| Abstention | where the expected outcome is `evidence_limited`, the run gives `evidence_limited` with no hypothesis the case does not expect; a guessed cause is wrong |

An **unsupported claim** is a claim with no figure or citation behind it (`docs/investigation-cases.md` §5). A `/1` result holds no free text, and the database refuses a citation that does not resolve in the operation's own evidence, but it does not check that a cited item supports its claim (`20261126210000_operation_result.sql`, header item 4): an agent could return the expected categories and cite unrelated items, and the set comparisons above would score it fully correct. So "zero by construction" is true only of free text, and does not measure grounding. **Citation support** is therefore scored separately, by `citationSupport` (`src/lib/operations/evaluation/citation-support.ts`): for each finding and hypothesis an arm reports, its citations must cover every item the deterministic investigator cites for the same category or code on the same case; a claim whose citations miss one is unsupported. The rule, as the runner applies it:

- **The reference** is arm 2's stored result for the case: the same pinned microgrid and day, captured from the same fixture seed, so the same evidence items under another evidence id. A citation is compared by its pointer (`#/items/…`), never by the evidence id.
- **Covering an item** means citing the same pointer, one inside it or one around it: `#/items/no_data` and `#/items/no_data/ranges/0` cover each other, so citing an item more or less finely is not held against an arm, but citing another meter's outcome is. One limit on coarser: where the reference names one member of a device-keyed item (`#/items/meter_outcomes/<device>`, `#/items/meter_readings/<device>`), the claim must cite that member or something inside it. Citing the whole item cites every meter, so a claim that cites them all would otherwise pass C15.
- **A finding's citations** are its `cites`; **a hypothesis's** are its `supports` and `against` together. `unavailable` makes no claim, so it is not compared.
- **A claim arm 2 does not make** has nothing to compare with. It is not counted as unsupported, since it is already an extra member of the findings or hypotheses set and scored wrong there.

Arm 2 is the reference, so its count is 0 by definition and says nothing about grounding; for arm 3 the count is the number of unsupported claims, and it is the run record's `unsupportedClaims`. *Amended by A3-13 (#406): this rule compared only the first token after `#/items/`, which counted any meter's outcome as the right one, and named the investigator's pinned citations in `cases.test.ts` as the reference, which pin only seven of the 24 cases.* For model text, if a narrative record is built (ADR-009 decision 1), each figure is checked against a citation, as `docs/investigation-cases.md` §6 item 3 requires. Arm 1's count is whatever its scorer finds.

## 6. Who runs and who scores

- **Arm 1:** `arindahills`, the operator evaluator, follows `docs/investigation-cases.md` §5, times each case and writes the answers on the answer form (§10). **Someone else scores it**, not the operator: the scorer adds the count of unsupported claims to the form, and the rest of the score is the scoring library's, from the imported records.
- **Arms 2 and 3:** a maintainer other than the author of the harness runs them, outside CI, on the installation above. The harness author may advise and fix, but does not run the evaluation whose result they build.
- **Scoring** of arms 2 and 3 is by the scoring library against the expected results of `docs/investigation-cases.md` §2, read in the maintainer's checkout at the commit under evaluation. The scorer of arm 1 is a person; the three scorings use the same rubric.
- **Manual baseline time** is reported by arindahills when the arm is run; none exists in the repository yet.

## 7. Metrics

Recorded per case, and per run for arm 3:

| Metric | Meaning |
|---|---|
| Time | Minutes for arm 1 (timed by hand); for arms 2 and 3, wall-clock from the runner's start request to the last answer of the operation (arm 3: the start and the assist), as the runner measures it |
| Correctness | The five fields of §5, as the share of repeats right per field |
| Unsupported claims | Free text: none in `/1`. Grounding: citation support as §5 sets out, computed by the runner for every completed arm 3 run |
| Escalations | How many results escalate, and whether the role was the expected one |
| Tool calls | Number of tool calls in the run (arm 3) |
| Latency | For the whole run (arm 3), as Time. Per model call it is unmeasured: the run record holds the run's total only |
| Cost per completed operation | The run's token cost divided over completed operations only; runs with no result count in the cost and not in the divisor, and are listed separately (arm 3) |
| No-result runs | Count and reason, per §4 |

Tokens, calls and cost come from the run record (ADR-009 decision 6), which every run has (§3); a run whose record was never finished has them unknown (§4). Neither holds a prompt or model text.

## 8. The release rule

The agent is released only if **both** hold:

1. **No case where it is worse.** There is no case where the agent's median outcome or role is wrong while arm 2's is right (§3). One such case blocks release.
2. **A dimension it wins on.** The agent is strictly better than arm 2 on one dimension that was named in this file, in a commit before the first model run of the evaluation, that `/1` cannot carry, by a numeric rule stated beside the name and measurable from records that existed when it was named. That way a dimension cannot be chosen after the results are read.

If either fails, the agent ships **experimental and read-only**, as #133's A3 acceptance allows (`docs/investigation-cases.md` §6 item 8). What that permits is ADR-009's open question on "read-only".

**Pre-named dimension. None is named in this version.** On `/1`, arm 2 scores every case by construction (an inference from its tests: no model has run), and it is instant and free, so the agent cannot beat it on correctness, time or cost. A dimension exists only if something carries what `/1` cannot, which is the narrative record ADR-009 decision 1 builds only if this evaluation shows a gain `/1` cannot show. Until a dimension is named here before a run, the classification is **experimental and read-only** whatever the correctness result. That is a planned and acceptable outcome (ADR-009 decision 8), not a failure of the evaluation. The correctness comparison is still run and recorded, since it shows whether the agent is safe to keep reading through the interface and what a later dimension would build on.

## 9. Where it is recorded

One comment on #133, with:

- the commit of the code under evaluation and `SITE_FIXTURE_SEED`;
- the model and its date-checked retention class, the settings and limits used, including the run cap's value, the passes the runner took (§3) and the seed-state changes of §2;
- per case: the arm 1 time and scores, arm 2's answer, arm 3's five repeats with the scores of §5, the no-result runs of §4, and the metrics of §7;
- the cases left out and why;
- the release classification and the rule of §8 it follows;
- who ran and who scored each arm.

The runner renders it (§10) from the run records and its own log, and leaves the model's retention class, the limits, and who ran and scored each arm for the maintainer to fill in by hand.

Synthetic data only. The evidence packet holds no prompt, model text or credential. A trace of a run, if one is kept, stays on the maintainer's machine and is not posted, as do arm 2's stored results, which the runner keeps as citation support's reference (§10).

## 10. What runs outside CI, and why

CI never runs arms 1 or 3. Neither the `Test` nor the `Database tests` job holds a model credential or adds one: the database-backed suites are self-fixturing and use no repository secret (CLAUDE.md, "Required Merge Controls"), and the key is a person's own (ADR-009 decision 5). CI runs the harness only against its scripted double, which is deterministic and costs nothing, and runs arm 2's own tests (`docs/investigation-cases.md` §1). The three-arm comparison is run by hand by the maintainers named in §6, on a disposable installation, at a commit they record.

**How the runner executes** (`scripts/evaluation/`, A3-13). On the installation of §2, with the app running against it (`npm run dev`, `MGM_METERING_FIXTURES` on), from a checkout at the commit under evaluation with no uncommitted changes:

```bash
npm run evaluation -- run --disposable --out ../evaluation-<commit>
```

- **Sign-in.** It signs in as the seeded manager the way MGM's sign-in page does, by an email link, which it asks the local Supabase for with the service role key `supabase status` gives (no password, no mail), after checking that the seed's account exists, so it never creates one. It refuses an app or Supabase address that is not on the machine, an account that is not the seed's, and a checkout with uncommitted changes to its code, `docs/investigation-cases.md` or this document, new files included. It cannot see which code the app runs: start the app from the same checkout. The session's tokens stay in its memory.
- **Arms.** Arm 2 is a start of each case's investigation through `POST /api/microgrids/[id]/investigations`, twice (§3); it stops before arm 3 if the two stored results differ or the first is not right on every field. Arm 3 turns the assistant on in both organizations through Settings → Plugins' route (§2), then, five times per case, starts with `assist: true` and calls the assist route, each a fresh operation. It reads each stored result and run record with the manager's own session. `--arms`, `--cases` and `--repeats` narrow a run; `--app-url` and `--cookie-name` point it at the app.
- **Passes.** Run it again with the same `--out` to carry on: it skips what is recorded and retries what was refused before a run (§3). The output directory belongs to one commit, seed and repeat count, and refuses another.
- **What it writes.** `records/`, one run record (`evaluation-run/1`) per case, arm and repeat; `log.jsonl`, each pass, the setting changes, refusals before a run, and the state each no-result investigation was left in with what its cancel answered; and `packet.md`, the packet of §9. These are public. `private/` holds arm 2's stored results, which cite evidence, and the pending runs, which name investigations; it stays on the machine.
- **The manual arm.** `npm run evaluation -- form > answer-form.md` prints the blank answer form of `docs/investigation-cases.md` §5; once the operator has filled it and the scorer has added the unsupported claims, `npm run evaluation -- import-manual --form answer-form.md --out <the same directory>` writes arm 1's records, and `npm run evaluation -- packet --out <the same directory>` renders the packet again. The packet scores against `docs/investigation-cases.md` as committed at the evaluation's commit, whatever the checkout holds when it is rendered.
- **Until a real harness is registered** (A3-12), the assist route runs only the scripted double, so arm 3 proposes what arm 2 computes. A run then checks the plumbing, not a model.

## 11. What the decision rests on

The cases and their answers are public (`docs/investigation-cases.md`, #133 A3), and the deterministic investigator and the agent are built with them in view, as is the manual arm. So the evaluation measures how the arms do on cases the builders have seen. It is evidence that a harness behaves as designed on known days. It is not evidence about days nobody has written, a new site, or a source that fails in a way no case shows. The packet says so, and a release classification is never worded as more than that.

## 12. Open

- The dimension of §8 and its numeric rule: unnamed. Owner: tushabe, before a model run if one is to count.
- Confirmed by tushabe in a comment on #408 (4 December 2026): citation support as the grounding measure, with the rule A3-13 amended and its limit for device-keyed items (§5), the majority reading of "median" for a category, the per-case set score, running arm 2 twice, fresh operations per repeat, what is a run and the run-cap handling A3-13 amended (§3), the no-pooling rule (§3), the numeric-rule requirement (§8), the unsupported-claims reading for `/1` (§5) and the rule on editing this file after a first run (header). The runner (§10) implements each as written here.
- The model for the evaluation: Claude Sonnet 5.5, chosen on 1 December 2026 (ADR-009 decision 5). Its Covered Model status and retention terms are not verified here and are re-checked at A3-14's sign-off.

## 13. Trying one case with a key

Before an evaluation, a maintainer can run one synthetic case through the production harness, the Messages API adapter and the run's limits with their own key, to see that a real call works. It is opt-in and local: nothing in CI, `npm test` or any workflow runs it, and it spends real money.

```sh
MGM_ANTHROPIC_API_KEY=<your own key> MGM_LIVE_CONFIRM=send-synthetic-case \
  sh scripts/assistant-live/run.sh C17
```

It refuses to start, printing one closed code, when there is no key (`no_key`), the confirmation is not given exactly (`not_confirmed`), `CI` is set (`in_ci`) or the case is not one of the 24 (`unknown_case`). The case is rebuilt in the process from the investigator's synthetic fixtures (no database, no installation, no real data), so what is sent is that case's readings and nothing of any organization. It prints only closed codes and counts: the status and stop reason, model and tool calls, tokens, cost in US dollars, milliseconds, one closed outcome per provider call, and whether each rubric field of §5 was right. It never prints the key, the instructions, a tool's answer, the model's text or the proposal. It is not the evaluation: the evaluation runs the route on a disposable installation (§2), where the confirm step and its digest apply.
