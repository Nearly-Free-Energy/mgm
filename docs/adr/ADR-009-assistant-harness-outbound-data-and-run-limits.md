# ADR-009: The assistant harness, what leaves the installation, and run limits

## Status: Proposed

Decisions 1 to 6 are headed by what tushabe decided on 30 November 2026 for
milestone A3 of #133 (the agent that investigates a finished site day), as the
A3 plan put each to them. **Only the bullets not marked "Proposed" under them
are those decisions**, and they are the headline of each decision, not every
mechanism that follows from it. Every design choice the author added to carry a
decision out is marked "Proposed" where it stands, is for the reviewers to
confirm or change, and is listed under "Open, with owners". Decision 4's
written definition of "passes M3's compatibility check" is a proposal until
arindahills, the licensing code owner, signs it off. Decisions 7 and 8 are
proposals written here for the reviewers; they are not decisions of 30
November. This ADR **amends ADR-007 decisions 1 and 2** (decision 6 below says
exactly how) and reads ADR-007 decisions 4 and 6 for one calculation tool
(decision 3). It changes nothing else in ADR-007.

Sentences that rest on a source this ADR's author did not re-read, or that
the vendor can change, say "unverified" where they stand. Pull requests named
here were open when this was written; none is cited as merged.

## Context

ADR-007 settled the model data boundary and how an agent acts through A3, and
left A3 to decide the rest: what the agent produces, how it is judged, how it
reads, which harness runs it, which provider sees the data, who holds the
credential, and what stops it. #133's A3 asks for explicit statements of
retention and outbound behaviour, and no document states them today.

What exists at this commit, which these decisions build on:

- The operation and evidence records, written only through database
  functions, and the deterministic investigator, a pure function from stored
  evidence to a `site-day-result/1` document (`investigate()` in
  `src/lib/operations/investigator/index.ts`). It is A3's second arm, the one
  the agent has to beat (`docs/investigation-cases.md` §6).
- `fn_operation_result`, which completes a running operation with one result
  and refuses a second (`operation_not_running`). It checks the result's
  shape, its closed lists, that each citation resolves in the operation's own
  evidence, and the outcome rule. It does not check which items a category's
  findings cite or whether the right categories were found: the header of
  `supabase/migrations/20261126210000_operation_result.sql`, item 4, says so.
  So a well-formed result with the wrong category, citing a real item, is
  accepted.
- `operation_failure_code`, an enum of six values
  (`supabase/migrations/20261126190000_operation_records.sql`). A value added
  to a Postgres enum cannot be removed.
- The assistant read interface, `readForAssistant`
  (`src/lib/gui/host/server/assistant-read.ts`), whose header names A3's
  harness adapter as a future caller in the operator's own session. It serves
  only views marked `agent: "read"` and on the code-owned list
  (`src/lib/gui/assistant-reads.ts`), and refuses an answer over
  `ASSISTANT_READ_MAX_CHARS` (200,000) characters of JSON.
- `ASSISTANT_READING.operations` is `"refused"`
  (`src/lib/gui/host/server/contribution-schema.ts`), so no operations view
  can be marked. The investigation view exists and is unmarked
  (ADR-007, Consequences).
- The assistant plugin (`ASSISTANT_PLUGIN_NAME`, `src/lib/plugins/bundled.ts`)
  is the switch that `assistantGate` in `src/lib/gui/host/server/agent.ts`
  asks. It contributes no data. No model provider and no credential setting
  exist.
- Request limits that exist are per process and never count a browser session
  (`src/lib/runtime/client-limits.ts`). MGM has no token, cost, step or
  wall-clock budget.
- The assistant bridge (`packages/mgm-cli/src/mcp.ts`) hand-writes MCP's
  JSON-RPC over standard input and output, imports nothing outside Node's
  built-ins and the CLI's own modules, and wraps every result in a delimited
  block that it declares to be untrusted data.

**Work items.** This ADR names A3's planned work by the numbers of A3's plan,
a planning list kept by the A3 owner, not a set of issues: A3-1 the harness
port with a scripted double and a guard on the tools; A3-2 the scoring
library; A3-3 this ADR and the evaluation protocol; A3-4 the investigation
view's content; A3-5 the mark and the list entry; A3-6 the in-process read
adapter; A3-7 the assisted step; A3-8 the assist route and action; A3-9 the
run record; A3-10 history and the run cap in the view; A3-11 provider
registration and the credential setting; A3-12 the first real harness; A3-13
the evaluation runner; A3-14 the manual baseline, the three-arm run and the
evidence packet; A3-15 the narrative record (built only if decision 1 says
so); A3-16 `mgm mcp` reading the view (deferred). The plan can change; the
decisions below do not name a number except to say which work they bind.

