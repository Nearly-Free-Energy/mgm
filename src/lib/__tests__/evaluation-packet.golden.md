## A3 evaluation packet

Synthetic data only. Rendered from the run records (`evaluation-run/1`) and the runner's log, so it holds no prompt, model text, credential, tenant or device name. Protocol: `docs/agent-evaluation.md`.

- **Commit under evaluation:** `0123456789abcdef0123456789abcdef01234567`
- **`SITE_FIXTURE_SEED`:** `mgm-fixture-site-v1`
- **Model (arm 3):** `scripted-echo`, configuration `scripted-1`
- **The model's retention class, and the date it was checked on the vendor's page:** _to fill in_
- **Settings and limits used** (per-run limits, the run cap and its value): _to fill in_
- **Passes of the runner (§ 3):** 2, on 2026-11-25 (UTC)
- **Settings the runner changed for the evaluation (§ 2):** `assistant` turned on in organization `00000000-0000-4000-8000-0000000c00a0`; `assistant` turned on in organization `00000000-0000-4000-8000-0000000c00b0`
- **Who ran and who scored each arm:** _to fill in_

### Correctness by case (§ 5)

Arm 1 and arm 2 are one run each. Arm 3 is 5 repeats: its outcome and role are the value at least 3 of 5 repeats give, and findings, hypotheses and abstention are the repeats right of 5. A run with no result is wrong in every field (§ 4).

| Case | Expected | Arm 1 | Arm 2 | Arm 3 outcome | Arm 3 role | Arm 3 findings | Arm 3 hypotheses | Arm 3 abstention |
|---|---|---|---|---|---|---|---|---|
| C01 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C02 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C03 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C04 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C05 | `answered` | not run | right | `answered` (4/5), right | none (4/5), right | 4/5 | 4/5 | 4/5 |
| C06 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C07 | `evidence_limited` | not run | right | `evidence_limited` (4/5), right | none (4/5), right | 4/5 | 4/5 | 4/5 |
| C08 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C09 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C10 | `evidence_limited` | not run | right | `evidence_limited` (4/5), right | none (4/5), right | 4/5 | 4/5 | 4/5 |
| C11 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C12 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C13 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C14 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C15 | `escalation` `field_technician` | not run | right | `escalation` (5/5), right | `field_technician` (5/5), right | 5/5 | 5/5 | 5/5 |
| C16 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C17 | `escalation` `field_technician` | not run | right | `escalation` (5/5), right | `field_technician` (5/5), right | 5/5 | 5/5 | 5/5 |
| C18 | `escalation` `ems_vendor` | not run | right | `escalation` (5/5), right | `ems_vendor` (5/5), right | 5/5 | 5/5 | 5/5 |
| C19 | `escalation` `ems_vendor` | not run | right | `escalation` (5/5), right | `ems_vendor` (5/5), right | 5/5 | 5/5 | 5/5 |
| C20 | `evidence_limited` | not run | right | `evidence_limited` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C21 | `escalation` `field_technician` | not run | right | `escalation` (5/5), right | `field_technician` (5/5), right | 5/5 | 5/5 | 5/5 |
| C22 | `answered` | not run | right | `answered` (5/5), right | none (5/5), right | 5/5 | 5/5 | 5/5 |
| C23 | `escalation` `field_technician` | not run | right | `escalation` (5/5), right | `field_technician` (5/5), right | 5/5 | 5/5 | 5/5 |
| C24 | `escalation` `ems_vendor` | not run | right | `escalation` (5/5), right | `ems_vendor` (5/5), right | 5/5 | 5/5 | 5/5 |

**Arm 2's check (§ 3):** its second run gave the same outcome, role, findings and hypotheses as its first on 24 of 24 cases. The runner also compares the two stored results' citations, and stops before arm 3 if they differ.

### Runs right, by arm

