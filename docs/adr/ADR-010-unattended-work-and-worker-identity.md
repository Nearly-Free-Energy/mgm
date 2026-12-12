# ADR-010: Unattended work, and the identity of a worker

## Status: Accepted

Records the decisions of RFC #398 ("Credentials with no person behind
them"). Decisions 1 to 6 and 8 were accepted as recommended by dismasfriday
on 8 December 2026, reviewing as code owner in arindahills's place
([acceptance](https://github.com/Nearly-Free-Energy/mgm/issues/398#issuecomment-7528091368));
decision 7 was tushabe's, the same day, and #455 carried it into ADR-007.
Two of #398's open questions were settled with the acceptance (3 and 5,
decision 9 below); the others stay open, with owners.

This ADR **amends ADR-007 decisions 1 and 3**. Decision 10 below gives the
exact edits.

**Most of this ADR is not built yet.** It records a decided design. Where a
decision names a table, role, function or route, the work item that builds
it is named beside it. Until that item merges, the code does not do what
this ADR says. E2 was a spike and built nothing; E3 and E8 are built (#479
and #480, migrations `20261208120000` and `20261208170000`), and so is E6
(#462, migration `20261209100000`); E7 is this ADR (#477); E4 and E5
build the rest. The first application job, #454's `monitoring-evaluate`
(MON 5, #472, migration `20261209140000`), is built on E8. The work items are #398's E2 to E8:

| Item | What it builds |
|---|---|
| E2 (#458) | Phase 0: a spike on a local stack, done on 8 December 2026 ([results](https://github.com/Nearly-Free-Energy/mgm/issues/398#issuecomment-7533617147)). It changed nothing in the repository; its findings are folded into decisions 2, 3, 5 and 6 below. |
| E3 (#459) | Phase 1a: the worker tables, `WORKER_JOBS` and its SQL mirror, and `fn_worker_run_settle`. Built by #479. |
| E4 (#460) | Phase 1b: the role `mgm_worker`, its helper, the guard test, the dispatcher and the restore grant. |
| E5 (#461) | Phase 2: the retention duty, the shared retention pass and the re-issued `fn_operation_create`. |
| E6 (#462) | Phase 3: the workers view, with its flags, pause and resume. Built: `fn_worker_status`, `fn_worker_pause` and `fn_worker_resume` (migration `20261209100000`), the `org.workers` view at `/workers` and the `org.pause-worker` and `org.resume-worker` actions. |
| E7 (#463) | This ADR, and the edits to #133, ADR-007 and CLAUDE.md. |
| E8 (#464) | Phase 4: application jobs, `composeWorker`, `WORKER_ROUTES` and the scheduler's header secret. Built by #480. The first application job, Notifying's `notifying-deliver`, is built by #454's NTF 2 (#469, migration `20261209130000`); Monitoring's `monitoring-evaluate` is MON 5's (#472). |

## Context

Some work in MGM must run when nobody is signed in: a limit that holds on
a schedule, a retry, a pull that fills a table. At this commit MGM has one
such job and one piece of work that should be one:

- **Payment reconciliation.** pg_cron's `mgm-payments-reconcile` posts
  every five minutes to `POST /api/payments/reconcile-worker` with the
  `x-payments-worker-secret` header, read from Supabase Vault. The route
  runs on the service role, leases due attempts (`processing`,
  `attempt_count + 1`, `next_retry_at`), claims them with `FOR UPDATE SKIP
  LOCKED`, and dead-letters an attempt after 12 tries. It records
  `actor_kind = 'system'`.
- **Retention of investigation evidence.** The retention pass runs only
  inside `fn_operation_create`, in an operator's session
  (`20261126210000`, `20261130120000`). It ends running operations 90 days
  after creation and deletes ended ones 90 days after they end. So 90 days
  is a minimum, not a maximum: an installation where nobody opens a new
  investigation keeps its evidence, tenant meter readings included, until
  someone does (`docs/investigation-evidence.md` § 8).

ADR-007 decision 1 asked for "its own reviewed design for worker identity,
queueing and settlement" before unattended work is built, starting from two
fixed points: a new role value with its own row-level-security helper, and
the scheduled, leased worker pattern payment reconciliation uses. #398 is
that design. #455 (merged 8 December 2026) narrowed decision 1's A3 bullet
so that a worker that runs no model, reads no view for an assistant and
acts for no person may be built before A3 ends, under #398's design.

Unattended work comes in two shapes, and the decisions below treat them
separately:

- **A database job** only reads and writes the database. pg_cron starts
  it, it runs inside the database as the role `mgm_worker`, and it holds
  no token and no secret. The retention duty is the first.
- **An application job** needs MGM's own code: a provider call, an
  OpenEMS read, a stored credential decrypted. The scheduler calls an MGM
  route with a header secret, as the payments worker is called. The first
  two are #454's `monitoring-evaluate` and `notifying-deliver`.

A worker is not a person and does not pretend to be one. It never holds a
`user_roles` row, an `auth.users` account or a session, so it never
appears where people are counted.

## Decision

1. **A worker's role is a Postgres role, `mgm_worker`, not a `user_role`
   value.** (RFC #398 decision 1; built by E4, #460.)
   - A `user_roles` row names a person, so a worker would need an
     `auth.users` account to hold one. Application code and SQL count
     every role but `tenant` as staff (`staffRoles`,
     `staff_access_accounts`, `fn_list_visible_users`), so a worker row
     would be counted as staff everywhere. `ALTER TYPE … ADD VALUE` cannot
     be undone.
   - Its row-level-security helper is `worker_can_access_org(_org_id
     UUID) RETURNS BOOLEAN`: `SECURITY DEFINER STABLE`, `search_path =
     public, pg_temp`, owned by `postgres`. It is true when the
     transaction-local setting `mgm.worker_id` names an `mgm_workers` row
     that is not ended and not paused, whose scope is `_org_id` or the
     installation. A worker counts as paused only while `paused_until` is
     in the future, never by `paused_at` alone, so the helper and the
     dispatcher test the same condition. It reads no `auth.uid()`.
   - The helper is used only in policies written `TO mgm_worker`. It
     touches no existing policy and widens nothing for `authenticated`,
     `anon` or `mgm_agent`.
   - Keying on a setting is sound only while two things hold: only
     `postgres` can become `mgm_worker`, and PostgREST passes no
     client-chosen setting through. If either changes, revisit the helper.

2. **The payments pattern is kept for scheduling, claiming and the failure
   limit. The lease is kept only where work crosses to the application. A
   database job's identity is `mgm_worker`, not the service role.**
   (RFC #398 decision 2.)
   - Every job is scheduled by pg_cron, one entry per job, and claims its
     own rows with `FOR UPDATE SKIP LOCKED`.
   - A database job claims and settles in one transaction, so it has no
     lease: a crash rolls back both, and the next tick takes the rows
     again. A pg_cron command is one transaction, so a run is one bounded
     batch and the schedule, not a loop, clears a backlog. Phase 0 (E2,
     #458) tried the alternative, a non-definer procedure that commits
     per batch: it runs, but cannot be bounded, since a cron command that
     sets the time bound first is one implicit transaction block and the
     procedure's `COMMIT` then fails. So one batch per tick stands.
   - An application job crosses an HTTP hop, so it leases one run from
     `mgm_worker_runs`. A worker holds at most one live lease: a second
     lease is answered `busy` and records nothing. A lease outlives the
     run's time bound. (E8, #464.)
   - Each job has a failure limit: after a per-job count of failed runs in
     a row, the worker is flagged on the workers view. It is not paused,
     so it recovers when the cause clears.
   - The identity of an application job is #398's open question 1. It is
     still open in general. #454 decision 5 answered it for #454's two
     jobs only (see "Open, with owners").

3. **What `mgm_worker` may reach.** (RFC #398 decision 3; E4, #460.)
   - The role is `NOLOGIN NOINHERIT`, a member of no role, created with
     the same guard as `mgm_agent` (`20261126160000`): the migration stops
     if an existing role of that name can log in, has another attribute
     or is a member of a role.
   - It is granted to `postgres` only, `WITH SET TRUE, INHERIT FALSE`,
     never to `authenticator`. No token reaches it: PostgREST switches only
     to roles granted to `authenticator`, and the access-token hook sets
     only `authenticated` or `mgm_agent`. Only code already running as
     `postgres`, pg_cron's dispatcher, can `SET LOCAL ROLE mgm_worker`. On
     Supabase this leaves exactly two membership rows, both with member
     `postgres` (phase 0): the creator's implicit row (grantor
     `supabase_admin`, `ADMIN` true, `SET` and `INHERIT` false) and the
     explicit grant (grantor `postgres`, `SET` true, `ADMIN` and `INHERIT`
     false). The guard test pins exactly these two rows. It reads
     `pg_auth_members`, or signs in as the role it tests: `SET ROLE` in a
     `postgres` session is judged against the session user and proves
     nothing.
   - **No table grant at all** in the first version. A later job that
     reads a table gets, together: `SELECT` on it (by column where a
     column is outside its job), a permissive `FOR SELECT … TO
     mgm_worker` policy through `worker_can_access_org`, and a
     `RESTRICTIVE` policy `TO mgm_worker` through it too, so a later
     policy that names no role cannot widen the worker's reach.
   - **Never a table write.** The billing triggers and audit functions
     written before this role trust every role but `authenticated` and
     `anon` (`20261118130000`, `20261120130100`, `20261124160000`,
     `20261124170000`). A write granted to `mgm_worker` would pass their
     checks. Writes go through definer functions that check the worker
     themselves. If a job ever needs a direct write, those triggers are
     re-issued first with the roles they trust listed by name.
   - **The dispatcher is trusted, and the worker row is a switch and an
     attribution, not an authentication.** The dispatcher runs as
     `postgres`, its session user, so SQL in that session could `RESET
     ROLE`, and `mgm.worker_id` is whatever the dispatcher sets. The role
     bounds what a job's code can reach while it runs, and names the job
     in `pg_stat_activity` and the logs. It is not a boundary against the
     dispatcher, which is reviewed in its migration and executable by no
     API role.
   - A guard test, `worker_role.test.ts`, reads the catalogs as
     `agent_role.test.ts` does. It pins the role's attributes and
     membership; who holds it; the schemas it may use (`public`,
     `pg_catalog`, `information_schema` and pg_net's `net`); what it may
     write through any grant, `PUBLIC`'s included, against a
     `PUBLIC_WRITES` list; its table and column grants in every schema
     (none in the first version); the definer functions it may execute;
     the policies that name it; that it may run every function and read
     every column a policy on a table it reads calls; that no default
     privilege names it; and that `fn_auth_access_token_hook` can never
     set it.
   - **Grants depart from CLAUDE.md's definer convention.** The helper
     and each database job's function `REVOKE EXECUTE … FROM PUBLIC,
     anon, authenticated, service_role` and grant `mgm_worker` alone,
     since no person or key may call them. The dispatcher
     (`fn_worker_dispatch`), `fn_worker_run_settle` and the internal
     retention pass are granted to no role and run only as their owner.
   - **An application job's functions** are granted as open question 1
     decides for that job. That includes E8's lease and lease-settle
     functions (#464), which the job's route calls: to `service_role`
     under option (a), otherwise as E8 decides. `fn_worker_run_settle`
     stays granted to no role either way; the lease-settle function calls
     it as its owner.

4. **Scope.** (RFC #398 decision 4.)
   - Database jobs are built (E4, E5).
   - Application jobs are built in phase 4 (E8) for their first
     consumers, #454's `monitoring-evaluate` and `notifying-deliver`.
   - Organization jobs (a worker for one organization, enabled, paused or
     ended by that organization's managers) are designed, not built. The
     likely first, the `tenant_usage_days` fill from #197, is an
     application job.
   - Out of scope: a credential an outside system holds and presents to
     MGM (an integration token), attestation of evidence captured without
     a person, any unattended assistant, and #133 A6b's delegated control
     of field devices. A worker never gains a device action by being
     enabled. Billing-period closure stays a person's, in every mode.

5. **A worker is a row, and every change and run is recorded.** (RFC #398
   decision 5 and § 2, § 4; E3, #459.)
   - `mgm_workers`: `id`, `job`, `scope_type` (`org` or `installation`),
     `org_id` (set exactly when the scope is `org`, by a CHECK), `label`,
     `created_by`, `created_at`, `paused_at`, `paused_by`, `paused_until`,
     `ended_at`, `ended_by`, `failures_in_a_row`, and `cron_settled_runid`,
     the highest pg_cron `runid` of the worker's cron job already settled
     (decision 6, phase 0). One worker per job and
     organization, and one per installation job: `UNIQUE NULLS NOT
     DISTINCT (job, org_id)`. RLS on, with one `FOR SELECT … TO
     authenticated` policy: `user_can_access_org(org_id)` for an
     organization worker, `is_super_admin()` for an installation worker.
     No API role writes it.
   - `mgm_worker_events`: `worker_id`, `action` (`created`, `enabled`,
     `paused`, `resumed`, `ended`), `actor_user_id` (NULL for a
     migration's creation and for a pause that lapses), `paused_until`,
     `at`. The same read policy. `mgm_plugin_audit_log` is not used: its
     `org_id` is NOT NULL and its `action` allows only `enabled` and
     `disabled`.
   - `mgm_worker_runs`: one row per run, with start, end, outcome
     (`succeeded`, `failed` or `skipped`) and counts, and the lease
     columns application jobs use. It is the attribution record for work
     with no person, readable by whoever can read the worker. Runs are
     kept 90 days.
   - A worker holds no secret. Nothing outside the database can present
     itself as one.
   - **Duties** are installation workers. The migration that adds a duty
     creates its worker row and its `created` event; code-owner review of
     that migration is the approval. A super admin may pause a duty for at
     most 24 hours and resume it sooner. A lapsed pause is recorded as
     `resumed`, with no actor, by the next run's settlement, or by a pause
     or resume that finds it (E6, migration `20261209100000`). Nobody may
     end a duty: a limit that can be switched off is not a limit.
     `docs/releasing.md` and the restore runbook resume each duty at the
     end of their steps.
   - The person-facing functions, `fn_worker_pause` and `fn_worker_resume`
     now (and `fn_worker_enable` and `fn_worker_end` with organization
     jobs), follow the shape of ADR-008's end functions: `SECURITY
     DEFINER`, called with the person's own client, deciding the caller by
     `auth.uid()` alone and so granted to `authenticated` only, checking
     reach themselves (`is_super_admin()` for a duty), refusing a
     tenant-only caller, and each a described action. Unlike those, they
     write an `mgm_worker_events` row in the same transaction.
   - A pause takes effect at the next run: the dispatcher, or an
     application job's route, reads the worker row on every run. A run
     already started finishes its one transaction, bounded by its time
     bound. No token outlives a pause.

6. **Running and settling.** (RFC #398 § 4.6 to § 4.8.)
   - **Jobs are listed in code.** `WORKER_JOBS`
     (`src/lib/runtime/worker-jobs.ts`, code-owned) gives each job its
     plugin, scope, kind (database or application), schedule, failure
     limit, behaviour while its plugin is off, and `repeat: "safe"`. A
     database job's entry names its function and time bound; an
     application job's names its route and time bound. SQL mirrors it
     with a CHECK on `mgm_workers.job` and `fn_worker_job_spec(_job)`, an
     IMMUTABLE function no API role may run; a test fails while the two
     differ. (E3.)
   - **A job does exactly its job, and runs no action.** Actions are what
     a person or a client sends. So every `humanOnly` action, and every
     other action, is closed to a worker. No billing, payment initiation,
     role, tenant-access, mail-settings or device-setting change is a job.
   - **Safe to repeat.** A repeated run writes no record twice. The one
     allowance is a message sent through an outbox: a repeated run may
     send it again, but it always ends recorded as sent, failed or
     dropped.
   - **The dispatcher** (`fn_worker_dispatch`, E4) is `SECURITY INVOKER`,
     owned by `postgres`, executable by no role but its owner, so it runs
     as pg_cron's `postgres`. It first settles earlier runs of its own cron
     job that pg_cron recorded as `failed` (the time-bound bullet below).
     Then it reads the worker row. If the worker is
     paused, ended, or its plugin is off with `skip`, it records a
     `skipped` run. Otherwise it sets `mgm.worker_id`
     transaction-locally, does `SET LOCAL ROLE mgm_worker`, calls the
     job's function inside a block that catches its error, does `RESET
     ROLE`, and records the run.
   - **One function settles every run**, `fn_worker_run_settle` (E3),
     executable by no role, called by the dispatcher and by an
     application job's lease settlement. It writes the run record,
     increments `failures_in_a_row` for a failed run and resets it for a
     successful one, records a lapsed pause's `resumed` event, and deletes
     run records older than 90 days, a bounded number per call. So the
     failure limit holds for application jobs whether or not the
     dispatcher is built.
   - **A run's time bound is set in its cron command**, before the
     statement starts: `SET LOCAL statement_timeout = '<job's value>';
     SELECT public.fn_worker_dispatch('<job>')`, with the value from
     `WORKER_JOBS` (phase 0). A `SET` clause on the function does not
     bound the statement already running, and the bound cannot go on the
     role, since the command runs as `postgres`. A run that exceeds it
     aborts its whole transaction (`WHEN OTHERS` does not catch
     `query_canceled`), so it records nothing itself. The next run of the
     worker reads `cron.job_run_details` for its own cron job, takes the
     rows with `status = 'failed'` above `cron_settled_runid`, settles
     each through `fn_worker_run_settle` as `failed` (`statement_timeout`
     when the message carries Postgres's statement-timeout phrase, which a
     database test pins, `cron_failed` otherwise), moves the watermark,
     and then does its own work. This needs `cron.log_run` on and the run
     details kept between two runs; the flag below covers the rest.
   - **A worker that has stopped running is flagged.** The workers view
     flags a worker with no recorded run (of any outcome) within three
     times its schedule's interval, worked out when the view is read. A
     paused worker still records `skipped` runs, so a pause does not raise
     it. This catches a timed-out run, a cron entry lost in a restore, and
     pg_cron stopped.
   - **While its plugin is off**, a job declares `skip` (the run is
     recorded as skipped and does nothing) or `run`. `run` is allowed only
     for jobs that end or remove. For an installation application job,
     `skip` applies per organization, and a step that only ends or
     removes may still run across all organizations. After the plugin is
     turned back on, the next run starts fresh, counted from the newest
     `mgm_plugin_audit_log` row that turned it on, never from
     `mgm_plugins.updated_at`.
   - **Limits.** #259 § 2's per-person-and-client limit does not apply: a
     worker is no person or client. A run is bounded by its function's
     row bounds, its time bound, its schedule and its failure limit.
   - **Restore and release.** pg_cron jobs are not in the export, so the
     backup-and-restore runbook re-creates each worker's cron entry, as it
     does `mgm-payments-reconcile`. `roles.sql` leaves out grants to the
     roles Supabase manages, so
     `supabase/scripts/restore-managed-schema-objects.sql` re-makes `GRANT
     mgm_worker TO postgres WITH SET TRUE, INHERIT FALSE`. That grant
     works only while `postgres` holds `ADMIN` on the role, as it does when
     `postgres` created it (phase 0). If a superuser applies `roles.sql`,
     the role is re-created without that, the grant fails, and with it the
     whole single-transaction restore; E4 (#460) makes the script stop
     with a clear error in that case. Each duty's runbook and release
     steps come with the duty.

7. **Rules for an application job.** (RFC #398 § 5; E8, #464.)
   - pg_cron posts with `net.http_post` to `/api/workers/<job>` with the
     scheduler's own header, never `Authorization: Bearer` (middleware
     reads every bearer header as a client token).
   - The header secret identifies the installation's scheduler, never a
     worker. It is kept in Supabase Vault and the deployment's settings,
     as the payments secret is, and documented in `docs/setup.md` by E8.
   - The route leases one run, checks the worker row on that request, and
     acts for that run's worker only, within the run's time bound.
     Settling the lease calls `fn_worker_run_settle`.
   - `composeWorker` opens one scope for one worker and one organization,
     with `audience: "worker"`. An installation job opens one scope per
     organization it works on, after asking `mgm_plugin_enabled_for_org`
     for that organization. Each capability plugin's
     `requireOrganizationAudience` refuses the worker audience unless the
     plugin opts in for named jobs. No existing composer accepts a worker:
     `authorizeOrganization` and `authorizeTenant` need a person, and that
     stays so.
   - `composeWorker` is not in `route-surface.test.ts`'s `COMPOSERS`. It
     is generic, and a `run` job would pass the plugin check through it.
     So a worker route is an `UNGATED_WRITES` entry, with its reason.
   - `WORKER_ROUTES`, in `src/lib/runtime/`, lists the worker routes and
     is pinned by a test, like `AGENT_ROUTES`. Middleware reads its public
     paths from it. Each job's route is owned by its plugin through the
     catalog's `routes`, released in `released-routes.ts`, and listed in
     `service-role-session-check.test.ts` under a new kind, `worker`; in
     `UNDESCRIBED_WRITES` as `permanent` ("no person sends it"); in
     `OWN_PAGES_EXEMPT_WRITES`, since it authenticates with its own header
     secret; and in `UNGATED_WRITES`. Each entry has its reason and, where
     the list asks for one, its "Wrong once …" clause. A job's own entries
     come with that job's work, not with E8.
   - No new caller kind: the scheduler is not a token, so `caller.ts`,
     `bearer.ts`, `roles.ts` and `@/lib/auth/access` do not change.

8. **The retention duty is the first database job, and `fn_operation_create`
   keeps its pass.** (RFC #398 decisions 6 and 8; E5, #461.)
   - Tenant meter readings in stored evidence need a hard maximum. This
     reopens #255 Q6 (delete on write, with no maximum).
   - A new migration moves the retention pass out of `fn_operation_create`
     into `fn_operation_retention_pass()`: `SECURITY DEFINER`, executable
     by no role, returning its counts and the age of the oldest row still
     eligible. Its bounds and its two partial indexes are unchanged.
   - It has two callers. `fn_operation_create` is re-issued to call it,
     unchanged in effect, so create keeps today's minimum path and a
     paused or failing duty never loosens what holds today. The duty's
     function, `fn_worker_operation_retention()`, granted to `mgm_worker`
     alone, checks that `mgm.worker_id` names the active retention duty
     and calls the same pass, so the two cannot disagree.
   - The duty runs every five minutes, one pass per run, and declares
     `run`: the operations plugin is off by default, stored investigations
     stay readable while it is off, and the limit must hold for them too.
   - It takes its candidates `FOR UPDATE SKIP LOCKED` and takes no budget
     lock, since a deletion only lowers the counted bytes. So it never
     waits for a capture, result or transition, and leaves a held
     operation to a later run.
   - `operation_result.test.ts`'s bound and query-plan checks move to the
     internal function, with a check that create still calls it.
   - Each run records the age of the oldest row still eligible. If it is
     more than a day, the worker is flagged, as a failure is.

9. **Settled with the acceptance** (RFC #398 open questions 3 and 5).
   - **The hard maximum is 181 days from an operation's creation**, to
     start with. Running operations still expire 90 days after creation,
     ended ones are still eligible 90 days after they end, and the duty
     allows up to a day of backlog before the worker is flagged. 90 days
     after an operation ends stays a minimum. A shorter maximum needs
     running operations to expire sooner, which changes O4; it is revisited
     if 181 days is judged too long for tenant readings.
   - **Workers show on an installation-level view for a super admin**,
     under the core plugin `organization-directory` (E6, #462, built:
     `org.workers` at `/workers`, migration `20261209100000`). It shows
     each worker, its pause, its last run and its flags: failures in a row
     at the job's limit, the oldest eligible row more than a day old, and
     no recorded run within three schedule intervals. The view and its
     `pause` and `resume` actions belong to a core plugin because the
     retention duty runs while operations is off, and the GUI host
     disables an off plugin's actions. The actions are
     `installation: "only"`, `humanOnly: true` and `repeat: "safe"`, each
     with a repeat case; they are described actions, so they need no
     `UNDESCRIBED_WRITES` entry. The GUI contract had installation views
     already; what E6 added is that such a view, shown to a super admin,
     may link its own plugin's `installation: "only"` actions with a
     prefill (ADR-006 decision 13), so the view offers Pause or Resume on
     each duty's row.
   - How E6 reads what the database does not show an API role: the
     failure limit through `fn_worker_status`, a definer function granted
     to `authenticated` alone that calls `fn_worker_job_spec` as its owner
     and answers the database's `now()` with the rows, so every age is
     judged on the database's clock; the schedule from `WORKER_JOBS`,
     since the database holds none (`worker-jobs.test.ts` fails for a
     schedule the view cannot read an interval from); and the oldest
     eligible row's age from the newest succeeded run's counts, under the
     key `oldest_eligible_seconds`, which a job that keeps a bound by its
     schedule (the retention duty, E5) writes on each succeeded run. The
     view judges that age at the time of the check: the reported age plus
     the time since that run ended (`checked_at` minus
     `oldest_eligible_at`), so a backlog that builds while the worker is
     paused or skipping is flagged.
   - A worker is named by its job and organization in `fn_worker_pause`
     and `fn_worker_resume` (`_org_id` NULL for a duty). Pausing a worker
     whose pause is active changes nothing and answers `already_paused`;
     to change a pause's end, a person resumes and pauses again, so every
     change of a pause is a `paused` event with its actor. A lapsed pause
     either function finds is recorded as settle records one: `resumed`
     with no actor, stamped when it is cleared (the column's default), so
     the event is stamped the same way whichever of the three finds it; the
     pause's own end stays in its `paused` event. The caller's own `paused`
     or `resumed` event is stamped at the call (`clock_timestamp()`), so a
     pause that clears a lapsed pause is recorded after that pause's
     `resumed` event and the log, read in order of time, ends paused.

10. **Edits to ADR-007 and #133.** (RFC #398 decisions 1, 2, 7 and 8.)
    - ADR-007 decision 1, its unattended-work bullet: "a new role value"
      becomes "a new database role (not a `user_role` value)", and after
      "the scheduled, leased worker pattern payment reconciliation already
      uses" it adds "(its scheduling, claiming and failure limit, and its
      lease where work crosses to the application; the identity a worker
      runs as is set by the unattended-work RFC, #398)". #398 decision 7
      was already carried into its A3 bullet by #455; this ADR leaves that
      bullet as #455 wrote it.
    - ADR-007 decision 3, its exception for the retention pass: the pass
      becomes one internal function with two callers, create and the
      retention duty (decision 8 above).
    - #133's invariants get the same two edits as decision 1. #133 is an
      issue, not a file, so the edit is made on the issue by its owner.

## Open, with owners

These are #398's open questions that the acceptance did not settle.

- **Database identity of an application job** (open question 1). Options:
  (a) the service role with definer functions that take the leased
  worker's id and check it; (b) a direct database connection from the route
  that switches to `mgm_worker`; (c) a token for `mgm_worker` from an
  issuer still to be chosen. Decided per consumer, against its needs. For
  #454's two jobs, #454 decision 5 accepted (a), for those jobs only: each
  route holds the service role anyway, to decrypt a microgrid's OpenEMS
  credential or an organization's mail password, and their worker
  functions are granted to `service_role` alone and refuse a call outside a
  live lease. Owner: tushabe.
- **Payment reconciliation** (open question 2). Whether it moves onto a
  worker identity and `actor_kind = 'worker'`. Recommended: leave it as it
  is until open question 1 is settled for it. Owner: tushabe.
- **A notice when a worker is paused, enabled or ended** (open question 4).
  Recommended: none for duties, since the view shows a pause; an email to
  the organization's managers for organization jobs, decided with the first
  one. Owner: tushabe.
- **The audit actor of a worker.** A job that writes `billing_audit_log` or
  `payment_events` records `actor_kind = 'worker'` and `actor_ref` = the
  worker's id, after a migration widens the `actor_kind` CHECK from `00041`
  and `00064`. No job decided here writes those tables, so the widening
  waits for the first that does. `'system'` stays for the payments worker.
- **Attestation.** An unattended capture of evidence needs a server-held
  attestation first (`docs/investigation-evidence.md` § 2 and § 12). No job
  here captures evidence. The run record is what a later attestation would
  sign. Owner: tushabe, when an unattended capture has a consumer.

## Consequences

Better:

- Investigation evidence, and the tenant meter readings in it, has a hard
  maximum age, checked by a run record rather than assumed.
- A database job holds no token and no secret, and no API caller can
  become its role. What it may execute is pinned by a guard test, as
  `mgm_agent`'s is.
- Every run, and every change a person makes to a worker, is recorded. A
  worker that fails, falls behind or stops running is flagged on one view.
- Application jobs, starting with #454's, get one set of rules for their
  route, their lease and their failure count, instead of each copying the
  payments worker.

Worse, or to watch:

- The dispatcher is trusted code running as `postgres`. The role bounds a
  job's reach only while the dispatcher is correct, so the dispatcher's
  migration is a code-owner review.
- A run that exceeds its time bound is recorded only by the worker's next
  run, from `cron.job_run_details`. If `cron.log_run` is turned off, the run
  details are purged between runs, or Postgres changes its timeout message
  (a database test pins it), the "no recorded run" flag is what shows it.
- A restore must re-create each worker's cron entry and the grant to
  `postgres`, or every duty stops silently until the flag shows it.
- Paused duties must be resumed after a release or a restore, or the
  24-hour bound resumes them.
- An application job on the service role (open question 1, option (a))
  gives up the narrow grant surface of `mgm_worker`. Its worker functions'
  lease check makes every write belong to a recorded run, but it does not
  narrow the key: anyone holding the service-role key can open a lease and
  then write, so the key itself stays the boundary.

## Alternatives considered

- **Per-organization API tokens, the ones #241 removed.** Right for an
  outside system calling MGM; there is no such consumer. For work MGM
  schedules itself, they add a secret to store, rotate and revoke, scope to
  an organization rather than a job, and reached the database through the
  service role, so the database could not tell what a token was allowed.
- **A `user_role` value and an `auth.users` account per worker.** It gives
  `auth.uid()`, but the worker would appear on the Users page, be counted
  as staff, need a sign-in no one receives, and could not be removed from
  the enum.
- **The service role with definer functions that take `_worker`.** Simple,
  and the payments shape, but the service role bypasses row-level security
  and is reachable by anyone holding its key. Rejected for database jobs;
  it is open question 1's option (a) for application jobs.
- **Supabase Auth's OAuth server with a client that has no person.** Its
  token endpoint does not support `client_credentials`, and a token with no
  person would break `auth.uid()`-keyed helpers.
- **Tokens MGM signs with the project's legacy JWT secret.** The project
  signs with ES256, and MGM's own resolver accepts ES256 only.
- **Vercel Cron instead of pg_cron.** On the free plan it runs about daily,
  its secret arrives as a bearer header that middleware refuses, and it
  still needs a route.
- **Keep delete on write only.** No new identity, but 90 days stays a
  minimum with no maximum.

## References

- RFC #398 and its acceptance; work items #458 to #464.
- ADR-007 (agentic operation and the model data boundary), decisions 1 and
  3; #455 (its decision 1 amended for workers that are not agents).
- ADR-008 (sign-in for clients that are not a browser), decisions 4, 5, 7
  and 9; #274 (`mgm_agent`).
- #255 (`docs/investigation-evidence.md`), Q6; #133 (the agentic operation
  roadmap).
- RFC #454 (Monitoring and Notifying), the first application jobs.
- `docs/payments-rollout.md` (the payments worker and its secret).