Work in flight when this was written: an MGM-owned harness port (#378) and the
evaluation scoring library (`src/lib/operations/evaluation`, #379), which this
ADR does not depend on; and the Continue action that stores the deterministic
result for a running operation that holds evidence (#376), which it does.
**Continue does not exist on `main`:** `operations.cancel-investigation` is the
only action that acts on a running operation there. Until #376 merges, a
stopped assisted run can only be cancelled and the day investigated again.
Decision 1's way out of a stop, and the history and run-cap work that tells a
person about it, depend on #376: **A3-7, A3-8 and A3-10 wait for #376 to merge**
(or for a replacement that stores the deterministic result for a running
operation), and the assist action is not offered before then, so a person is
never left with a stopped run and no way to finish the investigation.

## Decision

1. **The stored result stays `site-day-result/1`. The agent proposes a `/1`
   document; the database accepts or refuses it.** (D1)
   - The agent's output is a `/1` document, written through the existing
     `fn_operation_result` by the operator's own session, exactly as the
     deterministic investigator's is. No new result schema, no new function,
     no new failure code.
   - **Any stop leaves the operation `running`:** a limit reached (decision
     6), a cancel, a provider error, a proposal the database refuses, and the
     assistant plugin turned off mid-run. The operator then has Cancel, which
     exists today, or Continue, which stores the deterministic result and is
     **#376's, not yet merged** (Context): this decision depends on it, and
     until it merges Cancel is the only remedy. There is no automatic
     fallback to the deterministic investigator: a person chooses it. Because
     Continue stores the investigator's result, an investigation that was
     stopped and then continued is the deterministic arm, and the interface
     must say so (A3-10's copy).
   - **What the database vouches for is form and citations, not correctness.**
     Copy must say "form and citations checked", never "checked by the
     database". A proposal with a well-formed wrong category that cites a real
     item is stored, and because the result is written once, the operation
     then holds it. The operator's remedy is a new investigation of the day,
     not an edit. Tests that exercise the database refusal use what it
     refuses: an unknown category, an unresolved citation, a shape failure,
     the outcome rule.
   - **A narrative with figures checked against citations is not part of
     `/1`.** `/1` holds no free text by design (evidence §5). If the first
     evaluation shows `/1` cannot show the agent a gain, a narrative is a
     later, separate append-once record built for that (A3-15), with its own
     reviewed design and its own checks. It is never `site-day-result/2`,
     whose new codes would reopen `fn_operation_result`.
   - **Proposed, and not settled by D1: what "read-only" permits.** #133's A3
     acceptance says a failure to meet the rubric keeps the agent
     "experimental and read-only" (`docs/investigation-cases.md` §6 item 8).
     This ADR reads the one result write as the operator's own result write
     through the existing function, on the operator's request, and reads
     "read-only" as "the assistant has no write path other than that one". If
     the reviewers read it as forbidding that write too, an experimental
     release shows the proposal for the operator to accept, and nothing is
     stored until they do. That is the alternative recorded under
     "Alternatives considered", and A3-8 follows whichever reading tushabe
     confirms.
   - Wrong once `fn_operation_result` starts checking which categories a
     result must contain, a source field appears on the operation, or the
     result is allowed free text.

2. **The release gate is fixed before any model run, in
   `docs/agent-evaluation.md`.** (D2)
   - Per case, five repeats of the agent, paired against the deterministic
     arm on the same case. Any case where the agent's median outcome or role
     is wrong while the deterministic arm's is right blocks release.
   - **Proposed, to be confirmed in review: what "median" means.** Outcome and
     role are categories, so this ADR and the protocol read "median" as the
     value that a majority of the five repeats give (at least three), and a
     case with no majority as wrong. That reading is the author's, not
     tushabe's.
   - The agent must also be strictly better on one dimension named in advance
     that `/1` cannot carry, or it ships **experimental and read-only**.
     Which dimension, and the rule that makes "strictly better" numeric, are
     in the protocol. Honest consequence, stated there too: at this commit no
     dimension is named, and on `/1` the deterministic investigator scores
     every case by construction (an inference from its tests; no model has
     run) and is instant and free. See decision 8.
   - `arindahills` (a code owner) runs the manual arm; someone
     else scores it. A maintainer other than the harness's author runs arms 2
     and 3, outside CI. Results go in one comment on #133 with the commit and
     the fixture seed.
   - Only the five repeats, the pairing, the blocking rule and the
     experimental-and-read-only fallback are tushabe's decision
     (`docs/agent-evaluation.md` says the same). The five repeats are his approved proposal, not a number from
     the repository or from a measurement of the model's variance; the
     majority reading above is not. Wrong once the first evaluation shows five repeats cannot tell
     a stable answer from a lucky one, in which case the count changes before
     the next run and the packet says so.

3. **The agent reads only through the marked investigation view, and the one
   calculation tool is fed only what that read returned.** (D3)
   - **The mark.** `ASSISTANT_READING.operations` changes from `"refused"` to
     `"per view"`. Only `operations.investigation` is listed and marked
     `agent: "read"`; the investigations list view stays unmarked (its loader
     reads `microgrids.timezone`, which `mgm_agent` is not granted, and A3
     does not need the list). The view serves the stored snapshot's
     measurements as flat rows with their evidence ids, and the stored result.
     It keeps its lines that say a stored record or result could not be read
     (`UNREADABLE_RECORD` and `UNREADABLE_RESULT`,
     `src/lib/operations/surface/investigation-model.ts`) and never serves a
     snapshot that does not parse through `siteDayEvidenceSchema`
     (`docs/investigation-evidence.md` E7). Ext text is covered by review and
     by the entry's key pinning (ADR-007 decision 8), so the entry is
     reviewed against decisions 6 and 7 there. A fixture test shows no
     capturer, actor or other staff user id, tenant name, device name, EMS
     detail or message text appears in what the view emits. Whether every row
     fits under the 200,000-character cap at the stored worst case (about
     146 KiB stored, `docs/investigation-evidence.md` §8, before keys and
     escaping) is **unmeasured**: A3-4 measures it first and, if it does not
     fit, serves what a step needs and not the whole snapshot, before A3-5
     pins the row shape.
   - **Two code-owned pull requests, in order:** the view's content (A3-4,
     still unmarked), then the mark, the list entry and the
     `ASSISTANT_READING` change (A3-5). Each is reviewed against ADR-007
     decisions 6 and 7.
   - **Decided (D3): in process only.** The harness reads through `readForAssistant` in the
     operator's own session, after the assistant plugin's gate. A3 adds no
     `mgm_agent` grant or migration. Letting `mgm mcp`, an external agent
     client, read investigations is a later, separate pull request (A3-16)
     with the grants and policies ADR-008 decision 8 requires.
   - **Proposed: the view-read tool is fixed per investigation.** It takes no
     arguments that name a path, a view or an organization. Its href is built
     on the server from the operation's own microgrid and id, and the
     organization it passes to `readForAssistant` is the operation's. A model
     cannot steer it to another view on the list (`metering.site-day` is
     already listed) or another operation. The harness's tests send a
     model-supplied path and a different view id and expect a refusal before
     `readForAssistant` is called.
   - **Proposed: the calculation tool is `investigate()` over rows that came back
     through `readForAssistant` in the same run.** It takes no operation id
     and reads no table, and it takes no row arguments either: the harness
     hands it the read the run already holds (the cached `readForAssistant`
     answer), so a model cannot supply rows of its own. This reads ADR-007 decision 4 ("deterministic
     calculations use approved capabilities over authorized inputs and open no
     other read path") as follows: the investigator is an approved,
     deterministic calculation; its inputs are authorized because each came
     out of the marked view under the read interface's withholding, reference
     refusal and size cap; and it opens no read path, because nothing outside
     that answer reaches it. Its output is a `/1` document of closed codes and
     citations, all derived from inputs the model already holds, so decision
     6's boundary (a model receives only what marked views emit) is not
     widened. The tool's output is wrapped as untrusted data like any tool
     result (decision 7). A guard in the harness PR must cover the tool's
     implementation as well as `src/lib/assistant/`, since it will live in
     `src/lib/operations`: it fails the build if that code reads
     `operation_evidence` or `operations` by id.
   - **Proposed: both tools exist only for the one investigation the operator started.**
     Reading the stored snapshot rather than the day live is ADR-007 decision
     9 and does not change.
   - Wrong once the investigation view must serve data the investigator
     cannot rebuild its `EvidenceRecord` from, so that the tool is tempted to
     read the database itself; or once a second view is marked for the agent
     and the tool's fixed href no longer names the only one it reads.

4. **The harness is an MGM-owned port with one hand-written tool loop over
   the Anthropic Messages API, using plain `fetch` and no new dependency.**
   (D4)
   - The port belongs to MGM and is provider-neutral, so domain logic imports
     no vendor (ADR-007 decision 4, ADR-001). The loop is written by hand, as
     the assistant bridge writes MCP's protocol by hand
     (`packages/mgm-cli/src/mcp.ts`). The cost is that MGM maintains retry,
     truncation and error-mapping code that an SDK would give; the benefit is
     that the tool registry the guard test checks stays in MGM's hands.
     Details of the vendor's tool-use protocol are read from its documentation
     when the loop is written, not asserted here.
   - **Ruled out:** the Claude Agent SDK, for a proprietary licence, a very
     large native package and tools it loads from its environment (the plan's
     reading of its licence and its npm metadata; unverified here, and this
     ADR does not depend on the figures). **Possible later:** the Vercel AI
     SDK (Apache-2.0, unverified here) as a second adapter behind the same
     port.
   - **Proposed, for arindahills to sign off: "passes M3's compatibility
     check".** M3 is the GitHub milestone "MGM M3 — Public-project
     readiness", whose licensing issues #37 (the dependency inventory) and #38
     (EPL-2.0 statements and notices) were open when this was written. No
     document defines the check. For a dependency added to MGM, passing means
     all of:
     1. an OSI-approved permissive licence that is compatible with EPL-2.0 for
        an unmodified dependency;
     2. its notices reproducible in the third-party notices the release
        asset carries (`mgm-third-party-notices-<version>.txt`,
        `docs/releasing.md`);
     3. no install scripts and no bundled binaries;
     4. no credentials needed in CI;
     5. an exact version pin, not a range;
     6. an entry in the dependency inventory (#37).
   - A3's first implementation adds no dependency, so nothing in A3 waits on
     this definition. It binds a later adapter: until arindahills signs it
     off, a dependency proposed for the harness waits for that.
   - Wrong once #38 or the notices tooling defines the check differently, in
     which case that definition replaces this one and this decision links to
     it.

5. **The provider is the Claude API with the installation's own key, for
   organizations that turn the assistant plugin on.** (D5)
   - **Where, and which model.** `api.anthropic.com`, called from MGM's
     server, with a model that is not a Covered Model, because a Covered
     Model requires 30-day retention (the vendor's retention page, read once
     on 30 November 2026; **unverified: the vendor can change it, so re-check
     the page and the chosen model's status at sign-off**). The same reading
     found that content the vendor's safety systems flag can be kept longer
     than the retention otherwise in force, up to two years (unverified).
     Zero data retention is not required for A3. The model is chosen by
     A3-12 and A3-14, after re-checking the vendor's retention page and the
     model's Covered Model status, and recorded on each run.
     **Chosen on 1 December 2026 (tushabe): Claude Sonnet 5.5
     (`claude-sonnet-5-5`) is the model for A3-12's first harness and for the
     evaluation (A3-14).** It is the default of the server-side setting
     `MGM_ANTHROPIC_MODEL` (`docs/setup.md`, "The assistant's model"), which an
     installation may set to another model's id; every run record names the
     model, the request configuration's version and the procedure's version.
     **Its Covered Model status and the vendor's retention page for it were
     NOT verified when it was chosen or when this was written, and must be
     re-checked at A3-14's sign-off,** which records the result with the date;
     until then the sentence above ("a model that is not a Covered Model") is
     a requirement this choice has not yet been shown to meet.
   - **Who holds the credential.** The key is a server-only environment
     variable (ADR-007 decision 5; never `NEXT_PUBLIC_`, CLAUDE.md), held by
     the installation operator under the operator's own production-change
     rules, which are kept outside this repository. Ideally it is a key for a
     project of its own with a spend limit set at the provider, the one budget
     that does not rest on MGM's per-process limits (decision 6). The
     variable's name is A3-11's. The provider registers only while it is set,
     so MGM works fully without it (ADR-007 decision 5), and no key is ever in
     the repository.
   - **Maintainers' evaluation keys** are their own, separate from the
     installation's, used locally and never in CI or a repository secret. CI
     holds no model credential; it runs only the scripted double.
   - **Whose data.** Sending an organization's data to the provider is that
     organization's choice (ADR-007 decision 5), made by turning on the
     assistant plugin, which is off by default. **That plugin was bundled for a
     different purpose.** Its description said only that it lets "the person's
     own assistant" read through MGM's assistant bridge, with what it reads
     going "to that assistant's model provider", and its migration
     (`20261129100000_assistant_plugin.sql`) is on `main`, so an organization
     may already have it on for the bridge. So a switch that was an organization's
     consent to its own assistant's provider must not become consent to MGM's
     own call of the installation's key by being reinterpreted. The description
     now says this (the Settings copy, below), and the confirm step is what
     keeps the old switch from being reinterpreted.
   - **Chosen by tushabe on 1 December 2026: one switch.** The assistant
     plugin's own on/off is the organization's consent to the harness sending
     investigation data to the provider. There is no separate harness consent
     setting. (This settles what the paragraph above left open, replaces the
     separate consent this ADR had proposed, and is the change that makes the
     description say what that paragraph says it did not yet say.) What follows from it, each
     part built with A3-11:
     - **The Settings copy.** The plugin's description in Settings, then
       Plugins, states what leaves and to whom, in this decision's words: the
       provider, Anthropic at `api.anthropic.com`; what a run sends, every
       item of "What leaves, per model call" below (including each tenant
       meter's counter readings by device id, the ids of the operation and its
       evidence records, and closed codes and citations), and the names of the
       organization, community, microgrid and edges that ADR-007 decision 6
       admits, with devices by id only; what never leaves;
       what the provider also sees; the provider's own terms for retention,
       with the claim about flagged content kept longer marked unverified; and
       that it is the one switch. A test pins it
       (`src/lib/assistant-models/__tests__/consent-copy.test.ts`), and
       `docs/setup.md`, "The assistant's model", says the same.
     - **The rule for an organization that already has the plugin on.** It
       turned it on for the person's own assistant, which is an outside
       assistant reading through MGM's bridge, not MGM sending to a provider,
       so its being on is not by itself consent to a send it was never told of.
       No notice-and-reconfirm step and no migration is added. Instead no data
       leaves for any organization merely because the plugin is on or the key
       is set: a run is only a person's confirmed click on Ask the assistant,
       whose step is an `external` action's and names the provider and what is
       sent (`src/lib/operations/surface/assist-notice.ts`). Where no model
       provider is registered, which is every installation with no key and
       every test, the run is the scripted double, which makes no call, and the
       step says nothing is sent; where one is, the step names the provider,
       the model and what is sent. A test fails if a harness that reaches a
       model can be registered while the step still says that nothing is sent.
       The gate is asked again before every model call, so turning the plugin
       off ends a run at its next call. So the paragraph above holds: a
       switch that was consent to the person's own assistant is not
       reinterpreted, because a send needs the confirmed click as well.
       **Resolved on 1 December 2026 (#411), in A3-12, by the first option:**
       the assist action was `confirm: "confirm"`, which sends no digest, so
       a run started from an operator client with `--yes`, or by a direct
       POST, was not bound to the step. It is now a `ceremony` (with nothing
       to tick or type), and the route requires the digest of the step
       `prepare` returned. The digest is a hash of the destination, the
       provider, host and model, every line of what is sent and kept, the
       organization and the investigation, so a step shown before the model
       or the words changed does not start the run that now differs. A
       request without it is refused (428
       `operations_assist_confirmation_required`), one for another step is
       refused (409 `operations_assist_step_changed`, on which the host
       prepares the step again), and neither starts a run, captures a record
       or sends anything. `mgm do` takes a ceremony only from an interactive
       terminal, so `--yes` supplies no digest. The digest is not a secret and
       not a signature: a script can ask `prepare` for it, as it can ask for
       the billing close's digest, so it proves that this version of the step
       was prepared for this investigation, not that a person read it. The
       alternatives, one acknowledgement naming the provider and a statement
       that a terminal `--yes` counts as the confirmation, were not taken.
     - **Wrong once** an organization wants the person's own assistant but
       not MGM's own sending to the provider, which one switch cannot express;
       or the confirm step stops being the way a run starts (a run begun by a
       schedule, a watcher or an API call that shows no step); or the provider's
       terms or the list of what leaves changes. Then a separate setting of the
       harness's own, off by default for every organization, is the
       alternative this ADR had proposed, and the Settings copy, the step and
       `docs/setup.md` change with it.
   - **What leaves, per model call:** MGM's fixed instructions and tool
     definitions; the conversation so far; and what the two tools returned.
     Those are only what the marked investigation view emits through
     `readForAssistant` (readings and values calculated from them, device
     types, the date and IANA zone, the ids of the organization, community,
     microgrid, edges, devices, operation and evidence records, OpenEMS edge
     and component ids, closed codes and citations) and the `/1` document the
     calculation tool derives from that. The view's content is bound by the
     closed string allowlist of `docs/investigation-evidence.md` §4, which
     holds no names, and the harness's projection
     (`src/lib/operations/assisted-projection.ts`) passes on only the stored
     snapshots' rows, so no name reaches a model today. ADR-007 decision 6
     admits the names of the organization, community, microgrid and edges, and
     the Settings copy and the confirm step say "may include" them: they are
     deliberately wider than the projection, so that a view or projection that
     came to carry one would already be disclosed. The readings include each
     tenant meter's counter readings by device id (the stored `meter_readings`
     item), which A3-5 and A3-8 send on purpose; the copy says so. If the
     projection carries another kind of value, change this list, the copy and
     the confirm step with it; if the copy is narrowed to the projection,
     remove the names from all three together.
     The provider also sees the installation's address, the time and size of
     each call, and the model requested.
   - **What never leaves:** tenant names, ids or contact details; device
     names; payment data; the EMS address and user name; staff user ids; free
     text typed by a person; any credential; any other organization's data; any
     view of billing or payments; the time-zone notice.
   - **What MGM stores about a run:** the closed-column run record of
     decision 6, and nothing else from the exchange: no prompt, no tool
     result, no model text and no hidden reasoning. The record's life follows
     the operation's, 90 days after it ended (`docs/investigation-evidence.md`
     §8). **Proposed:** A3-9 deletes it with the operation.
   - The provider's own retention of calls is the vendor's terms, which the
     installation accepts by setting the key. This ADR, the Settings copy and
     the evaluation packet state them as they stood at sign-off.
   - Wrong once the vendor's retention terms, the model's classification or
     the list of what leaves changes, or a second provider is added: each
     provider's terms are stated here before it registers.

6. **The loop runs inside one operator request under limits, and a stop
   leaves the operation running.** (D6)
   - **This amends ADR-007 decisions 1 and 2.** Decision 1 says each step is
     an ordinary authenticated request in the operator's own session, so the
     composers authorize it again. Decision 2 says a step rebuilds its logical
     scope and does not keep a process or a session alive. Through A3 an
     assisted run is **one request** of the operator's own session (a `POST`
     route, A3-8) that runs the loop. Within this ADR:
     - **A step is one model call plus the tool calls it asks for.**
     - Every step re-asks the assistant plugin's gate with `access: "write"`
       (ADR-007 decision 5) and re-reads the person's access, **before the
       model call**, not once at the start of the request: `HostContext`
       freezes `access` and roles when it is issued
       (`src/lib/gui/host/server/access.ts`), so a loop that kept the
       request's own context would not notice a role revoked, or the assistant
       turned off, partway. The mechanism is A3-7's. Its test turns the plugin
       off during a run and expects the next model call not to be made
       (decided, D6). **Proposed:** a second test removes the person's access
       during a run and expects the same, since the access re-read is what
       the amendment adds.
     - Each tool call still runs through its composer and the read
       interface's own checks, as ADR-007 decision 1 requires, and every
       write is the operations capability's, under the person's token. The
       run holds the conversation in memory for the length of the request and
       nothing after it: no worker, queue, background job or delegated
       identity, and no state that survives the request, so what ADR-007
       decisions 1 and 2 forbid beyond one request stays forbidden.
   - **Starting limits, to be tuned after the first runs** (they involve money
     and are tushabe's numbers): 12 model calls, 8 tool calls, 120 seconds of
     wall clock (the assist route, A3-8, sets its `maxDuration` to 300
     seconds, taking the host's function limit to be 300 seconds; that limit
     is checked where the installation runs before each deploy,
     `docs/releasing.md`, "Deploying an asset"), a per-run token ceiling,
     a per-operation cost cap, one assisted run per operation, and a cap on
     assisted runs per organization over 24 hours, counted in the database:
     50, set by the A3-9 migration (#386, `20261130120000`). The reserve
     refuses when the organization already has 50 runs that started in the
     last 24 hours (`v_count >= c_cap`), so the 50th run is allowed and the
     51st is refused; the count takes every run whatever its status, expired
     runs included (the reservation row, below). The token and cost figures
     are set by A3-12 with the first real runs. Nothing else in MGM bounds
     them: the limits in `client-limits.ts` are per process and skip browser
     sessions.
   - **Proposed: cancellation is cooperative.** Before each model call the run reads the
     operation's state; a Cancel stops the next call. A call already in flight
     finishes, so the cost after a cancel is bounded by one call, not zero.
     A result written after a cancel is refused by the database
     (`operation_not_running`), so a cancel cannot be overtaken by a late
     proposal.
   - **Decided (D6): the run record is one table with closed columns** (A3-9): counts of model
     and tool calls, tokens, milliseconds, cost, the model and configuration
     version, and an outcome code. No prompts and no model text. It gives the
     operator history, gives provenance (below) and carries the cap. It is
     written like the operations tables: no API role writes it directly, and
     each write is a definer function that checks the caller, the access, the
     plugin and the state (ADR-007 decision 3). It is a new table with its
     own policies and tests, reviewed as a migration by the code owners.
   - **Proposed: reservation before the first call, so the cap holds.** A cap counted
     from rows written at the end is bypassed by concurrent runs, and a crash
     leaves no one to finalize (no worker). So **A3-9 will insert a `running`
     reservation row before the first model call**, in one definer function
     that, under one lock, checks the operation's state, that the operation
     has no run yet (one per operation), and the organization's count over 24
     hours, and refuses with a closed code when any fails. A second concurrent
     assist for the same operation or past the cap is refused before it
     spends anything. **A stale-row expiry rule** ends a crashed run: a
     reservation still `running` ten minutes or more after it started is an
     expired run. The ten minutes are the 300 seconds of the assist route's
     `maxDuration` (A3-8, `assist/route.ts`) plus a 300-second margin for a
     final write that follows the last model call; if the route's duration
     changes, the margin changes with it, in a new migration. **Where the
     expiry is written:** the reserve function, called for any operation of
     an organization, marks every stale reservation of that organization
     `expired`, not only the one of the operation it was called for (it
     passes over a row a final write holds locked at that moment), and the
     mark is kept only when that reserve succeeds: a refused reserve raises,
     which rolls the mark back. Nothing else writes it, and no scheduled
     pass does. So a stale row can read `running` until the organization's
     next successful reserve. That changes no answer: the one-run rule
     refuses a second run for an operation that has a run row of any status;
     the final write refuses a reservation ten minutes old or older, whatever
     its stored status; the cap counts every row; and the investigation page
     (A3-10) shows a stale `running` row as expired by its age
     (`effectiveRunStatus`, `src/lib/operations/assistant-run.ts`). **An
     expired run still counts toward the organization's 24-hour cap**,
     because a run that timed out very likely spent tokens before it died, so
     a looping failure meets the cap instead of retrying past it. It also
     keeps its operation's one run: that is what the migration does today,
     so a crashed run is not retried silently and the operator starts a new
     investigation; whether it should stay so is open ("Open, with owners").
     A crashed run therefore holds a cap slot until 24 hours after it
     started, like any other run. The final write fills in the counts and
     the outcome.
   - **Proposed: provenance is operator-attested.** The run record is written by a
     function the operator's session calls with figures the session supplies,
     and the result is written by another call. Nothing in the database ties a
     given stored result to a given run, and `/1` has no source field. So the
     interface says "an assisted run is recorded for this investigation", not
     "produced by the assistant", and never "verified". Provenance would be
     database-attested only if the result were written in the same definer
     call as the record, which would wrap or re-issue `fn_operation_result`
     and repeat its checks; A3 does not do that. Revisit it before an
     assisted result is used as proof against the operator, or before
     anything runs an assisted investigation without a signed-in person, as
     ADR-007 decision 9 says of evidence.
   - If the reviewers prefer no migration, A3-9 and A3-10 are dropped and A3
     has no operator-visible history, no provenance and no database-backed cap.
     That is the cost of the alternative; it is not recommended.
   - Wrong once Vercel's duration limit, the model's latency or the run
     counts make 120 seconds or 12 calls the wrong numbers; once a worker is
     built (ADR-007 decision 1's unattended-work review), which replaces the
     one-request loop; or once more than one run per operation is wanted.

7. **Prompt-injection stance: everything the model reads is data.**
   (Proposal; the harness PR, A3-12, built the wrapper
   (`src/lib/assistant/model/context.ts`) and its fixtures, listed below.)
   - Every tool result is wrapped, as the assistant bridge wraps its own, in a
     delimited block with a fixed preamble saying it is untrusted data and a
     marker the data cannot contain (`packages/mgm-cli/src/mcp.ts`). ADR-007
     decision 5 already says text from the database or a vendor is data.
   - The store is a closed vocabulary: a stored snapshot holds no message
     text, only keys and one-word strings (`docs/investigation-evidence.md`
     E7). That limits the room for an instruction but does not remove it: an
     edge or component id comes from a vendor and a one-word id can read as
     an instruction. So the wrapper and the next point are the defence, not
     the shape.
   - The agent has no authority to be talked into anything. Its only tools
     are the fixed view read and the calculation; its only effect is a
     proposed `/1` document, which the database checks and the operator
     reads. There is no tool that reaches another view, another operation, a
     tenant, billing, the network or a write other than the proposal.
   - The harness PR adds fixtures that put instruction-shaped text in the
     fields a vendor controls (an edge id, a component id) and in the
     deterministic double's tool results, and tests that the run's tool set,
     the proposal's validity and the data boundary do not change.
   - **Unverified:** that the chosen model resists such text. Nothing here
     relies on it.

8. **A3 may ship the agent experimental, by design.** (Consequence of
   decision 1, recorded so the release is not mistaken for a gap.)
   - The release gate (decision 2) asks the agent to beat the deterministic
     investigator on something `/1` cannot carry, and `/1` carries only
     closed codes and citations. If the first evaluation shows `/1` shows no
     gain, the narrative record of decision 1 is built later; until then there
     is no dimension to win on, and decision 2 sends the agent out
     **experimental and read-only**, which #133's A3 acceptance allows. That is
     a planned and acceptable outcome, not a failure of the milestone. The
     order is: evaluation first (A3-14), then the narrative record only if the
     evaluation justifies it (A3-15).
   - Wrong once a dimension is named and met before the run, in which case
     the agent can pass the gate; once the narrative record is built, in
     which case the evaluation runs again with it.

## Open, with owners

- **What "read-only" permits** for an experimental release (decision 1):
  storing the proposal through the one result write, or showing it for the
  operator to accept. Owner: tushabe, with arindahills as code owner.
- **The M3 compatibility definition** (decision 4): arindahills signs off or
  replaces it.
- **The confirm step's binding** (decision 5): #411, resolved on 1 December
  2026 in the pull request that sets the assist step's destination to the
  provider (A3-12), by the route's requiring the step's digest. Kept here so the
  reviewers confirm the digest's coverage and that a ceremony without an
  acknowledgement is enough. Owner: tushabe, with arindahills as code owner.
- **Vendor terms and the model's classification** (decision 5): re-checked
  against the vendor's current pages at sign-off, and recorded in the
  evaluation packet with the date. Claude Sonnet 5.5's Covered Model status and
  retention page are not verified here (decision 5, 1 December 2026). Owner:
  whoever signs off.
- **Token ceiling and cost cap** (decision 6): A3-12 sets starting values,
  500,000 tokens and a cost of 1.00 (US dollars, priced from the vendor's
  published rates, in `PROVIDER_BUDGETS`,
  `src/lib/operations/assisted-wiring.ts`), to be tuned from the first runs.
  The per-organization cap (50) and the stale margin (ten minutes) are the
  A3-9 migration's (#386); each change is a new migration, and
  `src/lib/operations/__tests__/assistant-run.test.ts` fails while the
  page's copies of them differ from the function's. Owner: tushabe.
- **Whether a crashed run should free its operation** (decision 6, the
  reservation row). What happens today is not open: the A3-9 migration
  (#386) keeps an expired reservation as the operation's one run and counts
  it toward the cap, so a crash neither escapes the cap nor retries silently,
  and the operator starts a new investigation. What is open is whether to
  change that, so that an expired run can be replaced for the same
  operation. Owner: tushabe, with arindahills as code owner.
- **Manual baseline time** (decision 2): arindahills reports it once the
  manual arm is run, as `docs/investigation-cases.md` §5 describes.
- **Row shape and size** of the investigation view (decision 3): measured in
  A3-4 before A3-5 pins it.
- **The author's proposals inside decisions 1 to 6**, each marked "Proposed"
  where it stands, for the reviewers to confirm or change: the majority
  reading of "median" (decision 2); the fixed view-read tool, the
  calculation tool's input rule and the one-investigation scope (decision 3);
  the harness's separate consent (decision 5; settled on 1 December 2026 as one switch, so no longer open); the reservation row and its
  stale-row expiry, cooperative cancellation, operator-attested provenance and
  the access-removed test (decision 6); and, in the protocol, the per-case set
  score, running arm 2 twice, the numeric-rule requirement for a dimension,
  the no-pooling rule and the rule on editing the protocol after a first run.
  Owner: tushabe, with arindahills as code owner.
- **Continue (#376)** (decision 1): A3-7, A3-8 and A3-10 wait for it. Owner: the
  author of A3-8.

## Consequences

Better:

- **Proposed (decision 3):** the agent adds no read path. It reads one stored
  investigation through the interface ADR-007 built, and its one calculation
  takes only what that read returned.
- Every stop leaves a running operation, which a person can Cancel today and
  can Continue once #376 merges (A3-8 waits for it). No new failure code is
  added to an enum that cannot shrink.
- **Proposed (decision 6, the reservation row):** the cap on assisted runs
  holds under concurrent requests, and a crashed run counts toward it, so a
  looping failure meets the cap. A crashed run does not free its operation
  for another run: the A3-9 migration (#386) keeps the operation's one run
  used, so the operator starts a new investigation. Whether that should
  change is open (see "Open, with owners").
- What leaves the installation, to whom and under which terms is written
  down before any model runs, and an organization chooses it.

Worse, or to watch:

- ADR-007 decisions 1 and 2 are amended: a request now holds a loop of up to
  twelve model calls. If the gate re-check or the access re-read is skipped
  once, the run no longer notices revoked access; that is why decision 6
  names a test for it.
- A stored result can be well-formed and wrong, and holds the operation's one
  result slot. The remedy is a new investigation.
- Provenance is operator-attested. Nothing proves a stored result came from a
  run.
- MGM maintains its own tool loop, retries and error mapping.
- The decision to ship may rest on cases the builders have seen. The cases
  and their answers are public (#133 A3, `docs/investigation-cases.md`), so
  the evaluation measures what the harness does on known cases, not how it
  generalises; the evaluation packet says so.
- The per-organization cap and the run record need a migration, which is a
  code-owned, forward-only change under CLAUDE.md's migration rules.
- A crashed run holds one of its organization's cap slots until 24 hours
  after it started, like a run that finished, and repeated crashes can use
  the whole cap.
- A model that is not a Covered Model has the vendor's default retention;
  the installation accepts it by setting the key.

## Alternatives considered

- **A new `site-day-result/2` with a narrative.** Refused (decision 1): new
  codes reopen `fn_operation_result` and its caps for something no evidence
  yet shows is needed.
- **Failing the operation on a stop (new failure codes), or an automatic
  fallback to the deterministic result.** Refused (decision 1): an enum value
  cannot be removed, and a silent fallback hides that the agent did not run.
  Stopping and letting a person choose Cancel, or Continue once #376 merges,
  needs neither.
- **Showing the proposal for the operator to accept before it is stored.**
  Not chosen by D1, kept as the fallback reading of "read-only" (decision 1).
- **A separate calculation read by operation id.** Refused (proposed,
  decision 3): it would be a second read path outside the interface and its
  withholding.
- **A model-supplied path or view id in the view-read tool.** Refused
  (proposed, decision 3): it would let a model read any listed view in the
  organization.
- **Reading through `mgm mcp` and an `mgm_agent` migration in A3.** Deferred
  (decision 3, A3-16): in-process reading needs no grant and keeps A3 inside
  the operator's own session.
- **The Claude Agent SDK, or an agent framework as a dependency.** Refused for
  A3 (decision 4); the Vercel AI SDK is the possible later second adapter.
- **Requiring zero data retention.** Not required for A3 (decision 5).
- **Counting the cap at the end of a run.** Refused (proposed, decision 6, the
  reservation row): concurrent runs bypass it and a crash never records.
- **A background worker for the loop.** Refused here (ADR-007 decision 1:
  unattended work needs its own reviewed design).

## References

- #133: A3 (acceptance, the first-slice cases) and its status comments.
- ADR-007 decisions 1 to 9; ADR-008 decisions 7 and 8; ADR-001; ADR-006.
- `docs/investigation-evidence.md` §§ 2, 4, 5, 8, 10; `docs/investigation-cases.md`
  §§ 3, 5, 6; `docs/agent-evaluation.md`.
- `src/lib/gui/host/server/assistant-read.ts`, `src/lib/gui/assistant-reads.ts`,
  `src/lib/gui/host/server/contribution-schema.ts` (`ASSISTANT_READING`),
  `src/lib/gui/host/server/access.ts`, `src/lib/gui/host/server/agent.ts`,
  `src/lib/operations/investigator/index.ts`,
  `src/lib/operations/surface/investigation-model.ts`,
  `src/lib/runtime/client-limits.ts`, `packages/mgm-cli/src/mcp.ts`,
  `supabase/migrations/20261126210000_operation_result.sql`,
  `supabase/migrations/20261126190000_operation_records.sql`.
- M3: #37, #38.