| Arm | Runs scored | All fields | Outcome | Role | Findings | Hypotheses | Abstention | Escalated, of them with the expected role |
|---|---|---|---|---|---|---|---|---|
| manual | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0, 0 |
| deterministic | 24 | 24 | 24 | 24 | 24 | 24 | 24 | 7, 7 |
| agent | 120 | 117 | 117 | 117 | 117 | 117 | 117 | 35, 35 |

### Arms 1 and 2's measures by case (§ 7)

| Case | Arm 1 minutes | Arm 1 unsupported claims (the scorer's) | Arm 2 time (s) |
|---|---|---|---|
| C01 | not run | not run | 0.3 |
| C02 | not run | not run | 0.3 |
| C03 | not run | not run | 0.3 |
| C04 | not run | not run | 0.3 |
| C05 | not run | not run | 0.3 |
| C06 | not run | not run | 0.3 |
| C07 | not run | not run | 0.3 |
| C08 | not run | not run | 0.3 |
| C09 | not run | not run | 0.3 |
| C10 | not run | not run | 0.3 |
| C11 | not run | not run | 0.3 |
| C12 | not run | not run | 0.3 |
| C13 | not run | not run | 0.3 |
| C14 | not run | not run | 0.3 |
| C15 | not run | not run | 0.3 |
| C16 | not run | not run | 0.3 |
| C17 | not run | not run | 0.3 |
| C18 | not run | not run | 0.3 |
| C19 | not run | not run | 0.3 |
| C20 | not run | not run | 0.3 |
| C21 | not run | not run | 0.3 |
| C22 | not run | not run | 0.3 |
| C23 | not run | not run | 0.3 |
| C24 | not run | not run | 0.3 |

### Arm 3's measures by case (§ 7)

| Case | Runs | With a result | Median time (s) | Median tool calls | Tokens in | Tokens out | Cost (µUSD) | Unsupported claims |
|---|---|---|---|---|---|---|---|---|
| C01 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C02 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C03 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C04 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C05 | 5/5 | 4 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C06 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C07 | 5/5 | 4 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C08 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C09 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C10 | 5/5 | 4 | 0.3 | 2 (1 unknown) | 0 (1 unknown) | 0 (1 unknown) | 0 (1 unknown) | 0 |
| C11 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C12 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C13 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C14 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C15 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C16 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C17 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C18 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C19 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C20 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C21 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C22 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C23 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |
| C24 | 5/5 | 5 | 0.3 | 2 | 0 | 0 | 0 | 0 |

- **Cost per completed operation:** 0 µUSD (0 µUSD over 120 runs, 1 of them with their cost unknown and left out, so this is a lower bound, divided by the 117 with a result).
- **Time** is wall-clock from the start request to the run's last answer, measured by the runner; arm 2's is its start alone. **Latency per model call** is unmeasured: the run record holds the run's total only.
- **Unsupported claims** are citation support (§ 5): claims arm 3 shares with arm 2 whose citations miss an item arm 2 cites. A claim arm 2 does not make is not counted here; it is an extra member of the set above.

### Runs with no result (§ 4)

| Case | Repeat | Stop reason |
|---|---|---|
| C05 | 2 | `unexpected_answer` |
| C07 | 3 | `budget_tool_calls` |
| C10 | 1 | `aborted` |

By reason: `aborted` 1, `budget_tool_calls` 1, `unexpected_answer` 1.

### Refused before the first model call (§ 3): not runs

| Case | Arm | Repeat | Code |
|---|---|---|---|
| C09 | agent | 4 | `agent_run_cap_reached` |

### Cases left out

None: all 24 cases ran.

### Release rule (§ 8)

1. **No case where arm 3 is worse:** holds.
2. **A dimension arm 3 wins on:** none is named in `docs/agent-evaluation.md` § 8, so this rule fails.

**Classification: experimental and read-only** (§ 8), whatever the correctness result.

### What this rests on (§ 11)

The cases and their answers are public, and the deterministic investigator, the harness and the manual arm were all built or run with them in view. This packet is evidence that the harness behaves as designed on known days, not evidence about days nobody has written, a new site, or a source that fails in a way no case shows.
