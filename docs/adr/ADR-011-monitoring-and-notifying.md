# ADR-011: Monitoring and Notifying

## Status: Accepted

Records the decisions of RFC #454 ("Monitoring and Notifying: MGM detects a
site's conditions and notifies its operators"). Decisions 1, 2, 3 and 8
were tushabe's, on 8 December 2026. Decisions 4, 5, 6, 7 (its remaining
parts), 9, 10 and 11 were accepted as recommended by dismasfriday the same
day, reviewing as code owner in arindahills's place
([acceptance](https://github.com/Nearly-Free-Energy/mgm/issues/454#issuecomment-7528091974)).
dismasfriday also answered open question 2 (no).

Decision 2's hand-over was amended on 12 December 2026 by tushabe (an
escalation is handed over only when it raises the incident's severity),
and so was the battery-voltage detector of RFC #454 § 4.2 (a reading at
rest counts toward opening). Both decisions are recorded in comments on
#454 and built by MON 7a (#474, migration `20261213100000`); the RFC's
body was not edited, so its § 4.2 battery-voltage row ("while
discharging") and its § 4.3 hand-over ("each transition's notice") still
read as before, and this ADR is what holds. See "Amendments" below.

It builds on RFC #398 (ADR-010): Monitoring's and Notifying's jobs are the
first application jobs that ADR-010 describes, and this ADR answers #398's
open question 1 for those two jobs only.

**Most of this ADR is not built yet.** Phase 1's pure code (`readSiteNow`
and the first four detectors, MON 2 and MON 3) is built, by pull request
#456 (`src/lib/monitoring/`), and so are Notifying's records (NTF 1),
its surface (NTF 3), its delivery job (NTF 2), Monitoring's records (MON 4),
Monitoring's scheduled check (MON 5), Monitoring's surface (MON 6), the
battery detectors' rules and levels (MON 7a) and meter voltage (MON 7b),
as the table says; nothing else is. It records a
decided design. Each part names the work item that builds it, and until
that item merges the code does not do what this ADR says:

| Item | What it builds |
|---|---|
| MON 2 (#466) | `readSiteNow` on `MeteringProvider`, with the OpenEMS and fixture providers. Built by #456. |
| MON 3 (#467) | The detector registry and the first four detectors. Built by #456. |
| NTF 1 (#468) | Notifying's catalog entry, tables, registries, topic CHECK, email channel and person-facing functions, and `fn_notifying_enqueue`. Built by #481. |
| NTF 2 (#469) | The `notifying-deliver` worker, its route, claim, settle, retries, retention and heartbeat. Built, with migration `20261209130000`. |
| NTF 3 (#470) | The subscriptions page, the `notifying.delivery` watcher and Notifying's actions, with the test send's limit. Built, with migration `20261209120000`. |
| MON 4 (#471) | Monitoring's catalog entry, tables, rule function and health read. Built by migration 20261209110000; the database accepts the gateway-offline and grid-outage detectors, and MON 7 adds the battery ones. |
| MON 5 (#472) | The `monitoring-evaluate` worker, its route, `fn_monitoring_apply`, the handoff, the `monitoring.incident` topic and the heartbeat. Built, with migration `20261209140000`; the hosting-region measurement of decision 3 is left for the first deployment. |
| MON 6 (#473) | Monitoring's views, watchers, action and pages. Built, with migration `20261212180000`. |
| MON 7 (#474) | The battery detectors' levels, and meter voltage. The battery part (7a) is built, with migration `20261213100000`; meter voltage (7b) is built, with migration `20261213110000`. |
| MON 8 (#475) | This ADR, `docs/setup.md` and CLAUDE.md. |
| MON 9 (#476) | The parallel run, the outside check of both heartbeats, and retiring the separate service. |

Both jobs also need #398's phases 1a and 4 (E3, #459, and E8, #464), and
its phase 3 (E6, #462) before either runs in production.

## Context

Nearly Free Energy, which maintains MGM, runs outage alerts today as a
separate service outside MGM: a monitor that polls the OpenEMS backend and
a notifier that emails a fixed list. It has its own copy of the backend
credentials, its own recipients and its own mail settings, and nothing in
MGM shows whether it runs or whether its mail arrives.

MGM already has most of the parts:

- Metering's provider registry reads a microgrid's backend with its stored
  credential. It has no read of present values per gateway.
- `metering.edge-status` and `metering.connection` show offline gateways
  and an unreachable backend, but only inside a signed-in person's request,
  from a cached read.
- `sendNotice` sends mail for an organization through its own sender, else
  the deployment's.
- pg_cron calls a route with a header secret for the payments worker, and
  ADR-010 generalizes that into application jobs.
- A signal of kind `alarm` shows a person what needs them.

Missing: a fresh, provider-neutral read of present values; evaluation and
delivery with no person signed in; memory of what has been seen; rules per
microgrid; who is told, a notice record and a delivery record with retries;
and a sign that checking or sending has stopped.

Capabilities are named as behaviours, and a plugin is named for what it
does. "Alerts" covers several behaviours with different owners: detecting
grid outages and monitoring equipment health (Monitoring), monitoring
device connectivity (Metering, unchanged), diagnosing device faults
(Investigations, unchanged) and notifying customers and operators
(Notifying).

## Decision

1. **Two plugins, named for their behaviours.** (RFC #454 decision 1.)
   - **Monitoring** (name and alias `monitoring`, gate code
     `monitoring_disabled`), `provides: ["Detect Grid Outages", "Monitor
     Equipment Health"]`. It owns the detectors, their state, the
     incidents, the rules per microgrid and the `monitoring-evaluate` job.
     Its dependencies are community management and metering, not
     Notifying. It works with Notifying off: incidents then show only in
     MGM. (MON 4.)
   - **Notifying** (name and alias `notifying`, gate code
     `notifying_disabled`), `provides: ["Notify Customers & Operators"]`.
     It owns subscriptions, the outbox, the channel registry and the
     `notifying-deliver` job. It depends on the organization directory. It
     is general-purpose: it knows nothing of incidents, and later
     producers of notices use the same outbox. (NTF 1.)
   - `provides` is typed against `MGM_CAPABILITIES`
     (`src/lib/plugins/bundled.ts`, #457), which already holds all three
     names. Metering keeps device connectivity, and Investigations keeps
     diagnosing device faults; an incident links to that day's
     investigations.
   - **Both are off by default**, as the tenant app, the operations plugin
     and the assistant are. Monitoring makes MGM read an organization's
     backend on a schedule, and Notifying makes MGM send mail in its name
     on a schedule; a missing row must not do either for every
     organization. For each, the SQL list in `mgm_plugin_enabled_for_org`,
     the plugin-name CHECKs and `fn_mgm_set_plugin_enabled` change in the
     same commit as its catalog entry.
   - **What each reaches of the other.** Monitoring's code imports one
     Notifying module, the topic contract (`@/lib/notifying/topics`). Its
     SQL calls one Notifying function, `fn_notifying_enqueue`, and its
     incident page's loader calls one more with the person's own client,
     `fn_notifying_source_counts`. Notifying imports nothing of Monitoring
     and calls none of its functions. A boundary test pins both
     directions.
   - Each has a composer that runs `authorizeOrganization`, refuses while
     its plugin is off and joins `COMPOSERS`: `composeMonitoring` and
     `composeNotifying`. `composeMonitoringReader` asks no gate and hands
     out only the read of stored incidents, as `composeOperationsReader`
     does, so it stays out of `COMPOSERS`.

2. **The handoff: one transaction for a transition and its notice.**
   (RFC #454 decision 2; MON 5, NTF 1.)
   - `fn_monitoring_apply` hands a transition's notice to Notifying in the
     same database transaction as the transition, by calling
     `fn_notifying_enqueue` itself, and only while
     `mgm_plugin_enabled_for_org(org, 'notifying')` is true. It hands over
     every opening and every resolution, and an escalation only when it
     raises the incident's severity (amended 12 December 2026). Every
     escalation still updates the incident in MGM: a battery charge
     falling through several warn levels moves the incident's level and
     `escalated_at` at each one, and is mailed once more only when it
     reaches the reserve (critical). So an incident sends at most three
     notices: opened, escalated, resolved (RFC § 5.4). SQL decides it, by
     the severity the incident held before, under the row lock the apply
     already takes, so it holds for every detector whatever the job sends.
   - The dedupe key is the incident and the event. It stays unique
     because a severity only rises, and only from warn to critical, so an
     incident hands over at most one escalation. A third severity, or one
     that may fall, would need the escalation keyed by its severity
     (`<incident>:escalated:<severity>`). Before the amendment a second
     escalation of one incident came back as the first's stored notice,
     so the critical mail of a drain through several warn levels was never
     sent.
   - `fn_notifying_enqueue` is granted to no role (decided on #454): its
     only caller is `fn_monitoring_apply`, which calls it as its owner, so
     the service role cannot call it directly. It still refuses a call
     that does not name the worker of a live lease, or whose worker's plugin is not the topic's producer
     (the topic's namespace is that plugin's alias). It inserts the notice
     and its deliveries, or returns the notice already stored for that
     dedupe key.
   - It answers `skipped`, writing nothing, when Notifying is off, rather
     than raising, so turning Notifying off never rolls an incident back.
     Any other refusal raises and rolls that microgrid's transition back;
     the run records the microgrid as failed, stamps its last attempt time
     (`fn_monitoring_mark_attempt`, on a row of its own that exists before
     the first evaluation) and goes on.
   - The route parses each notice's facts and labels against its topic's
     shape before calling `fn_monitoring_apply`, so a malformed notice
     fails its microgrid there rather than reaching the outbox.
   - So a transition and its notice are committed together or not at all.
     A hand-over from the route after the commit could lose a notice or
     send one for a rolled-back incident.
   - **Topics.** A producer registers a topic in the root registry
     `noticeTopics`: its id, namespaced by the producer's alias
     (`monitoring.incident`); its producing plugin; its title (a short
     noun phrase, fixed copy, 1 to 60 characters, that the subscriptions
     page and the `notifying.delivery` watcher show; added by NTF 3, #470);
     its audience; its events (`opened`, `escalated`, `resolved`); the closed shape of its
     facts (numbers and codes) and labels (the few display names it
     declares); and its renderer, a pure function with fixed copy.
     Notifying renders at send time, after parsing the facts and labels;
     a notice that does not parse is settled `failed` with `notice_invalid`
     and never sent with partial copy.
   - Topics are mirrored by a SQL CHECK on the `topic` column of the
     subscriptions and notices tables, and a test fails while the
     registered topics and the CHECK differ. NTF 1 creates the CHECK with
     no topic; MON 5 adds `monitoring.incident` to both sides in one
     commit.
   - `monitoring.incident`'s copy names the microgrid, the condition, the
     level and threshold and the times in the microgrid's zone, with a
     link to the incident's page. Never the vendor's text, a tenant's
     name, a meter's name or a sign-in link.

3. **Two jobs, and only one reads sites.** (RFC #454 decision 3.)
   - `monitoring-evaluate` (Monitoring, every two minutes; MON 5) and
     `notifying-deliver` (Notifying, every minute; NTF 2) are installation
     duties under ADR-010: each migration creates the worker row, its
     `created` event and its pg_cron entry, which reads the route's URL and
     the scheduler's header secret from Vault. A super admin may pause
     either for at most 24 hours; nobody ends them.
   - Their routes are `POST /api/workers/monitoring-evaluate` and `POST
     /api/workers/notifying-deliver`. Each leases one run (answered `busy`
     while another run of the worker holds a live lease), checks the
     worker row, and works within its time bound.
   - `monitoring-evaluate` takes the microgrids due for a check, longest
     unattempted first, in organizations where Monitoring is on, and opens
     one `composeWorker` scope per organization. In it, it reads present
     values through `meteringSiteReader`, runs the microgrid's enabled
     detectors and calls `fn_monitoring_apply` once per microgrid. A read
     that fails is a `gateway-offline` input, not a failed run. A
     microgrid on which no detector runs (every rule off) is not read; it
     is applied with no evaluation, which closes as `unchecked` an
     incident left open from before Monitoring was last turned on and
     moves it to the back of the order. An incident open when its rules
     were turned off stays open until #493.
   - `notifying-deliver` first runs its retention pass, across every
     organization, then takes the organizations with deliveries due,
     where Notifying is on, one scope per organization. It claims
     deliveries with `fn_notifying_claim`, renders and sends each through
     its channel, and settles each with `fn_notifying_settle`. It reads no
     site and decrypts no OpenEMS credential; sending decrypts the
     organization's mail password inside `sendNotice`.
   - Phase 0 measured one run of two gateways at about 0.4 s warm and
     1.2 s cold. A function's duration and the scheduler's call timeout
     are measured from the hosting region in MON 5.

4. **Both jobs build on ADR-010's slice.** (RFC #454 decision 4.) They are
   #398 application jobs, not stand-alone service-role workers. They need
   #398's phases 1a (the worker tables, `WORKER_JOBS` and
   `fn_worker_run_settle`, which keeps their failure counts and run
   records) and 4 (application jobs), and phase 3 (the workers view and
   pause) before either runs in production. They do not need the
   `mgm_worker` role, its dispatcher or the retention duty.

5. **Their database identity is the service role, with worker functions
   that check a live lease.** (RFC #454 decision 5; #398 open question 1,
   option (a), for these two jobs only.)
   - Each route must hold the service role anyway: reading a site decrypts
     a microgrid's stored OpenEMS credential, and sending decrypts an
     organization's mail password. Another identity would be added
     without removing that one.
   - The worker functions the routes call, `fn_monitoring_apply`,
     `fn_monitoring_mark_attempt`, `fn_notifying_claim` and
     `fn_notifying_settle`, with NTF 2's `fn_notifying_due` (the
     organizations with deliveries due or failing) and `fn_notifying_prune` (the
     retention pass), are `SECURITY DEFINER`, `REVOKE EXECUTE … FROM
     PUBLIC, anon, authenticated` and grant `service_role` alone.
     `fn_notifying_enqueue` is granted to no role (decision 2). Each
     refuses a call that does not name the worker of a live lease, so
     every incident, notice and claimed delivery belongs to a recorded
     run. That records, it does not narrow: anyone holding the key can
     open a lease and then write, so the key itself stays the boundary,
     as it is for payments.
   - Each route is its job's only caller, and takes no id from its
     request: which microgrids to read and which deliveries to send come
     from the database. Each is owned by its plugin through the catalog's
     `routes`; released in `released-routes.ts`; listed in
     `WORKER_ROUTES`, which makes it a public path in middleware; in
     `service-role-session-check.test.ts` under the kind `worker`; in
     `UNDESCRIBED_WRITES` as `permanent` ("no person sends it"); in
     `OWN_PAGES_EXEMPT_WRITES`, since it authenticates with its own header
     secret; and in `UNGATED_WRITES`, because an installation job has no
     single organization to gate and asks `mgm_plugin_enabled_for_org` for
     each organization it takes work from.
   - Both declare `skip` in `WORKER_JOBS`, which for an installation job
     applies per organization. Their retention passes run across all
     organizations whatever their state, since they only remove: each
     entry's comment says its retention step ignores `skip`, and a test
     shows a disabled organization's old rows are still pruned (decided on
     #454).
   - Both declare `repeat: "safe"` in the sense ADR-010 allows for an
     outbox: a repeated evaluation opens no incident twice and hands over
     no notice twice, and a delivery may be sent again but always ends
     recorded as sent, failed or dropped.

6. **`readSiteNow` on Metering.** (RFC #454 decision 6; MON 2.)
   - A new optional method of `MeteringProvider`, answered by the
     microgrid's provider: grid voltage per phase; battery charge, voltage
     and power with its direction; each gateway's connection state. Each
     value carries the time the source gave it. A value the source did not
     give is absent, never zero. A provider without the method leaves the
     microgrid counted as not checked, never as healthy.
   - It is uncached. The OpenEMS provider fills it from one channel-values
     request per gateway and the status request. `metering.edge-status`
     keeps its own cached reader, unchanged.
   - Which devices it reads comes from the microgrid's registered devices,
     chosen as the daily operations view chooses them (`pickSiteSources`),
     so no channel address is fixed.
   - In a worker scope it is reached only through `meteringSiteReader`, a
     service Metering provides there for `monitoring-evaluate` by name
     (added to `REQUEST_SERVICES`). Its one method, `readSiteNow`, is bound
     to the service client and answers only for microgrids of the scope's
     organization that the run took from the database. The full metering
     capability, which needs a person, is not provided into a worker
     scope.

7. **Subscriptions are per person, per organization and per topic.**
   (RFC #454 decision 7; NTF 1.)
   - `notifying_subscriptions` holds `user_id`, `org_id`, `topic`,
     `minimum_severity` and `channel`. A person subscribes themself, and
     only for an organization they are staff of. Nobody subscribes anyone
     else, and nobody's address is shown to another person. A person reads
     their own rows.
   - A topic declares its audience. Only `staff` is built. Registering a
     topic with any other audience throws at root build until a later RFC
     decides a tenant audience and its consent.
   - **Every send re-checks the recipient.** The claim re-reads the
     recipient's `user_roles` rows: a `super_admin` row, or an
     `org_manager` row with `scope_type = 'org'` and `scope_id` the
     organization, which is the test `user_can_access_org` makes. A removed
     manager stops receiving at once. If `user_can_access_org`'s meaning
     ever changes, this re-check changes with it; a test checks the two
     agree for each fixture user.
   - Critical incidents are not sent to super admins without a
     subscription (open question 2, answered no).

8. **Existing mail stays where it is.** (RFC #454 decision 8.)
   Invitations, tenant-access notices and sign-in mail stay on core
   `sendNotice`, outside any plugin gate. Notifying's `email` channel
   sends through `sendNotice`, so it gets the organization's sender and
   the deployment's fallback with no new mail code.

9. **Both signals for an offline gateway** in the first release. (RFC #454
   decision 9.) With Monitoring on, an offline gateway shows as Metering's
   live `metering.edge-status` signal and as an incident: one answers "now,
   for this viewer", the other "since when, for everyone". Revisited after
   the parallel run.

10. **Meter voltage names no meter in mail.** (RFC #454 decision 10; MON 7.)
    A `meter-voltage` notice gives a count and a link; the page names the
    meters to staff who may read them, since a meter may be named after its
    tenant. How MON 7b builds it is under "Amendments".

11. **Retention is 400 days** (RFC #454 decision 11) for resolved
    incidents, and for settled notices and their deliveries, each deleted
    a bounded number per run of its job. A year can be compared with the
    one before, and an incident's notice counts stay readable as long as
    the incident. Deliveries still unsettled in an organization where
    Notifying has been off for 7 days are settled `dropped` by the same
    pass.

### The design these decisions rest on

- **Detectors** are pure functions: the present reading, the stored state
  and the rule's parameters in; the next state and at most one transition
  (`opened`, `escalated`, `resolved`) out. They register into the root
  registry `monitoringDetectors`. The first are `gateway-offline`
  (critical), `grid-outage` (warn), `battery-charge` (warn; critical at or
  under the rule's reserve level, `reservePct`) and `battery-voltage` (warn
  below its warn level, critical below its critical one, counting every
  reading that is not charging, at rest included; amended 12 December
  2026);
  and `meter-voltage` (warn below its warn level, critical below its
  critical one, per meter, with one summary incident on the site that
  mails; MON 7b, see "Amendments"). Every detector needs N readings in a
  row to open or resolve, treats a missing, stale or implausible value as
  no reading, opens one incident per condition with a quiet period before
  it opens again, and has thresholds that cannot fire refused when a rule
  is saved.
- **Rules.** `monitoring_rules`, one row per microgrid and detector, with
  `enabled` and `params` held to the detector's schema. Staff read it
  through one `FOR SELECT … TO authenticated` policy via
  `user_can_access_microgrid`, as the operations tables are read, and
  change it only through `fn_monitoring_set_rule`; no API role writes it
  (decided on #454). `gateway-offline`
  and `grid-outage` have defaults and are on when the plugin is. The
  battery and meter detectors have no default levels, since they follow a
  site's equipment, and stay off for a microgrid until someone enters its
  levels. A microgrid on which every detector is off this way has no
  condition judged, by choice: its rules page says Monitoring is off for
  it, and the `monitoring.checking` watcher gives it no signal (MON 6,
  #473; `src/lib/monitoring/rules-on.ts` decides it as the scheduled check
  does, and the job does not read such a microgrid's site). The rules page
  warns, without refusing, while a grid outage rule is on with its restore
  level above 250 V, since a site's supply may never reach it and the
  outage would then not end on its own; MGM stores no supply voltage, so
  the level is fixed.
- **Incidents.** `monitoring_incidents` holds a closed, numbers-only
  `facts` object per detector, readable by staff through one `FOR SELECT …
  TO authenticated` policy via `user_can_access_microgrid`; no API role
  writes it, and guard triggers allow only resolution and escalation. A
  partial unique index `NULLS NOT DISTINCT WHERE resolved_at IS NULL`
  keeps one open incident per condition, site-level ones included. An
  incident is never closed by hand: it resolves as `recovered`, or as
  `unchecked` when checking stopped. `monitoring_detector_state` has no
  policy and no API grant, and neither has `monitoring_microgrid_attempts`,
  which holds when each microgrid was last attempted.
- **Outbox.** `notifying_notices` (unique on organization, topic and
  dedupe key) and `notifying_deliveries` (one per notice and subscription
  whose minimum severity the notice meets) have no policy and no API
  grant. A delivery is claimed `FOR UPDATE SKIP LOCKED` with a lease, and
  after 8 failed attempts is `failed` for good. Deliveries about one
  source go to one subscriber in order. A delivery whose subscription is
  gone, or whose recipient fails the re-check, is settled `dropped`.
- **While a plugin is off.** With Monitoring off, evaluation stops for
  that organization, stored incidents stay readable, and on re-enable
  state from before is treated as absent and incidents left open resolve
  as `unchecked` with no notice. With Notifying off, Monitoring hands over
  no notice, and on re-enable deliveries created before are dropped:
  nothing queued is sent late. Both take the re-enable time from the
  newest `mgm_plugin_audit_log` row that turned the plugin on, never from
  `mgm_plugins.updated_at`.
- **Person-facing functions.** `fn_monitoring_set_rule`,
  `fn_notifying_subscribe`, `fn_notifying_unsubscribe`, the test send
  (`fn_notifying_test_send`),
  and the surface reads `fn_monitoring_health`,
  `fn_notifying_health` and `fn_notifying_source_counts` decide their
  caller by `auth.uid()`, so, like the operations functions, they `REVOKE
  EXECUTE … FROM PUBLIC, anon, service_role` and grant `authenticated`
  alone. Each checks the caller's access (`user_can_access_microgrid` or
  `user_can_access_org`) and, where it writes, the plugin. The surface
  reads return times or counts only.
- **Knowing that they work.** The `monitoring.checking` watcher signals a
  microgrid not checked for ten minutes, or whose provider cannot read
  present values, or whose read was skipped because Metering is off, or
  that has no gateway, which is the test `fn_monitoring_due` takes a
  microgrid by, so no microgrid is both taken by the check and reported as
  having nothing to check. A microgrid with every rule off gets no signal. The
  `notifying.delivery` watcher signals a topic with no subscriber, a
  delivery failed for good in the last seven days, or a delivery due for
  more than ten minutes, by the heartbeat's rule below (one waiting for its
  next retry is not due). The workers view flags each job's failures.
  And two optional heartbeats leave MGM: `MGM_MONITORING_HEARTBEAT_URL`,
  requested by `monitoring-evaluate` after each completed run, and
  `MGM_NOTIFYING_HEARTBEAT_URL`, requested by `notifying-deliver` after
  each completed run while deliveries are not stuck (a due delivery more
  than ten minutes old, a delivery waiting for a retry after a failed
  attempt for more than ten minutes while nothing was sent in the
  organization in the last ten, or a run that attempted sends and sent
  none). They
  are the one sign that still works when the scheduler, the application or
  the database is down (`docs/setup.md`).
- **Surface.** Monitoring: the incidents and incident pages and the rules
  page under a microgrid, the `monitoring.incidents` and
  `monitoring.checking` watchers, and the `monitoring.set-rule` action.
  Notifying: the subscriptions page under an organization, the
  `notifying.delivery` watcher, and the `notifying.subscribe`,
  `notifying.unsubscribe` and `notifying.send-test` actions. The test send
  goes straight through the channel and is limited per person per day in
  the database: the test-send function, `fn_notifying_test_send`, counts
  each send in a small table with no policy and no API grant,
  `notifying_test_sends`, which it alone writes (decided on #454; migration
  `20261209120000`, five a person per UTC day). No view or watcher carries
  `agent: "read"`.

## Amendments

- **12 December 2026, tushabe, recorded in comments on #454 (the RFC's
  body is unchanged); built by MON 7a (#474, migration
  `20261213100000`).**
  - Decision 2: an escalation is handed to Notifying only when it raises
    the incident's severity (above). `battery-charge` mails when it opens,
    when it reaches its reserve and when it ends; a further warn level
    updates the incident in MGM only, and its page calls `escalated_at`
    "Last level change" for that detector.
  - RFC § 4.2's `battery-voltage` row: a low pack voltage counts toward
    opening on every reading that is not charging, at rest or
    discharging, not only while discharging. A low voltage at rest is the
    clearer sign of a pack drained toward its cut-off (#456 review note
    3), and a slow drain under the provider's idle band (50 W) is no
    longer missed. It still resolves only on charging readings.
  - `battery-voltage` reports its pack voltage as `packV` (1 to 1500 V),
    so `voltageV` keeps one meaning, the grid's (0 to 500 V). It judges
    only pack voltages in the rule's own band, half the cut-off to twice
    the warn level within 1 to 1500 V, so a value in another unit is no
    reading rather than a voltage that is never low.
  - Saving a battery rule is never refused for the site's data (#456
    review note 2). The rules page warns at once when the microgrid has
    no battery device the check can read, and, once the check has run,
    when it has read the site for 30 minutes since the rule was last
    changed, or since its last usable reading, with nothing usable since
    (`fn_monitoring_coverage`, a person-facing read of counts and times).
    A refusal would need a live read of the site inside the person's
    request, with the stored credential and a vendor's latency.
  - On the pilot's SRNE driver `ess0/ActivePower` is the battery's DC
    power and `ess0/BatteryVoltage` is in mV, read from NFE's OpenEMS
    source (#456 review notes 1 and 2); the OpenEMS provider now reads the
    pack voltage as mV. Its sign, positive while discharging, follows the
    validated comment in `SrneEssImpl.java`; the battery current channel's
    own text in `SrneEss.java` says the opposite. `battery-voltage` takes
    its direction from that sign alone. A live reading at the pilot on
    14 December 2026 (#510) confirmed both: `ess0/BatteryVoltage` read
    51 171 to 54 464 mV over the day, and `ActivePower` and
    `BatteryCurrent` were negative while the battery charged and positive
    while it discharged. The comment on `getOpenEmsSiteNow` gives the
    source paths and the readings.

- **MON 7b (#474, migration `20261213110000`): how meter voltage is
  built, for review on its pull request.** These follow from RFC #454 and
  decision 10 and change no decision above; the RFC's body is unchanged.
  - Which meters (RFC § 4.1): the house meters the daily operations view
    reads on the microgrid's day of the check (`pickSiteSources`: the
    readable consumption meters linked to a tenant that day), by id, at
    most 200, so an incident and that day's chart read the same devices.
    The worker reads the day's tenant links as device ids only, on the
    job's client, and stores only device ids. It reads them, and the
    meters, only on a microgrid where this rule runs; a failed read of the
    links costs this detector its meters for that check (judged as no
    data), not the rest of the site's read.
  - A meter's voltage is the highest of its phases (`VoltageL1`..`L3`, as
    `grid-outage` reads the grid meter), not OpenEMS's `Voltage`, which a
    three-phase driver averages over phases a single-phase house leaves at
    0 V. A reading outside 20 to 500 V is no reading, so the detector finds
    low voltage, not houses without power (`gateway-offline` and
    `grid-outage` cover a site gone dark). The pilot's tenant meters run
    CHINT DDSU666, a single-phase driver: read live on 14 December 2026
    (#476), each meter's `VoltageL1` equalled its `Voltage`, in mV, and
    the other two phases had no value.
  - Decision 10's count: each meter is its own condition and its own
    incident, which hands no notice over; `fn_monitoring_apply` refuses a
    meter's transition that carries notice facts, so the database holds
    the decision. The site subject is a summary, the one incident that
    mails: level-triggered, open while any meter that gave a usable
    voltage within ten minutes (`MAX_GAP_MS`) is open, critical once any
    such meter is critical, ended when none is. Its facts give how many
    meters are at the level it names (at critical, the meters below the
    critical level) and the lowest voltage read below the level among them
    on that check (none when none of them read below it), never a meter;
    more meters at its level than on the previous check is a same-severity
    escalation, recorded and not mailed (decision 2 as amended), and its page calls
    `escalated_at` "Last change of level or count". So a sag across a site
    mails at most opened, critical and resolved per subscriber per quiet
    period. A meter that goes silent (its voltage under 20 V, its gateway
    offline) or leaves coverage stops counting toward the summary, and its
    own incident stays open, as no data, until #493 decides what ends an
    incident nothing evaluates any more. So the summary can end while such
    a meter is still low: its resolution counts them (`metersSilent`), and
    its mail then says that many low meters stopped reporting, not that
    every low meter is back.
  - The summary's page lists its meters' incidents by overlapping open
    spans (no parent column), one line per incident, open ones first, named from `devices.name` with the person's
    own client; the view declares a `meter_` key prefix, so no assistant
    mark can be added to it, and nothing is granted to `mgm_agent`.
  - Residual, accepted with decision 10: on a microgrid with one meter, a
    count of one and the lowest voltage point at one tenant for anyone who
    knows the site.
  - `fn_monitoring_apply` takes up to 256 evaluations a microgrid (it took
    64), and the plan keeps within it: a meter no longer covered whose
    condition is closed is not evaluated, a subject that is not a meter is
    never left out, and open meters come first.

## Open, with owners

- Whether an incident may offer "investigate this day" as an action, and
  for which detectors (RFC #454 open question 1). Owner: tushabe, with the
  Investigations work.
- The first channel after email, as a provider plugin of Notifying (open
  question 3). Owner: tushabe.
- A lost phase on a three-phase supply raises nothing, since `grid-outage`
  opens only when every readable phase is below its floor (open question
  4). Recommended: a later detector, `grid-phase-loss`, designed after the
  parallel run; not in phases 1 to 3. Owner: tushabe.
- Whether the incident's signal replaces Metering's for an offline gateway
  while Monitoring is on (decision 9), after the parallel run.

## Consequences

Better:

- An organization's staff are told, by email, when a site loses the grid,
  runs low on battery or stops reporting, and when it recovers, with no one
  signed in, and the same incidents show in MGM.
- A failed delivery, a check that stopped and a job that stopped are each
  visible, inside MGM and, through the heartbeats, outside it.
- Notifying is a delivery path later producers reuse: tenant notices, a
  digest, billing reminders.
- The separate service, with its own copies of the backend credential and
  mail password, can be retired (MON 9), once both heartbeats are
  configured against an outside check and each has been seen to alert
  while its job is paused (RFC #454 § 9).

Worse, or to watch:

- Both jobs run on the service role. The lease check in each worker
  function makes every write belong to a recorded run, but it does not
  narrow the key: anyone holding the service-role key can open a lease and
  then write. The key itself stays the boundary, as it is for payments, and
  a worker function added without the check would not even record it.
- The recipient re-check copies `user_can_access_org`'s test for another
  person. A change to that helper's meaning must change the re-check, which
  its test catches only for the fixture users.
- A notice may be sent twice after a crash between send and settle.
- An organization with Monitoring on and nobody subscribed gets incidents
  in MGM and no mail; the `notifying.delivery` watcher says so.

## Alternatives considered

- **One Alerting plugin.** It would lock notifying inside alerting, so the
  next producer of notices would depend on it or build a second outbox, and
  an organization could not see incidents without scheduled mail.
- **Three plugins.** The two detecting plugins would share one site read,
  one job, one incident table and one switch's state, needing a third owner.
- **Everything inside Metering or Investigations.** Metering would more
  than double, with no separate switch. Investigations' tables are written
  by a signed-in person about a finished day; an incident is about now and
  is written by a worker.
- **One job, owned by Notifying, that also evaluates.** Notifying must not
  depend on Monitoring.
- **Notifying reads incidents itself.** It would depend on each producer's
  tables, and could miss a notice or send one for a rolled-back change.
- **Run the existing watchers on a schedule.** A watcher's contract is a
  signed-in person's request with no memory between runs.
- **Keep and repair the separate service.** It stays a second reader with
  its own credentials, invisible to any other organization.
- **Have the gateway push alerts.** A site that loses power or its uplink
  cannot report its own failure.
- **Move invitations and sign-in mail into Notifying.** It would put
  sign-in mail behind a switch an organization can turn off.

## References

- RFC #454 and its acceptance; work items #465 to #476; pull request #456
  (phase 1).
- RFC #398 and ADR-010 (unattended work and the worker identity).
- ADR-006 (the GUI contract), ADR-007 decisions 6 and 7 (what may reach a
  model).
- #457 (`provides` and `MGM_CAPABILITIES`).
