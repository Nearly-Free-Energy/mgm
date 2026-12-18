# MGM Cordis runtime

MGM is organized as Cordis plugins. This document describes how those plugins
are loaded and how a request reaches them. Code lives in `src/lib/runtime/`.

## Two lifetimes

**Platform (one per server process).** `getMgmRuntime()` lazily creates one
root `Context` per Node process (one per warm Vercel function instance) and
loads the platform plugins into it:

| Plugin | Provides | Injects |
|---|---|---|
| `mgm-catalog` | `mgmCatalog` — the bundled plugin catalog (`src/lib/plugins/bundled.ts`) | — |
| `mgm-gate` | `mgmGate` — organization resolution + per-org plugin enablement | `mgmCatalog` |
| `mgm-surface` | `mgmSurface` — capability GUI contributions and installed GUI metadata, checked when they register (`src/lib/gui/host/server/surface-registry.ts`) | `mgmCatalog` |
| `<gui name>` | installs a compiled-in GUI's metadata (`src/gui/meta.ts`, `guiInstallPlugin`) | `mgmSurface` |
| `<capability>-surface` | contributes a capability's GUI navigation, and later its views and actions (`src/lib/<capability>/surface-plugin.ts`, contributing `src/lib/<capability>/surface.ts`), one plugin each for `organization-directory`, `community-management`, `metering`, `billing`, `payments`, `tenant-app`, `operations`, `notifying` and `monitoring` | `mgmSurface` |
| `metering-providers` | `meteringProviders` — registry of metering provider factories | — |
| `openems-metering` | registers the `openems` factory | `meteringProviders` |
| `fixture-metering` | registers the `synthetic` factory (site samples, per-meter energy series and the demonstration meters' billing readings, ADR-005), only while `MGM_METERING_FIXTURES` is on (`src/lib/metering/fixture/plugin.ts`) | `meteringProviders` |
| `payment-providers` | `paymentProviderRegistry` — registry of payment provider factories | — |
| `pesapal` | registers the `pesapal` factory | `paymentProviderRegistry` |
| `mail-transports` | `mailTransports` — registry of mail transport factories, keyed by the settings' kind (RFC #186) | — |
| `smtp` | registers the `smtp` factory (`src/lib/email/smtp/`) | `mailTransports` |
| `notice-topics` | `noticeTopics` — registry of notice topics (`src/lib/notifying/topics.ts`, RFC #454 § 4.6); a root service, filled by producers' platform plugins; Monitoring's registers `monitoring.incident` (MON 5, `src/lib/monitoring/incident-topic.ts`). A topic gives its id, producing plugin, title (a short noun phrase, fixed copy, 1 to 60 characters, that the subscriptions page and the `notifying.delivery` watcher show), audience, events, the shape of its facts and labels, and its renderer. It refuses a topic whose audience is not `staff`, whose id is not namespaced by its producer's alias or that has no title of 1 to 60 characters, which stops the root build. `src/lib/notifying/__tests__/registries.test.ts` fails while its ids and the topic CHECKs of the newest migration differ | — |
| `notice-channels` | `noticeChannels` — registry of notice channels (`src/lib/notifying/channels.ts`, RFC #454 § 4.7); a root service. The same test compares its ids with the channel CHECKs | — |
| `notifying-platform` | registers the `email` channel, which sends through core `sendNotice` with the root's `mailTransports` (`src/lib/notifying/email-channel.ts`); Notifying's surface contribution is `notifying-surface`'s (NTF 3, #470) | `noticeChannels`, `mailTransports` |
| `monitoring-detectors` | `monitoringDetectors` — registry of Monitoring's detectors (`src/lib/monitoring/registry.ts`, RFC #454 § 4.2); a root service, not a request one | — |
| `monitoring-platform` | registers the bundled detectors and the `monitoring.incident` topic (`src/lib/monitoring/platform-plugin.ts`) | `monitoringDetectors`, `noticeTopics` |
| `model-providers` | `modelProviders` — registry of model providers (`src/lib/assistant/model/providers.ts`); a root service, not a request one, and empty until a provider registers | — |
| `anthropic-model` | registers the `anthropic` provider only while `MGM_ANTHROPIC_API_KEY` is set and usable and `MGM_ANTHROPIC_MODEL` (default `claude-sonnet-5-5`) is a usable model name (`src/lib/assistant-models/anthropic-plugin.ts`); the provider carries its model and the run identity a run record names it by, the credential is held in an opaque `ModelCredential` that only the Messages API adapter reads, and registration makes no network call. The assisted step's harness is built from this registry (`src/lib/operations/assisted-model.ts`): the provider's while one is registered, the scripted double while none is | `modelProviders` |
| `community-management`, `metering`, `billing`, `billing-review`, `payments`, `tenant-app` | capability *plugins* (loaded per request, see below) | `mgmRequest` + the platform services they need |

Platform plugins hold no request data, organization credentials, or database clients. The one credential one holds is the installation's own model key (`anthropic-model`, from the server's environment, kept in an opaque `ModelCredential` that prints as a placeholder); if a platform plugin comes to hold an organization's credential, revisit this.
A mail transport is built for one send from settings its caller has already
authorized and decrypted (an organization's email sender, read by
`PUT /api/organizations/[id]/email-sender` after its access check); the
registry keeps only the factories. Organization senders carry notices only,
never sign-in links or codes (RFC #186 decision 5).
Provider factories receive the client of whoever asks for a provider:
normally the request's Supabase client, so RLS applies to the caller. One
caller passes a service-role client after its own check instead: the tenant
app's usage source
(`src/lib/tenant-app/infrastructure/usage-source.ts`). A tenant's own client
reads no `microgrids` or `edges` row, so the usage source builds the unit's
microgrid's provider on the service role, after `composeTenantApp` has
authorized the unit, for the microgrid `fn_tenant_home` named and the device
rows the tenant's own client returned. The shared-use days (see "The
tenant app" below) are not read there: the tenant's own client asks
`fn_tenant_shared_meter_days`, which answers only the unit's own tenant and
returns dates only, never whose. If that read ever moves back to the
service role, or the function returns a tenant id or takes ids, revisit
it. A new
caller that builds a provider on the service role needs the same reasoning,
and a listing in `service-role-session-check.test.ts`. Adding a second metering
source or payment provider is a new platform plugin that registers into the
existing registry; nothing in billing or the routes changes. Metering plugins
register a factory and an optional `supports(client, microgridId)` selector
that reads their own configuration through the caller’s RLS-scoped client.
Billing uses `forRequest(client)` and does not choose a vendor; the Operations
day asks `select(client, microgridId)` for the provider's name, the same
choice `forRequest` makes. Exactly one
matching provider is required; ambiguous selections fail closed. OpenEMS is
the compatibility fallback for existing microgrids. A configured non-fallback
provider takes precedence, and selection errors never fall back silently.

A provider may also implement `getDeviceEnergySeries`: kWh per local day or
local hour for each meter, null where the source has no value, never a
substituted zero (`src/lib/metering/energy-series.ts` lays out the buckets
and refuses a range it cannot read with 400). The OpenEMS provider reads it
with `queryHistoricTimeseriesEnergyPerPeriod` in the microgrid's zone, with
values keyed by edge and channel, since a component id such as `meter0`
repeats on every edge. It always asks for hours: NFE's backend stamps an
hourly bucket with the end of its hour, and its daily buckets are UTC days
(03:00 to 03:00 in Kampala), so a local day is the sum of its local hours,
null when an hour that has ended has no value. The backend returned the
first two hourly buckets of any range empty in the RFC mgm#197 spike, so the
read runs from the day before the requested start to the day after its end,
and the provider drops those days before it returns. The synthetic provider
generates each meter's figures from the meter, the day and a fixed seed
(`src/lib/metering/fixture/meter-energy.ts`).

The `synthetic` provider serves a microgrid whose edges all have ids starting
`SYNTHETIC-EDGE-`. It refuses a microgrid that mixes them with real edges
(409), generates site samples, meter energy series and billing readings
only for devices on such edges (billing readings only for the
demonstration meters, `src/lib/metering/fixture/demo-readings.ts`), and
marks what it produces as synthetic, which the Operations day shows in a
banner.
While the setting is off, nothing registers it and the edge registration
route refuses those ids (400). Only that route refuses them, not the
database (`docs/setup.md` § "Synthetic site data").

**Request (one per API call).** Authenticated composers call
`authorizeOrganization()` to authenticate and check organization access,
except the tenant app's, which calls `authorizeTenant()` (see "The tenant
app" below). `openOrganizationScope()` is a low-level constructor accepting
an already authorized request; it does not authenticate or authorize. The
capability plugins take its `organizationId` and `roles` as organization
access their composer authorized, except billing-review, whose composer
passes no roles and whose plugin reads only through RLS, and the tenant
app's scope, which carries no organization access (below). The request's
`audience` says which: `"organization"` unless the composer opens the scope
with `{ audience: "tenant" }`, as only `composeTenantApp` does, and a request
object already carrying another audience is refused rather than relabelled.
Public payment callers establish their separate bearer-token/notification
verification boundary.
It creates an *isolated* child context of the root. Isolation gives the request its own `mgmRequest`, capability and
registry slots, so concurrent requests on one warm instance never share a
capability. The request scope plugin provides `mgmRequest`; capability plugins
are then loaded into that child and declare `inject: ["mgmRequest", ...]`.
Disposing the scope fiber unloads every capability that injected it — Cordis
does the cascade — and each capability's `isActive` guard turns false, so a
reference retained after the request cannot write.

The composers are thin adapters over `openOrganizationScope()`. They differ
in what they check before opening the scope, and a route must supply whatever
its composer does not:

| Composer | Authenticates and checks org access | Refuses a disabled plugin |
|---|---|---|
| `composeCommunityManagement`, `composeMetering` | yes (`authorizeOrganization`) | yes: `409`, or `503` when plugin state cannot be read |
| `composeBilling` | yes | yes: `409`, or `503` when plugin state cannot be read |
| `composeOperations` | yes | yes, reads included: `409 operations_disabled`, or `503` when plugin state cannot be read |
| `composeNotifying`, `composeMonitoring` | yes | yes, reads included: `409`, or `503` when plugin state cannot be read |
| `composeErpnext` | yes | yes: `409 erpnext_disabled`, or `503` when plugin state cannot be read |
| `composePayments` | yes | new checkouts only, in the Payments capability (see "Payments" below) |
| `composePaymentsPublic` | no — no user session; see below | new checkouts only, in the Payments capability |
| `composeBillingReview` | no | no |
| `composeTenantApp` | yes, as the unit's tenant, not as staff (`authorizeTenant`) | yes, reads included: `409`, or `503` when plugin state cannot be read |

Staff, here and below, is not a role: it means holding a `user_roles` row
whose role is not `tenant`, now (`src/lib/roles.ts`, `docs/entity-model.md`
§ "Roles"). `staff_access_accounts` is the history of who ever did.

The composers that refuse a disabled plugin check access first, so a caller
without it gets `401`/`403` and learns nothing about the plugin. A code's
prefix is the plugin's name with hyphens as underscores (`codePrefix` in
`gate.ts`): `community_management_…`, `tenant_app_…`.
`composeCommunityManagement`, `composeMetering`, `composeBilling` and
`composeOperations` then
read plugin state with `isPluginEnabledForOrg`, the read the gate makes,
and refuse with the gate's codes and copy before opening any scope:
`409 <plugin>_disabled` while the plugin is off, `503 <plugin>_gate_unavailable`
when its state cannot be read. The per-plugin helpers (`isBillingEnabled`
and the rest) would not do: supabase-js answers a failed read with
`{ error }` rather than rejecting, and they read that as disabled. `compose-fail-closed.test.ts`
compares each refusal with the gate's for the same client and checks that no
scope was opened.

The plugin can be turned off between composition and a write, so the
capabilities behind those composers read its state again before they
act: `requirePlugin` in `src/lib/billing/capability.ts` before each billing
write, `requirePlugin` in `src/lib/metering/capability.ts` before each
metering write or provider call, `requirePlugin` in
`src/lib/operations/capability.ts` before each investigation write (create,
capture, result, cancel; its reads ask nothing), and `requireCommunityPlugin` in
`src/lib/community-management/operations/shared.ts` before each community
write. They read through their Supabase repository, which also uses
`isPluginEnabledForOrg` and rejects when the state cannot be read, and refuse
with the same `409` or `503` before anything is written or called. Every
bill generation the billing capability runs writes, so each re-checks; the
bill engine's preview runs only through `composeBillingReview`, whose route
gates itself (below). The capabilities' unit tests
check that each method in their `WRITES` / `GATED` tables re-checks before it
acts; the tables are kept by hand, so a new gated method is covered only once
it has a row there. `compose-fail-closed.test.ts` also writes through each
composed capability with the plugin turned off after composition, or its
state unreadable at the re-check, and compares the refusal with the gate's.

**Investigations.** `composeOperations({ supabase, organizationId })` composes
the operations capability (`src/lib/operations/`, #133 A2-11, ADR-007
decisions 2 and 3) for a signed-in member of the organization's staff. It runs
`authorizeOrganization` first, so a tenant-only account, another
organization's manager and a missing session are refused before the plugin is
asked, reads the gate's state with `isPluginEnabledForOrg` (`409
operations_disabled`, or `503 operations_gate_unavailable` when it cannot be
read, never a 409 for an unreadable state) and opens one scope in which it
loads `MeteringPlugin` and then `OperationsPlugin`, whatever the organization's
metering state: the capability's capture step reads a site day through
metering's `captureSiteDay`, whose refusal while metering is off is stored as
evidence, not a refusal to compose (docs/investigation-cases.md, C14). The
plugin calls `requireOrganizationAudience` first and provides
`operationsScope` and `operations`, both in `REQUEST_SERVICES`. Nothing outlives
the request: an investigation lives in the database, each step reads it again
and writes only through `fn_operation_create`, `fn_operation_capture`,
`fn_operation_result` and `fn_operation_transition` with the caller's own
client, and a second composer on the same operation (a second tab, or a process
after a restart) meets the functions' lock and gets their typed refusal.
`src/lib/operations/__tests__/operations.db.test.ts` runs both exits against a
database. The composer refuses while the plugin is off, reads included; stored
investigations stay readable in the database (evidence § 10), so a reader that
must work with the plugin off composes `composeOperationsReader` instead
(#133 A2-13). It runs `authorizeOrganization` first, as the writing composer
does (a tenant-only account and another organization's manager are refused),
but asks no plugin gate, and what it hands out is the capability's two read
steps, `getInvestigation` and `listInvestigations`, on a type with no write
member (`OperationsReaderContract`) and an object built from those two methods
alone, so there is no write step on it to call, plugin on or off. It loads no
scope and no plugin, and reads only through the caller's own client. It is kept
out of `COMPOSERS` in `route-surface.test.ts` on purpose, since that map lists
the composers whose call gates a write route, and a write route never composes
it. The investigation views' loaders use it and nothing else
(`surface/__tests__/loaders.test.ts` mocks the module with that one export).

`composeNotifying` (`src/lib/notifying/compose.ts`, #468, RFC #454 § 3.2) is
built the same way: `authorizeOrganization`, then `isPluginEnabledForOrg`
(`409 notifying_disabled`, `503 notifying_gate_unavailable`), then one scope
in which `NotifyingPlugin` loads after `requireOrganizationAudience` and
provides `notifyingScope` and `notifying` (both in `REQUEST_SERVICES`; in a
worker scope of the `notifying-deliver` job it provides `notifyingDelivery`
instead, also in that list). It is
in `COMPOSERS`. The capability reads the caller's own subscriptions under
their own-rows policy and calls `fn_notifying_subscribe`,
`fn_notifying_unsubscribe`, `fn_notifying_health` and
`fn_notifying_source_counts` with the caller's own client, re-reading the
plugin's state before each write; none of those functions is granted to the
service role. The two reads ask no plugin in the database, so a reader that
must work while Notifying is off (Monitoring's incident page, MON 6, #473) calls
`fn_notifying_source_counts` with the person's own client rather than
composing. `composeNotifyingReader` (NTF 3, #470) is Notifying's reader
composer, built as `composeOperationsReader` is: `authorizeOrganization`, no
gate, no scope, and only the two reads that ask no plugin
(`listOwnSubscriptions` and `health`, `NotifyingReaderContract`), so the
subscriptions page lists a person's subscriptions while Notifying is off and
the `notifying.delivery` watcher reads delivery health; it is kept out of
`COMPOSERS` for the same reason. The test send's route composes
`composeNotifying` and claims the send through the capability
(`claimTestSend`, `fn_notifying_test_send`) before it creates the service
client the email channel sends with. Notifying's plugin loads into one
worker scope, the `notifying-deliver` job's (NTF 2, #469), by name, and
provides there only `notifyingDelivery`.

`composeMonitoring` (`src/lib/monitoring/compose.ts`, #471, RFC #454 § 3.1)
is built the same way: `authorizeOrganization`, then `isPluginEnabledForOrg`
(`409 monitoring_disabled`, `503 monitoring_gate_unavailable`), then one
scope in which `MonitoringPlugin` loads after `requireOrganizationAudience`
and provides `monitoringScope` and `monitoring` (both in `REQUEST_SERVICES`).
It is in `COMPOSERS`. The capability reads a microgrid's rules and incidents
under their `FOR SELECT` policies, checks each microgrid or incident against
the request's organization, and calls `fn_monitoring_set_rule` and
`fn_monitoring_health` with the caller's own client, re-reading the plugin's
state before the write and holding a rule's params to the detector's own
`checkParams` first; neither function is granted to the service role.
`composeMonitoringReader` is to it what `composeOperationsReader` is to
`composeOperations`: it runs `authorizeOrganization`, asks no gate, loads no
scope, and hands out only `listIncidents`, `getIncident`, `listOpenIncidents`
(the organization's open incidents, critical first) and `health`
(`fn_monitoring_health`'s times, which ask no plugin)
(`MonitoringReaderContract`), so stored incidents, and when each microgrid
was last checked, stay readable while Monitoring is off; it is not in
`COMPOSERS`. `MonitoringPlugin` also loads, by name, into the
`monitoring-evaluate` job's worker scope (MON 5, #472), where it provides
`monitoringWorker` (the job's two per-microgrid steps, in
`REQUEST_SERVICES`) and not the capability, which needs a person. Both
composers take the detectors from the root's `monitoringDetectors`.

`composeErpnext` (`src/lib/erpnext/compose.ts`, RFC #494 § 4.3, § 14
amendment 10) is built the same way: `authorizeOrganization`, then
`isPluginEnabledForOrg` (`409 erpnext_disabled`, `503
erpnext_gate_unavailable`), then one scope in which `ErpnextPlugin` loads
after `requireOrganizationAudience` and provides `erpnextScope` and
`erpnext` (both in `REQUEST_SERVICES`). It is in `COMPOSERS`. Only after
those checks does it make the service store
(`src/lib/erpnext/infrastructure/connection-secret.ts`, the plugin's only
reach for the service role), which builds its client on its first call. The
capability saves a connection with `fn_erpnext_save_connection` on the
caller's own client, and tests one by reading it on the caller's own client,
decrypting its secret on the service role with
`fn_erpnext_connection_secret` bound to the version, address and key it
read, calling the books, and recording the result with
`fn_erpnext_connection_verified`, the caller as `_actor`; it re-reads the
plugin's state before either. Its GUI contribution
(`src/lib/erpnext/surface.ts`, registered by `ErpnextSurfacePlugin`) is two
actions and no view yet: `erpnext.save-connection` (`PUT
/api/organizations/[id]/erpnext/connection`) and `erpnext.test-connection`
(`POST /api/organizations/[id]/erpnext/test`), both composing
`composeErpnext`, and `erpnext.save-mapping`. `ErpnextPlugin` also loads, by
name, into the `erpnext-sync` job's worker scope (RFC #494 § 4.4,
migration `20261215100000`), where it provides `erpnextSync` (the job's
steps bound to the scope's organization, `src/lib/erpnext/sync.ts`, in
`REQUEST_SERVICES`) and not the capability, which needs a person; billing
and community management load into the same scope by the job's name and
provide only their readers, `issuedInvoices` and `customerAccounts`. Both
also provide their readers into every organization's request, on the
person's own client, community management with a third,
`organizationMicrogrids` (each microgrid's id and name, with their count),
and with `contractsOnly` they provide nothing else, no capability and no
scope service; the ERPNext pages' composers load them so (RFC #494 § 3.2,
ADR-012 D22).

Monitoring's GUI contribution (`src/lib/monitoring/surface.ts`, registered by
`MonitoringSurfacePlugin`, MON 6, #473) is the `monitoring.incidents` list,
attached to a microgrid as a tab, the `monitoring.incident` view at
`/microgrids/[id]/incidents/[incidentId]` (the plugin's own entity kind,
`monitoring.incident`, resolved through `incidentOrganization`), both read
through `composeMonitoringReader`, and the `monitoring.rules` view at
`/microgrids/[id]/setup/monitoring`, read through `composeMonitoring`; the
`monitoring.incidents` and `monitoring.checking` watchers, from stored rows
only; and the `monitoring.set-rule` action, `PUT
/api/microgrids/[id]/monitoring/rules`, which composes `composeMonitoring`.
The incident page counts its notices with `fn_notifying_source_counts`, the
one Notifying function Monitoring's code names, with the person's own
client.

The operations plugin's GUI contribution (`src/lib/operations/surface.ts`,
registered by `OperationsSurfacePlugin`, #133 A2-13) is the first consumer: the
`operations.investigations` list, attached to a microgrid as a tab, and the
`operations.investigation` view at
`/microgrids/[id]/investigations/[operationId]`, both read from the database
through the reader composer (so they load while the plugin is off, under the
gate's notice, with their actions disabled), and four actions on four routes,
`operations.start-investigation` (`POST /api/microgrids/[id]/investigations`,
repeat "unsafe": the create function takes no request key, so a second send
makes a second running investigation, bounded at 10 per microgrid) and
`operations.continue-investigation` (`POST …/[operationId]/continue`, repeat
"safe": it finishes a running investigation a failed or waiting start left, by
capturing when nothing is stored and by writing the result from what is, never
making a second record when one exists, and a second send after it completes
the investigation is refused) and `operations.cancel-investigation`
(`POST …/[operationId]/cancel`, repeat "safe") and
`operations.assist-investigation` (`POST …/[operationId]/assist`, repeat
"safe", #133 A3-8: the assistant's one run of a running investigation, below).
All four routes compose `composeOperations`, so the gate refuses them while the
plugin is off (409). Starting runs `startInvestigation`
(`src/lib/operations/start.ts`): create, capture through metering's
`captureSiteDay`, the investigator, the result, each through the capability,
and records a failure as the evidence document says; `continueInvestigation`
runs the steps after the creation from what the database holds. A start with
`assist: true` (the start action's input version 2) asks the assistant plugin's
gate first (409 `assistant_disabled`, nothing created) and stops after the
capture (`stopAfterCapture`): the day is kept, no result is written and the
investigation runs, for the assist route. The assist route is human only: an
agent client is refused (403 `operations_agent_refused`, and by middleware, since
`AGENT_ROUTES` stays four GETs). It sets a `maxDuration` of 300 s,
the host's limit the run record's stale margin is built on (the pay route and
the worker routes set their own); the loop's own limit
is 120 s. Its order is the access and the operations gate (`composeOperations`),
then the assistant plugin's gate (`assistedStep`,
`src/lib/operations/assisted-compose.ts`), the investigation checked against the
path's microgrid, the capture when nothing is stored, the run reserved in the
database (`fn_operation_agent_run_reserve`: one per investigation, a cap per
organization per day), the scripted double through `hostReadPort` over the
person's own session with the investigation projection
(`assisted-projection.ts`, `snapshotFromRows` per record), the gate asked again
before every model call and before the write, and the proposal written through
`writeResult`, which the database checks for form and citations; the run is ended
with its figures and closed trace whatever happens
(`fn_operation_agent_run_finish`). Any stop leaves the investigation running
(200 `outcome: "stopped"`): Continue stores the standard result, Cancel ends it.
The page shows the run (A3-10, below). The harness is the model provider's
while one is registered (only while the installation's key and model are set)
and the scripted double, which reaches no model, while none is
(`src/lib/operations/assisted-model.ts`); the action is a ceremony whose route
requires the digest of the step it showed (#411). The page offers Ask the assistant only while
the assistant plugin is on (`assistant-state.ts`), the investigation has no run
and the organization's cap of runs in 24 hours has room, and says of a running
investigation with a record and no result that the assistant may not have been
asked yet, may be running or may have stopped; the section below says which the
run record knows. The run is its own view, `operations.investigation-run`
(`/microgrids/[id]/investigations/[operationId]/run`, attached as a section
under the investigation, not marked and not on `assistant-reads.ts`, so the
read interface withholds it and the investigation's list entry is unchanged):
the harness and its version, the model configuration, the steps, tool calls,
tokens, cost and time of the run record, a closed line for its status and for
why it stopped (read from the last event of the stored trace), where a stored
result came from ("An assisted run is recorded for this investigation; form and
citations checked" for a run recorded `completed`, "Investigator" with no run
or a run that ended without a proposal, "Not known yet" while the run has not
reported an end or ended in an error its trace cannot place: the run record's
attestation and no more, in the words ADR-009 decisions 1 and 6 set, which never
say "checked by the database", "produced by the assistant" or "verified", since
nothing ties a stored result to a run), and the organization's count of runs started in the
last 24 hours against the cap, which the database counts and enforces
(`fn_operation_agent_run_reserve`; `assistant-run.ts` mirrors its constants and
`assistant-run.test.ts` fails when the migration differs). A `running` row 10
minutes old or older is read as `expired`, as the next reserve will write it.
It reads the run through the person's own client and the table's `FOR SELECT`
policy (`composeOperationsReader`, `getAssistantRunHistory`), never `started_by`
and never the trace's events. The investigation view's list entry is unchanged.
The investigation
view is marked `agent: "read"` and listed in `assistant-reads.ts` (A3-5,
ADR-007 decision 9), for the operator's own session only (no `agentClient`);
the list view is neither. Their
pages and routes are released (`released-routes.ts`) because an action's route
must be, and the plugin is off for every organization until a manager turns it
on.

The deterministic investigator (`investigate` in
`src/lib/operations/investigator/`, #133 A2-12) is not part of the composer:
it is a pure function from the stored evidence records of one investigation to
a `site-day-result/1` document (`src/lib/operations/site-day-result.ts`), with
no clock, database, model or request in it, so whatever runs a step passes it
the records `getInvestigation` returns and sends the result through
`writeResult`. It parses each snapshot itself and throws
`InvalidEvidenceError` for a record that is not a stored snapshot (one that
`getInvestigation` returns as `snapshot: null`) and for no records at all, so
the step fails the investigation rather than send a result. `cases.db.test.ts` does that for every case in
`docs/investigation-cases.md`. The result schema's closed lists are the
database function's, and `site-day-result-sql.test.ts` reads them out of the
migration to keep them so.

**The tenant app.** `composeTenantApp({ supabase, tenantId })` composes the
tenant app for a signed-in tenant's request about one unit they rent (RFC
mgm#197 § 3). `authorizeTenant` in `scope.ts`, beside
`authorizeOrganization`, checks the id, settles the session with
`getUser()`, finds the caller's own `tenant` row for the unit and reads the
unit with `fn_tenant_home`, which names its microgrid and organization. It
reads all of it with the caller's own client, and staff rows never reach a
unit: a super admin or org manager reads a tenant through the staff pages,
as `user_can_access_tenant` decides. The composer then asks the gate itself
(`checkGate` on the unit's organization, asked as a write, the way the GUI
host asks whether a plugin is live), so a disabled tenant app refuses reads
too and its `409 tenant_app_disabled` and `503 tenant_app_gate_unavailable`
are the gate's own. Only then does it open the scope for that organization with
`openOrganizationScope` and load the `tenant-app` capability. That scope is
opened for a person who may hold no access to the organization: its
`organizationId` is only the unit's and its `roles` only the caller's tenant
rows. So it is opened with `audience: "tenant"`, and nothing but the
`tenant-app` capability loads into it: the community-management, metering,
billing and payments plugins treat those fields as access their composer
authorized with `authorizeOrganization`, and billing-review, which reads
only through RLS, is a staff capability, so each calls
`requireOrganizationAudience` (`src/lib/runtime/services.ts`) first in
`apply` and refuses any audience but `"organization"`. The `tenant-app`
plugin in turn refuses any audience but `"tenant"`.
`src/lib/runtime/__tests__/request-audience.test.ts` loads each into the
other's scope. A new capability plugin that trusts `organizationId` or
`roles` calls `requireOrganizationAudience` too. The composition also hands
out no context to load more. The `tenant-app` capability
provides `tenantAppScope` and `tenantApp` (both in `REQUEST_SERVICES`).

`TenantAppPlugin` also injects the root `meteringProviders` for the unit's
month and day of use (RFC mgm#197 § 5). No metering capability loads into a
tenant's scope, so the usage source (`infrastructure/usage-source.ts`)
builds the unit's microgrid's provider itself, on the service role as
described above, and only for meters the tenant's own client returned as
linked to the unit. The capability writes nothing, but its usage reads are
provider calls: the usage source asks the metering gate with the tenant's
client right before each one, in place of the metering capability's
`requirePlugin` re-check, and the tenant-app gate is asked at composition,
in the same request. Only the unit's primary consumption meter is its use,
on the home, the month and the day (`USAGE_METER_ROLE` in
`src/lib/tenant-app/types.ts`). A meter that two units hold as primary on
the same day, on the same microgrid or not, is shown to each with the label
"Shared with another unit, not only yours" on those days (D12). For that,
the usage source asks the database with the tenant's own client:
`fn_tenant_shared_meter_days`, a `SECURITY DEFINER` function that answers
only the unit's own tenant while the tenant app is on, reads the unit's
links itself and counts every other unit that holds the meter as primary,
as billing bills each. The service role takes no part. That read concerns MGM's own link rows, not
the backend, so it runs without the metering gate and outside the usage
cache, on every view. It returns device ids and dates only, cut to the
unit's own links; a tenant can call it directly, so if it ever returns a
tenant id or more days than the views need, revisit it. If it fails, the
view answers `tenant_app_unavailable` rather than show shared use
unlabelled. A read is cached in process memory for 60 s per unit,
view and period, and a unit may cause at most six uncached reads a minute
in each process (`src/lib/tenant-app/usage-throttle.ts`, through a limiter with its own
store, so keys that need no session cannot evict a unit's count); over the
limit, a read kept for up to 15 minutes is served marked stale, or the view
shows no data. An uncached read that fails is answered the same way: the
kept read, marked stale with its read time, or no data. One that finds
metering off, or a provider with no series, shows no data and never a kept
read. Neither is a refusal. The cache is read before the metering
gate is asked, so while metering is off for the unit's organization nothing
is read from the backend, but a figure read before it was turned off may
still be served from the cache: for up to 60 s, or, while the unit is over
its limit, marked stale for up to 15 minutes. `compose-fail-closed.test.ts` still leaves the
tenant app out, because the composer reads plugin state only through
`checkGate`: `src/lib/tenant-app/__tests__/compose.test.ts` compares its
refusals with the gate's and covers its load failure. If the capability
ever writes, or a usage read moves out of the request that composed it (a
worker, a background refresh), it needs a tenant-app re-check before the
call. If the composer starts reading plugin state another way, it goes into
`COMPOSERS` in `compose-fail-closed.test.ts`.

The tenant asks `mgm_plugin_enabled_for_org` with their own token, about an
organization whose `mgm_plugins` rows they cannot read. That works because
the function answers any signed-in caller about any organization, tenant-only
accounts included, so its answer is no access check: it discloses only an
organization's plugin on/off state, for an id the caller already has. The gate
returns an `organization` target's id unchecked (`resolveTargetOrganization`),
so for a tenant the id is trusted only because it came from `fn_tenant_home`.
If the function gains an access check, it must let a tenant through for their
own unit's organization first, or every tenant is refused with `503`. Since
`authorizeTenant` calls `getUser()` before any read,
`service-role-session-check.test.ts` counts it and `composeTenantApp` as
session checks, as it counts `authorizeOrganization` and the organization
composers.

Giving and removing a person's access to a unit is not the tenant app's: it
is community-management's, from the tenant record, through
`composeCommunityManagement`. `POST /api/tenants/[id]/access` finds or
creates the account for the address in its body and calls
`fn_tenant_access_grant` on the service role with the manager's `getUser()`
id as `_actor`, then sends the notice through `sendNotice`, which never
carries a sign-in link; `DELETE /api/tenants/[id]/access/[accessId]` calls
`fn_tenant_access_revoke` with the manager's own client. While the tenant
app is off for the unit's organization, the POST gives no access.

`composeBillingReview` takes the `organizationId` the route resolved and
trusts it. Its only caller, `POST /api/billing-review/preview`, resolves that
id through `checkGate` on the caller's RLS-scoped client, so a period the
caller cannot see yields no organization and a 404. A new caller must do the
same.

## Who is calling: the session resolver

A request carries a browser's cookie session or a client's
`Authorization: Bearer` token, never both (RFC #259 § 2, ADR-008 decision
6). A client is the CLI (an *operator* client) or the assistant bridge (an
*agent* client), each acting as the signed-in person; Supabase Auth's OAuth
server issues their tokens, and the token hook writes the client's kind
into them (`mgm_client_kind`).

Middleware (`src/middleware.ts`) decides a bearer request before any route
runs, after the release allowlist:

- a bearer token with a session cookie is `400 credentials_conflict`, and a
  bearer token on a page (anything outside `/api/*`) is a `400`: pages stay
  cookie-only;
- while `MGM_CLIENT_TOKENS` is off, every bearer token is
  `403 client_tokens_off` (`docs/setup.md`), and without
  `SUPABASE_SERVICE_ROLE_KEY`, which keys the mark below, `503
  client_tokens_unavailable`;
- the token's claims must name a client (`callerFromClaims` in
  `src/lib/runtime/caller.ts`: a uuid `client_id`, a kind, and the role
  that kind runs as; `client_id` with no kind was issued while the hook was
  off and is refused; a token with no `client_id` is a browser session's,
  sent from a script, and is refused too: ADR-008's amendment of 26 Nov
  2026); the token must be signed with ES256 by one of the project's
  published keys (`/auth/v1/.well-known/jwks.json`) and not have expired;
  and Supabase Auth must answer `GET /user` for it (`verifyBearer` in
  `src/lib/runtime/bearer.ts`), so a revoked client is refused at once;
  otherwise `401 unauthenticated`. So the project's current signing key
  must be ES256: on any other key every client request is `401` while
  browser sessions keep working, since middleware's `getClaims()` also
  verifies an RSA key and falls back to asking Auth for any other, where
  `verifyBearer` refuses. The keys are fetched again
  every ten minutes (`KEYS_TTL_MS`), so a key the key-set endpoint stops
  serving stops verifying within ten minutes while the set still lists a
  usable key (otherwise the last keys stay, and Auth refuses the dropped
  key's tokens at `GET /user`); a token naming a key id the cached set
  lacks fetches them again first, once the set is at least 30 seconds old
  (`KEYS_RETRY_MS`), so a key is picked up within about 30 seconds of the
  endpoint serving it, and the keys are fetched at most once per 30
  seconds per instance whatever key ids callers send. Supabase's edge
  caches the endpoint for 10 minutes, so it serves a new key, and stops
  serving a revoked one, up to 10 minutes late (`docs/setup.md`, "Rotating
  the signing key"). An answer with no usable key (an
  error, a body that is not a key set, or a set with no ES256 P-256 signing
  key) never replaces the last keys fetched; it is logged, and tried again
  after 30 seconds. With no keys fetched yet, a set with no usable key
  refuses every token as `401`. When the keys cannot be fetched at all, or
  Auth does not answer within five seconds, cannot be reached, or answers
  with an error of its own (a `5xx` or `429`), the request is
  `503 auth_unavailable` instead, still refused, so the client can tell an
  outage from a dead token and try again rather than sign in again;
- once the token is accepted, each request counts against its person and
  client: past 120 in a minute (`CLIENT_REQUESTS_PER_WINDOW` in
  `src/lib/runtime/client-limits.ts`), the request is `429 rate_limited`
  with a `Retry-After` header. Requests later refused, such as an agent
  client's outside its routes, count too. A browser session is never
  counted;
- an agent client may call only `AGENT_ROUTES`
  (`src/lib/runtime/agent-routes.ts`): `GET /api/gui/catalog`,
  `GET /api/gui/view`, `GET /api/gui/signals` and
  `GET /api/gui/agent/places`. Every other request, whatever its method,
  public paths included, is `403 agent_route_refused`. The catalog and the
  agent listing are released with the CLI (#300). The manifest stays off
  the list: it carries the person's email.

An accepted bearer request goes on with `x-mgm-credential` set to the
token's mark (`credentialMark` in `src/lib/runtime/credential.ts`): an
HMAC-SHA256 of the token keyed with the server-only
`SUPABASE_SERVICE_ROLE_KEY`, so only the server can make one. Middleware
replaces any value the client sent and deletes it from every other
request. It never builds the cookie
client or sets a cookie for one. A client's token found in the session
cookie counts as signed out. Every `/api` refusal middleware makes is
`{ error, code }`, the unauthenticated `401` included
(`code: "unauthenticated"`); only the release allowlist's `404` stays plain
text.

A request without a bearer token that writes under `/api` (`POST`, `PUT`,
`PATCH` or `DELETE`) is taken from MGM's own pages only (#374): middleware
accepts it when the browser sends `Sec-Fetch-Site: same-origin` or `none`,
or, without `Sec-Fetch-Site`, no `Origin` or the request's own or
`MGM_APP_URL`'s, and answers any other `403 cross_site_request` before the
route runs, signed in or not (`ownPagesOnlyRefusal` in
`src/lib/security/cross-site.ts`). A bearer request is decided above and
is not held to it. The routes a server calls with an authentication of
its own, the Pesapal IPN and the payments worker, are listed with their
reasons in `OWN_PAGES_EXEMPT_WRITES` there; a new webhook or worker route
goes there too. `cross-site-writes.test.ts`
(`src/lib/security/__tests__`) fails for a write handler under
`src/app/api` that is neither held to the check nor listed, and the
OpenAPI document names the code at `403` on every write it describes.

On the route side, `createClient` (`@/lib/supabase/server`) asks
`bearerClientFor` (`src/lib/runtime/request-session.ts`) first. With the
mark, it builds a client that sends the token as its global `Authorization`
header, so PostgREST runs as the person and `auth.getUser()` asks Supabase
Auth about the token: every `getUser()`-backed check (`getCurrentUserAccess`,
`authorizeOrganization`, `authorizeTenant`, the composers) works unchanged
and refuses a revoked client too. That holds only while Supabase Auth's
`GET /user` answers a client's token, which v2.198.0 marks as a temporary
exception. When an Auth version stops answering it, every bearer request is
refused, closed, at middleware and at these checks, until `verifyBearer` and
these checks move to `GET /oauth/userinfo` (ADR-008 decision 6;
`docs/setup.md` tells an operator what that looks like). A bearer token without a matching mark
throws, and so does any bearer token while `MGM_CLIENT_TOKENS` is off: a
second fence for pages and for any page or route the middleware matcher
skips, where nothing removes a mark the client set, which therefore never
matches. Every other request gets the cookie client as before. Nothing else builds a client on a bearer token
(`request-session.test.ts`).

The client records who it acts for (`recordCaller`; `callerOf` reads it,
and reads any client `createClient` did not make as a browser session).
`openOrganizationScope` puts it on `mgmRequest.caller`, read from the
client, never from the composer. Audit rows record the client's id
(`actor_client_id`): the database reads it from the token itself, and a
write the service role makes for the person passes
`clientIdOf(mgmRequest.caller)` (`docs/entity-model.md`, "Audit rows and the
client"). The GUI host's routes open their request
with `openHostRequest` (`src/lib/gui/host/server/http.ts`), which puts it
on the host context (`HostContext.caller`) and refuses an agent client
(`403 gui_agent_refused`) on every route but the four that opt in. There an
agent client gets less (`src/lib/gui/host/server/agent.ts`):

- **The assistant gate.** Each step about one organization first asks the
  assistant plugin's gate for it, as a write (ADR-007 decision 5,
  `assistantGate`), before any other gate, `available()`, loader or
  watcher. The assistant plugin (`assistant`, RFC #259 D1) is non-core and
  off until an organization's manager turns it on, so the step is refused
  with `409 assistant_disabled` there. The switch holds at MGM's routes and
  the bridge, and the database holds it for every row that belongs to a
  place: an agent token reads through the database API no community,
  microgrid, edge, device, unit or meter assignment of an organization
  where the assistant is off, and `fn_tenant_home` and
  `fn_tenant_shared_meter_days` answer it nothing there (`RESTRICTIVE`
  policies `TO mgm_agent`, `20261129100000`, `20261130100000` and
  `20261130110000`). What it still reads there is the person's own role
  rows, the organization's id and name and the plugin gate's answers. An installation that wants no
  assistant at all removes the agent client from `mgm_clients`.
- The catalog gives it an organization's catalog only. It must name the
  organization with `org` (`400` without it, so its first organization is
  never chosen for it), and any `entity=` is refused, so no tenant, bill, payment, tenant access or person (`org.user`)
  reaches it by id, and no action's `available()` is asked.
- The view route and the signals route answer it only through the
  assistant read interface (`agent-read.ts`, then `readForAssistant`, see
  "Assistant reads" below). It must name the organization with `org`. It
  gets an `AssistantView` or `AssistantSignals`, never the page's model:
  only views and watchers listed on `ASSISTANT_READS` with `agentClient`,
  with attached and embedded views it may not read withheld with a note,
  each entry's withheld fields and links applied, and a model with a
  tenant, billing-period or payment reference refused. `dispatchView`
  refuses an agent client any view asked for outside that interface.
- A tenant view (RFC #259 § 5, ADR-007 decision 10) goes only to an agent
  client signed in as that tenant, about one of the person's own units. It
  takes no `org`: the unit is the one the href names with `unit=`, or the
  person's only unit, chosen among their tenant rows, and read with
  `fn_tenant_home`, whose organization is the only one asked about
  (`unitAssistantGate`). The read interface reads it with `unit`, and
  `dispatchTenantView` asks the assistant's gate and then the tenant app's
  about that organization before the loader runs (`tenantAgentGate`), so
  it is refused while either is off. That refusal is `404 gui_not_found`,
  never the gates' `409`: `fn_tenant_home` answers an agent token no row
  for a unit whose organization has either plugin off, so the unit is not
  found before a gate is asked, as the agent listing leaves it out, and a
  gate's `409`, which comes only from a plugin turned off between the two
  reads, is answered the same way (`unitPluginOff` in `view.ts`); a gate's
  `503` is passed on. A staff member's assistant, holding no
  tenant row for the unit, reaches no tenant view. In such a view the model
  may name that tenant as its entity, and nothing else about any tenant.
- The agent listing, `GET /api/gui/agent/places` (`agent-places.ts`, only
  for agent clients, `403 gui_agent_only` for anyone else), lists the
  person's organizations where the assistant plugin is on. Each comes with
  its communities, microgrids and edges by id and name, and the views (id
  and path pattern) and watchers it may read there. An organization where
  the assistant is off is left out. It also lists the person's own units,
  by tenant id alone, where the tenant app and the assistant are both on
  for the unit's organization, each with the tenant views it may read. It
  carries no email, no user id, no unit label or tenant name and no
  signal.
- `prepareAction` refuses it, whatever route calls it.

The host's own reads on these routes run on the agent's client, whose
token reaches the database as `mgm_agent` (`20261126160000`, CLAUDE.md):
the person's role rows and the ids and names of their organizations, which
every agent step reads before it asks the assistant's gate, and, since
`20261129100000`, the ids, names and parent ids of their communities,
microgrids and edges in the organizations where the assistant plugin is
on, which the agent listing reads: a RESTRICTIVE policy `TO mgm_agent` on
each of the three tables asks the plugin for the row's organization, so a
direct database read with the token finds no place where it is off. Other
columns of those tables stay closed. Since `20261130100000` it also runs
`fn_tenant_home`, with which the agent listing reads a tenant's own units,
and which answers the role only for a unit whose organization has the
assistant and the tenant app both on, so a direct database call with the
token finds no unit where either is off. Since `20261130110000`, for
`tenant.home`, it also reads the tenant's own meter assignments and the
devices' ids, edges, types and component ids, under twins of the tenant
policies and `RESTRICTIVE` policies on `tenants` and `tenant_devices` that
leave a staff member's assistant no tenant row and no link but those of a
unit the person rents, and none of a unit whose organization has the
assistant or the tenant app off, and a `RESTRICTIVE` policy on `devices`
(through `agent_can_read_device`) that leaves it no device but those of
the person's own units, and none of those where the assistant or the
tenant app is off, and runs `fn_tenant_shared_meter_days`, which refuses
it a unit whose organization has the assistant off; no device name
and no device config. The staff policy on `devices` names no role, so
`agent_can_read_device` has no staff branch: a staff member's assistant
reads no `devices` row, and one who also rents a unit reads only that
unit's meters. A tenant-only person's assistant reads no
`tenants` row; one who is also staff of the unit's organization reads that
unit's `id` and `microgrid_id` only. A view's loader or a watcher reads under the role only
what is granted, so an entry on `ASSISTANT_READS` sets `agentClient` only in
the pull request that makes that true, with its grants and an agent-token
test (ADR-008 decisions 7 and 8). Only the three tenant views' entries,
`tenant.home`'s, `tenant.usage-month`'s and `tenant.usage-day`'s, set it.
The home's loader labels an agent client's meters by component id and type
and never selects a device's name (`tenant-home-agent.db.test.ts` loads it
with an agent token). The month's loader makes the same reads as the home's
month so far, and the day's makes the month's for one day, so neither needs
a grant of its own, and no meter appears in their models or exts
(`tenant-usage-month-agent.db.test.ts`, `tenant-usage-day-agent.db.test.ts`).
Site-day and the connection watcher read columns the role is not granted.
`bearer-session.db.test.ts` sends a real agent token to the catalog, the
view route (`tenant.home` included) and the agent listing, which lists the
three tenant views for the unit.

A view whose `cost` is `vendor` calls an outside system on every load, so
the host counts a client's loads of one again, per person and client, at a
lower limit: past 20 in a minute (`CLIENT_VENDOR_READS_PER_WINDOW`),
`dispatchView` and `dispatchTenantView` answer `429 gui_rate_limited` with
`Retry-After`, before the loader runs. For an organization's view, a load
the plugin gate refuses is not counted, since the host asks the gate first.
A tenant view's gate is asked inside its loader (`composeTenantApp`), so
its loads are counted even when the tenant app is off. A browser session is
never counted, since the GUI already refreshes a vendor view at most once a
minute.

Invitations have a limit of their own, whatever the caller: past 20
invitation attempts in an hour per person who invites
(`INVITATIONS_PER_WINDOW` in
`src/lib/organization-directory/invite-limit.ts`), `POST /api/users/invite`
answers `429 rate_limited` with `Retry-After`. Every attempt the inviter is
allowed to make counts, whether or not it ends in an email. A resend
(`POST /api/users/[id]/resend-invite`) also emails the invitation, so it
counts in the same limit and answers the same `429`. It also keeps its own
limit of 3 per invitee in 10 minutes.

These limits count in memory, per process, like MGM's other limiters. On
Vercel each function instance keeps its own count, so a client whose
requests reach several instances gets more. They stop a runaway or looping
client; they are not a quota.

An operator client holds the person's access: nothing grants or refuses
anything by that kind. For a new `/api` route:

- It is open to operator clients, like a browser session, and closed to
  agent clients unless it is added to `AGENT_ROUTES`, which is a change to
  what an assistant can reach.
- A route that must take only a browser session refuses clients itself:
  it builds its client with `createClient` and answers `403` unless
  `callerOf(client).kind === "browser"`, before it reads anything, with a
  test that an operator client's token is refused. Recording the person's
  approval of a client (ADR-008 decision 2) is one; ending another person's
  client (decision 5) is likely another. Middleware does not know which
  routes these are.
- A webhook, worker or other caller with no MGM session cannot
  authenticate with `Authorization: Bearer <secret>`. Middleware reads any
  bearer header on a released path as a client token, public paths
  included, and refuses it (`401`, or `403 client_tokens_off`) before the
  route runs; a scheduler that sends its secret that way, such as a Vercel
  Cron job, never reaches the route. Such a route takes its secret in a
  header of its own, as the payments worker does
  (`x-payments-worker-secret`), and compares it with `secretMatches`
  (`@/lib/security/constant-time`).

## GUI surface

`mgmSurface` holds what capabilities contribute to GUIs (views, actions,
navigation, signals, status, search, entity kinds) and the metadata of the
GUIs compiled into the build. It is a root service, not a request one:

- Contributions are code, identical for every organization and request, so
  they are checked once per process, like the catalog. A platform plugin
  registers each one with `ctx.effect(() => ctx.mgmSurface.contribute(…))`,
  so unloading it removes the contribution.
- It holds definitions and functions, never request data. Each loader call is
  handed its own request (the caller's RLS client and checked user) as an
  argument.
- Whether a plugin is enabled for an organization is data. Code that serves
  a request must filter contributions by the gate's plugin state for that
  organization; it does not unload them.
- A request scope isolates every `REQUEST_SERVICES` name, and a scope that
  isolated `mgmSurface` would see no contributions. So it stays out of that
  list, and `runtime.test.ts` checks that a request scope reads the root's
  registry.

`contribute()` and `install()` throw on any broken rule, naming the plugin or
GUI and the path. The platform plugin then fails and the runtime does not
start, payments included. That is acceptable only because both are
deterministic: they read the contribution, the GUI metadata and the catalog,
never the environment, network or database. `runtime.test.ts` builds the same
root in the `Test` gate, so it refuses exactly what production would.

Plugins see `ctx.mgmSurface` typed as `MgmSurface`, the write side. The host
reads definitions only through `surfaceSnapshot()`
(`src/lib/gui/host/server/snapshot.ts`), and serves a contributed view with
`GET /api/gui/view?href=<page>` after checking the caller's session.
`POST /api/gui/prepare` returns an action's form, confirmation, route and
method for the same caller, with its `repeat`, as a `PreparedAction`
(`src/lib/gui/contract.ts`, client-safe, so the page's action host and the
CLI read the same type); it writes nothing, and the write goes to the
action's own route. `GET /api/gui/signals?org=<id>` and
`GET /api/gui/search?q=<text>&prefix=@|#&org=<id>` run contributed watchers
and searches for the caller's organization, each only while its plugin is
enabled and each within its own time budget, so one slow plugin cannot hold
the others. The searches (#415): community management finds communities
and microgrids after `@` and tenants after `#` (a microgrid leads to its
Tenants setup tab, a page community management owns, so the hit works
while metering is off), metering finds edges and devices after `#` (a
device leads to its edge's page, since it has none of its own), and
billing finds billing periods after `#`, matched on the period's name,
dates and microgrid among the organization's newest 500 (a dash typed as a
hyphen matches). Each reads through the person's own client, filtered to
the organization, and matches the record's name as typed, as a
case-insensitive regular expression with every metacharacter escaped
(`src/lib/search/contains.ts`); the query never goes into a filter string.
Only names are searched: not a tenant's unit label, account number or
contact details, nor an edge's or device's OpenEMS id, and accents are not
folded. People are not searched: no entity kind names a person and no page
shows one person, so a hit would have nowhere to lead. The host takes each
search's hits in turn, so one search with many hits cannot fill the answer.
The registry is privileged in
`service-role-session-check.test.ts`: the functions it holds can compose
capabilities, and a call made through it cannot be followed by import, so
every file that names it is tracked.

Two more host routes describe MGM to a client other than the page, such as
the CLI (RFC #259 § 3). Both are GET and read only. They are in
`GUI_HOST_API_ROUTES` (`src/lib/mgm/released-routes.ts`) from the release
that carries the CLI's archive (RFC #259 § 7, #300). Each takes only the
parameters below, and any other key is a 400.

- `GET /api/gui/manifest?path=<page>&org=<id>` answers the manifest the
  (gui) layout renders, from the same `buildManifest`, with the interface
  `MGM_GUI` selects and the same hints, in this order: the organization of
  the records `path` (a released page on this site) names, then `org` (or,
  only when `org` is absent, the `?org=` of `path`), then the org cookie,
  and failing all of them the person's first organization. As on the
  page, a hint naming an organization the person cannot see is passed
  over, so such an `org` answers another organization's manifest where
  the catalog below answers 404, and a path's records outrank `org`. A person who sees no
  organization but holds a unit gets the tenant manifest, whose `org` is a
  unit, whatever `org` says. A client that asks for one organization, such
  as `mgm places --org`, checks `manifest.org.id` against it. Views reach
  it as navigation entries, as the page gets them.
- `GET /api/gui/catalog?org=<id>`, or `?entity=<kind>:<id>` up to four
  times, each of another kind, answers an `ActionCatalog`
  (`src/lib/gui/contract.ts`): every registered action, in catalog order
  and then by id, with its route pattern, bind, input JSON Schema (as
  prepare serves it), confirmation, `targeted`, `startsFrom`, `repeat` and
  availability. `startsFrom` says whether a client may start the action
  from here by id (`"any"`) or only from the `ActionRef` a view's model
  carries (`"view"`), because its starting values or the steps that explain
  it are that view's; a targeted action is `"any"`.
  An `org` the person cannot see is a 404; without one, the org cookie and
  then the first organization choose. Entities decide the organization, as
  a view's path does, and limit the list to actions offered on their kinds,
  each filled and asked its own `available()`. A person who reaches no
  organization but holds a unit, or whose rows are all tenant rows, gets no
  actions, since every action is a staff route.
- `GET /api/gui/catalog?scope=installation` answers the installation's
  catalog, with `scope: "installation"` and `org` null, to a super admin
  only (#324). Every other answer has `scope: "organization"`. It lists the
  actions that declare `installation`: those no organization holds, such
  as `org.create-organization`, and those the installation also holds,
  such as the actions on people. Anyone else with a staff role gets a 403
  `gui_no_access`, a tenant-only person a 404, and an agent client a 403
  `gui_agent_refused`. An organization's catalog leaves out the actions
  no organization holds. Each entry carries its action's `installation`.

An entry's `confirm` is the level of the step the GUI host shows before it
sends, and the host sends the confirmation that step asks for. The route
stays the authority and checks that confirmation on every write (ADR-006,
decision 10), so a client other than the host sends what its entry's level
asks for too. The typed deletes refuse a request without it: billing's
period delete answers 428 `billing_delete_confirmation_required`, and
community management's three (`DELETE /api/communities/[id]`,
`/api/microgrids/[id]` and `/api/tenants/[id]`) answer 428
`*_delete_confirmation_required`, each naming the record to type; a
confirmation with another name, or none typed, answers 428
`*_delete_name_mismatch`. Nothing is deleted on either. The community
page and the tenants list send the name their dialogs ask for; no page
deletes a microgrid, which only the GUI host's typed step does. Community management's access removal is a
ceremony with nothing to tick or type, so its route has nothing in it to
check. Billing's grid tariff delete
(`DELETE /api/microgrids/[id]/grid-tariffs/[tariffId]`) asks for the
version's start date (`gridTariffLabel`) and answers 428
`grid_tariff_delete_confirmation_required` or
`grid_tariff_delete_name_mismatch`. The Rates page sends the date its
dialog asks for.

Metering's edge delete (`DELETE /api/edges/[id]`) does the same: a request
with no body, an empty one or a body with no confirmation answers 428
`metering_edge_confirmation_required`, and another name answers 428
`metering_edge_name_mismatch`, so a client that reads `confirm: "typed"` from
the catalog cannot delete an edge with a bare `DELETE`. The route reads an
empty body as `{}` for that, and the edge has nothing to tick, so the typed
name is the whole confirmation. The Edges page's delete dialog
(`DeleteEntityButton`) sends it.

The organization directory's three typed deletes work the same way.
`DELETE /api/organizations/[id]` asks for the organization's name (428
`organization_delete_confirmation_required` or
`organization_delete_name_mismatch`), and the organization page's delete
dialog sends it. `DELETE /api/organizations/[id]/email-sender` asks for the
saved mail server's name while one is saved (`email_sender_delete_*`), and
the email settings page asks for it. `DELETE /api/users/[id]` asks for the
person's email address (`user_remove_confirmation_required` or
`user_remove_email_mismatch`), which the Users page's revoke dialog asks
for. That route reads the person through `fn_list_visible_users` with the
caller's own client first. Anyone that list does not show the caller gets
the route's single 403 at once, whatever confirmation the body carries, so
the 428 names an address only to someone who can already see it. An org
manager's delete matches no colleague's row today (the `user_roles` SELECT
policy shows a manager only their own rows), so `org.remove-user`'s prepare
refuses anyone but a super admin with that same 403. A role change
(`PATCH /api/users/[id]/role`) is a ceremony with nothing to tick or type,
and its route has nothing in it to check.

An entry's `availability` lists each check that refused it in `reasons`,
and each check not decided in `unchecked`, so `available: true` means only
that nothing refused it:

| Check | Refused with | When |
|---|---|---|
| `installed` | `gui_not_released` | its route, filled or as a pattern, is not released (`POST /api/gui/prepare` answers the same action 404 `gui_not_found`, as it answers one that does not exist) |
| `enabled` | the gate's code and copy, such as `billing_disabled` | its plugin is off, unless it declares `whilePluginOff: "enabled"` |
| `healthy` | `<plugin>_gate_unavailable` (hyphens as underscores) | the gate could not be read or threw; `enabled` is then undecided |
| `healthy` | `gui_availability_unchecked` | `available()` was late, threw, or gave no usable answer; `state` is then undecided |
| `state` | `gui_action_unavailable`, with the action's own reason | `available()` said no |
| `configured`, `authorized` | never | always undecided: no contract field models configuration, and a route may check its own roles (the payment-status route refuses `failed` and `refunded` to anyone but a super admin) |

A role check an action can make before its write is reported only in one
of two places. An action with no confirmation step has no prepare, so it
refuses by role in `available()`, and the catalog reports it under
`state` (the organization directory's `org.update-organization` and
`org.update-profile`); an action with a step refuses in its prepare, and
the catalog leaves `authorized` undecided, as above.

`state` is also undecided without entities, when a bound kind is not
given, when the action has no `available()`, and when an earlier check
refused it. The request itself is refused with one of the host's codes
below, such as `gui_not_found` for an `org` the person cannot see.

Every host route answers a refusal in `ActionResult`'s failure shape with
`error` beside `message`, carrying the same text (`HostFailureBody` in
`src/lib/gui/contract.ts`, sent by `hostFailure` in
`src/lib/gui/host/server/http.ts`), so it also has the `{ error, code }`
shape the gate and `parseJsonBody` answer. A client reads `code`, which is
stable, and shows `error`. An action route's own refusals were written
before the described API and are not all alike: some carry `code`, many a
`reason` instead, some only `error`, and those billing's composer and
capability build carry `message` in place of `error`. The GUI kit reads
`code` when there is one, and `error`, else `message` (`failureOf` in
`src/lib/gui/host/client/invoke.ts`); the OpenAPI document describes them
the same way (`ActionRefusal`).

The described API's error codes are listed in one place,
`src/lib/gui/host/server/error-codes.ts`, each with what it means and the
statuses it comes with: the host's `gui_` codes, the catalog's reasons
among them; the gate's two refusals, `<plugin>_disabled` (409) and
`<plugin>_gate_unavailable` (503); `invalid_body` (400), which
`parseJsonBody` answers on every action route but one that takes a file,
which reads form data instead (ADR-006 decision 12); and each code an action
lists in `prepareAgainOn` (409), its route's own, on which the host
prepares the action again (`PREPARE_AGAIN`). An action route's other codes
are its own too and are not listed yet, since no field of an action names
them. `openapi.test.ts` fails while an operation names a code the
document does not list at that status. `error-codes.test.ts` fails while a
`gui_` code written in the host's server modules or routes is missing from
the list, a listed one is written nowhere, or a status written beside a
code is not listed for it, and it asks the gate and `parseJsonBody` for
theirs. Two answers come from
middleware before any route and carry no code: a 401 `{ error }` for an
API request with no session, and a plain-text 404 for a path not
released.

A watcher (`signals` in a contribution) reports what needs someone in one
organization: a period not closed, a month with no period, a payment held for
reconciliation, checkouts that never reached the provider. The
host runs it only for a person with a staff role in that organization (a
person whose rows are all tenant rows gets a 403 and no watcher runs), on a
request of its own, so it reads through the person's own client or a
capability's reads after its composer. It filters by the organization
itself, since a super admin's row-level security shows every organization,
and throws when a read fails, so the host lists it as unchecked rather than
as having nothing to report. The host refuses a watcher's whole answer when
any signal breaks its schema, repeats an id, links anywhere but a released
page, or leads anywhere but a page its own plugin owns, and when it returns
more than `MAX_SIGNALS_PER_SOURCE` (50, in `src/lib/gui/surface.ts`), so a
watcher caps itself, most urgent first. It sends each id prefixed with the
watcher's (`<watcher id>:<id>`). Watchers run on every load of the signals,
which an interface may poll, so they read the database, with one kind of
exception (ADR-006 decision 9): a cached provider read made through the
capability after its composer has authorized the organization, with a TTL
cache, a bounded number of reads at once, a timeout within the watcher's
budget, and only while its plugin is on. `metering.edge-status` is the one
such watcher: after reading the organization's microgrids with an OpenEMS
backend and edges, it composes metering and asks each backend which
gateways (edges) are online, through a per-process cache keyed by microgrid
(`src/lib/metering/infrastructure/edge-status-cache.ts`: five minutes, a
failure one minute, reads under way shared, at most four at once in the
process across every caller, each timing out at 2 s within its 3 s budget).
It examines every such microgrid up to 500, and is unchecked past that. It
reads microgrids never read first, then those read longest ago, so
successive loads rotate through an organization too large to read in one
budget. A read still under way at the deadline is reported as not read for
this load and finishes into the cache for the next; one that never got a
slot leaves nothing behind. It returns at most 50 signals, offline gateways
ahead of quiet meters, and both ahead of what could not be read. An organization with no such
microgrid composes nothing and calls no backend, so a local database and
the browser smoke stay deterministic. A microgrid whose read fails or times
out is reported as such, a signal about that site, and the watcher is
unchecked only when the organization's own database reads fail. Beside
each status read it makes a second cached read under the same rules and
slots: each meter's `ActivePower` history at five-minute resolution, one
request per edge (`src/lib/metering/infrastructure/meter-activity.ts`).
Meters (consumption, grid and PV devices with a component id)
on an online gateway with no reading for half an hour are one signal per
microgrid, after the offline gateways; a meter read that failed is a signal
that the meters could not be checked, and one with no answer by the
deadline is left for the next load. Batteries, inverters and EV chargers
are not asked about, since their power channel depends on the driver or
the OpenEMS version. Each declares examples,
which `contribute()` parses and `gui-surface.test.ts` holds to the plugin's
own released pages. Severities follow fixed rules, listed in ADR-006
decision 9; the installed app's badge counts only the `warn` and `critical`
signals (`attention` in the answer), while the tray and Today show every
one.

What a contribution names is checked in CI by
`src/lib/gui/__tests__/gui-surface.test.ts`, against the snapshot of the root
it boots: each action's route file, method, gate and release, and that the
route parses its body with the action's own `input` from the plugin's
`schemas.ts`, or, for an action that takes a file, reads
`request.formData()` and gets its declared field (ADR-006 decision 12);
each view's examples, declared names and links; each watcher's
examples' links. It also reads
every module a contributing plugin's surface module loads, and refuses any
capability method outside its `LOADER_READS`, so a new contributing plugin
lists the module that exports its contribution in `SURFACE_MODULES` there,
as an `@/` specifier. That module's exports must reach every function the
plugin registered.

A route described after it shipped may keep the answers it gave bad bodies
before: `parseJsonBody` (`src/lib/validation/parse-body.ts`) takes the
route's own refusals (`BodyRefusals`, its options' `refusals`), which
replace its generic 400 for each issue the route answered itself.
Community management's routes do (the `*_REFUSALS` in
`src/lib/community-management/schemas.ts`, which its `schemas.test.ts`
holds to the capability's own answers); a new route answers the generic
400. Every refusal of those routes, and of the access routes beside them,
carries a `code` of the plugin's (`community_…`, `microgrid_…`, `tenant_…`)
next to its unchanged status and text, so a client has something stable to
branch on: the same condition has the same code whether the route or the
capability finds it (`community_forbidden` for access denied,
`tenant_not_found`, `microgrid_invalid_community`). Four codes of the
access routes written before that rule (`forbidden`, `rate_limited`,
`already_has_access`, `access_not_found`) stay as they are.
`route-codes.test.ts` in that plugin reads each route file of its actions
and fails for a refusal written without a code or with one outside the
namespace; a route it cannot read (one built in an imported function) is
not seen by it.

A path segment that names a plugin's own entity
kind resolves through the `organizationOf` the plugin contributes.
Community management's `community.tenant-access`, a tenant's access to its
unit, is the first: an org manager cannot read the role row it names, so
it resolves only beside the tenant whose access list holds it
(`tenantAccessOrganization`).
The organization directory's `org.user`, a person by account id, resolves
through `fn_list_visible_users` with the caller's own client, the list the
Users page shows. It resolves to the organization of the person's
organization manager row (`userOrganization`). For a super admin caller
only, a super admin and an account with no role row resolve to the
installation scope instead (`userInInstallation`, the kind's
`heldByInstallation`), so the user actions reach them through the host as
they do on the Users page. A person the caller cannot see and a person
whose rows are all tenant rows resolve to nothing, so the host answers 404
for them. It also answers 404 to anyone but a super admin who names a
person no organization holds.
Billing's `billing.grid-tariff`, a grid tariff version by id, resolves
through `grid_tariffs`, then `microgrids`, then `communities`, with the
caller's own client (`gridTariffOrganization`). A version the caller cannot
see, or an id that is not a UUID, resolves to nothing, so the host answers
404.

The installation scope is where the host prepares an action no
organization holds (#324, ADR-006 decision 13). An action declares
`installation: "only"` when no organization ever holds it, and
`installation: "also"` when its bound entities may resolve there.
`prepareAction` and the catalog offer that scope to super admins only
(`rolesIncludeSuperAdmin`), ask no plugin gate in it, and give the
action's `available()` and `prepare` an `InstallationRequest`
(`installationActionRequest`). Only a core plugin's action may declare
`installation`, since the gate needs an organization; the registration
check refuses it elsewhere. An action no organization holds is offered
by no view but an installation view of its own plugin shown to a super
admin, whose loader may link it with a prefill (`MergeInput.installation`
in `src/lib/gui/host/shared/merge-actions.ts`): the workers view
(`org.workers`, #462) links pausing and resuming a duty that way.

The reverse direction is checked by
`src/lib/runtime/__tests__/described-writes.test.ts`: every write handler
under `src/app/api` on a released path is named by an action, or listed in
`UNDESCRIBED_WRITES` (`src/lib/runtime/__tests__/route-rules.ts`), either as
permanent, with the reason the route cannot be an action (no person sends
it; it writes nothing, since a `POST` that only reads, such as the OpenEMS
connection test, is not an action; or it must refuse every caller but the
person's own cookie session on one of MGM's pages, as the consent page's
`POST /api/auth/oauth/approvals` does, while an action is offered to any
signed-in caller, a client's bearer token included); as a deployment tool,
sent only by an account the deployment's own settings name and never by a
role an organization grants, as `POST /api/billing-review/preview` is (the
catalog does not offer one); or as not yet described, with the issue in
`DESCRIBING_ISSUES` that will describe it. A permanent or deployment-tool
entry says what would make it wrong ("Wrong once …").
Unlike the gate rule (§ "The gate"), it covers core plugins. It finds
handlers with the TypeScript AST and checks that the gate rule's handler
finder sees each of them.

While a plugin is off for an organization (the gate's 409, asked as a write
by `pluginGate` in `src/lib/gui/host/server/gate-state.ts`), the host still
serves its views of cost `db`, with the gate's notice followed by the
loader's own (`dispatchView` and `shownNotice`), and refuses its `vendor`
views. `attachedViews` lists its sections and leaves out its tabs and tiles,
unless an attachment declares `whilePluginOff: "listed"`. `actionRef`
(`src/lib/gui/host/shared/merge-actions.ts`) shows its actions disabled with
the gate's copy on its own views and leaves them out of other plugins', and
`prepareAction` refuses them with the gate's 409, unless an action declares
`whilePluginOff: "enabled"`: that one is shown enabled on its own plugin's
views and prepared, with its `available()` and `prepare` run as usual. Only
the 409 is passed over: an unreadable gate (503, or a throw) still disables,
refuses and leaves out everything. The same 409 skips the plugin's
watchers in the signals, unless a watcher declares `whilePluginOff:
"checked"`; an unreadable gate lists each as unchecked. `gui-surface.test.ts` allows
`whilePluginOff` on an action only where its `METHOD /api/route` is a
`PaymentExemption` in `UNGATED_WRITES` naming a method that
`capability-gating.test.ts` (`GATING`) says runs while the plugin is off, on
a Payments or Pesapal action, so the host never offers a write its route
refuses. It allows `attach.whilePluginOff`, and a watcher's `whilePluginOff`, only on
a Payments or Pesapal view or watcher, while every Payments method in
`LOADER_READS` runs while off. The
helpers it reads for this (`paymentsGating`, `PAYMENT_EXEMPTION_OWNERS`) are
in `src/lib/runtime/__tests__/route-rules.ts`, shared with
`route-surface.test.ts`.

Every action declares `repeat`, what a second identical send does (ADR-006
decision 11): `"safe"` (it writes nothing, though it may answer unlike the
first), `"keyed"` (the route takes a repeat key) or `"unsafe"` (it may write
twice). Registration requires the field. `gui-surface.test.ts` (check 12)
refuses `"unsafe"` on a billing, payments or Pesapal action unless
`REPEAT_KEY_PENDING` (`src/lib/gui/__tests__/repeat/exemptions.ts`) names the
issue building its repeat key. `src/lib/gui/__tests__/repeat.db.test.ts` is
the evidence for each `"safe"`: it sends the action twice to its route
against a database, as the person it is offered to, and fails if the second
send changes a row of the tables its snapshot reads, apart from a timestamp
column of one named row that a case lists with its reason. Every `"safe"`
action has a case there, in its plugin's module under
`src/lib/gui/__tests__/repeat/`, and the test refuses `"keyed"` until a route
takes a key.

A view is about an organization's records unless it says otherwise:
`scope: "installation"` serves an installation-wide view (no organization),
and `scope: "tenant"` a view about one unit the caller rents (RFC mgm#197 §
4). A tenant view's path has no segments; the host picks the unit from the
caller's own tenant rows (`?unit=<tenants.id>`, or their only unit,
`chooseTenantUnit` in `src/lib/gui/host/shared/tenant-units.ts`), reads
nothing of an organization, offers no action and never embeds it in another
view. For a person's own session it asks no gate; for an agent client it
asks the assistant's and the tenant app's about the unit's organization
(see "Who is calling"). Its loader gets a `TenantRequest` and authorizes the unit
itself through `composeTenantApp`, which also refuses while the tenant app is
off for the unit's organization. Nav entries carry an audience, `staff` by
default, `super-admin` or `tenant`; a tenant entry names a tenant view, and
any entry that leads to a tenant view is a tenant entry. A tenant view is
never attached to another view. It is read by an assistant only with one
meaning (RFC #259 § 5, ADR-007 decision 10): marked and listed, it is served
to an agent client signed in as that tenant, for their own unit, and never
to a staff member's assistant. `contribution-schema.ts` refuses a
contribution that breaks any of these, and `credential-canary.db.test.ts` dispatches each tenant view as a
tenant of every seeded unit.

Tenant entries are shown by the plugin state of the caller's own units'
organizations (`fn_tenant_home` gives each unit's organization, and the gate
is asked with the tenant's own session), never by that of the organization
the manifest is built for, so a manager who rents elsewhere sees both groups.
A person whose rows are all tenant rows sees no organization, whatever
staff rows they held before (the host reads the rows held now): the host
gives them the tenant manifest (`buildTenantManifestModel` in
`src/lib/gui/host/shared/manifest-model.ts`), whose `org` is their current
unit, whose places are their units and whose nav is tenant entries only.
Every page under `src/app/(gui)` sends them to tenant pages, deny by
default, as its first call (`keepTenantOnlyToTenantPages` in
`src/lib/gui/host/server/tenant-pages.ts`), and the (gui) layout does the
same when it renders. A page is a tenant page when the catalog has a view
serve it and the contributed view whose path fits it has scope `tenant`
(`isTenantPage`, which reads the surface, so a new tenant view needs no list
edited). From any other page, `/` and every staff page included, they are
sent to `/my` before the page opens a client or loads a view, and never to
`/setup`. The page's call is the one that holds: a client-side navigation
within the `(gui)` group skips the layout, rendering from the first segment
that changes, but always renders the page. It sends them away and grants
nothing; what they can read is still decided by RLS (their own tenant,
`tenant_devices` and device rows, which they could query directly), with
`dispatchView` refusing them every view that is not a tenant view. `/my` is
a released route (`src/lib/mgm/released-routes.ts`); should it stop being
one, they are sent to `/no-access` instead, which has Log out: middleware
would answer `/my` with the static "not in this release" page, which has no
script and links back to `/`. `/no-access` is outside the layout, and
sign-out is a Supabase Auth call from the browser, so neither sends them
round. Otherwise they reach `/no-access` only when the manifest refuses
because none of their units can be read. The
layout's test walks every catalog page and every page file under
`src/app/(gui)` as such a person, and `tenant-only-pages.test.tsx` calls
every page file without the layout, as a client-side navigation renders it,
and fails when one opens a Supabase client or loads a view before the
redirect. Every staff entry point of the host also
refuses them by their roles: `surfaceRequest`, `installationRequest`, `pluginGate`,
`visibleOrganizations` (none), `resolveSegments`, `dispatchView` for any
view that is not a tenant view, and `buildActionCatalog` (no actions, or a
404 when the query names an organization or an entity, with nothing read). A tenant view opened without `?unit=` by a
person with several units shows a choice of them, and one whose plugin is
off for the unit's organization shows the "not in this release" page. The
choice leaves out a unit whose organization has the tenant app, or a plugin
it depends on, off for certain, decided as the tenant nav decides it
(`unitOrganizationPlugins` in `src/lib/gui/host/server/gate-state.ts`); a
unit whose state could not be read stays, and its view answers for itself.
When every unit is left out, the person gets the "not in this release" page.

A person may rent any number of units, in any organizations, and nothing in
the host holds them to one. Each unit is named by its unit label, else the
tenant's display name (the tenant's own name, which their units share), with
its microgrid added where two of their units would read alike
(`src/lib/gui/host/server/units.ts`); a unit that cannot be read is left out
rather than failing the others. Choosing another unit changes only `?unit=`,
so `HostKitProvider` rebuilds the manifest for it, as it does for `?org=`,
and the shell's context, clock and remembered unit follow.

### Assistant reads

`readForAssistant` (`src/lib/gui/host/server/assistant-read.ts`, #133 A1-1,
ADR-007 decisions 6 to 8) is the in-process read interface for an assistant in
the operator's own session. It is a function on a `HostContext`, not a route or
a Cordis service, and it opens no scope and never uses the service role.

It is also how an agent client reads views and signals (RFC #259 D1):
`GET /api/gui/view` and `GET /api/gui/signals` call it for one, after the
assistant plugin's gate (`agent-read.ts`), and `dispatchView` refuses an agent
client any view asked for without `admit`. For an agent client, only entries
that set `agentClient` are listed. If an agent route is ever added that reads
a view or watcher another way, revisit this. The assistant harness reads the
same interface in the person's own session through `harness-read.ts`
(below).

- A view is read by its page href through `dispatchView`, only when it is
  marked `agent: "read"`, listed as a view in `src/lib/gui/assistant-reads.ts`
  and about an organization (no `scope`, or `scope: "organization"`).
  Anything else is refused before its loader runs: as `assistant_not_listed`
  in the person's own session, and for an agent client as `gui_not_found`,
  the answer a path that names no view gets, so asking does not tell it
  which paths name a view it may not read.
  `dispatchView`'s optional `admit` refuses it again, and turns a feed's
  embed of such a view into a fixed "Withheld from the assistant" value
  without loading it. Left out, `admit` admits every view, so pages are
  served as before.
- A view's entry in `assistant-reads.ts` pins its declared keys, its ext's
  schema id and the key paths of its ext schema (`extKeyPaths` in
  `contribution-schema.ts`), and the contribution check refuses the mark
  while the view differs, so a listed view carries nothing more until its
  entry is edited and reviewed. The entry also names the only link ids the
  view may hand an assistant (any other is dropped and logged by id) and the
  ext paths withheld from one, set to null or removed and named in
  `withheld` on every read, after which the ext must still parse.
- Attached views it may not read are withheld in the answer's `withheld`,
  listed from the surface rather than from the model's `attached`, so the
  answer does not tell another plugin's state. One it may read is read the
  same way, in the same organization.
- Signals come from `assistantSignals` (`signals.ts`): only marked and
  listed watchers run, the counts are over them alone, and a listed watcher
  whose plugin is off is reported in `off`.
- Every action, proposal and composer is removed. A model or signal that
  carries a reference `assistant-references.ts` refuses is refused whole:
  an entity reference of a tenant, device, rate schedule, billing period,
  line item, payment attempt, a tenant's access (`community.tenant-access`),
  a person (`org.user`), or a kind of a plugin whose reading
  `ASSISTANT_READING` refuses; any `/api` path; a page path with a fragment,
  one no view or catalog page serves, or one with a segment of a refused
  kind; a page path whose view or catalog page belongs to a plugin whose
  reading is refused (billing, payments, Pesapal), or whose
  view is a tenant view or whose page is the tenant app's, bare or with any
  search parameter, declared or not; a search parameter other than `org` and the
  view's declared `query` names on any other page path (a catalog page no
  view serves takes none); an outside link; a share or a download. An
  answer over 200 000 characters of JSON is refused. The host's own refusals pass
  on with their codes, so an unavailable, disabled or unsupported read is
  never shown as zero.
- Every request names its organization in `org`, which is required: a view
  is loaded only there (`dispatchView`'s `within`, checked before the
  view's plugin gate or loader), its attached views only in the view's,
  and signals only for it. A view whose path names another organization,
  or an `org` the person cannot see, is refused as `gui_not_found` (404)
  after its path is resolved and before its plugin gate is asked or its
  loader runs (signals, before any watcher runs); an `org` that is not an
  organization id, as `gui_bad_request` (400).
- The caller asks the assistant plugin's gate with `access: "write"`, for
  the organization it passes as `org`, first (ADR-007 decision 5). Its
  callers today are `agent-read.ts`, for an agent client, and
  `harness-read.ts`, for the assistant harness (#133 A3-6): rule 13 of
  `gui-boundary.test.ts` lets only the files in its `ASSISTANT_READERS`
  import it, and keeps `dispatchView` and the signal collectors inside the
  host and its pages. The action catalog is not part of it.
- `harness-read.ts` (`hostReadPort`) implements the harness's `ReadPort`
  (`src/lib/assistant/harness/ports.ts`) over it, in the person's own session
  (browser or operator client; a context whose caller is an agent client
  throws). On every read it refuses a person whose rows are all tenant rows
  and an organization their roles do not reach (`no_access`), asks the
  assistant plugin's gate for the organization its port was made for before
  anything else is read, checks the session still sees that organization,
  fills the target's view path from its parameters (exactly the path's own
  segments, each one plain path segment), reads through `readForAssistant`
  with that organization and parses the answer with `assistantViewSchema`.
  Every host refusal becomes a closed code (`readRefusalFor`) by status and
  code, never by message. It is generic over the target; which view a run
  reads is the harness's registry and the list. The model adapter, not the
  reader, wraps what the model reads as untrusted data (ADR-009 decision 7).
  There is no per-person limit on these reads: `client-limits.ts` counts no
  browser session, and A3-8 decided against adding one, since ADR-009 decision
  6 bounds a run by its tool-call budget (8 tool calls, shared with
  `investigate_stored`), one run per investigation and the organization's cap
  per 24 hours in the database, besides the 12 model calls, 120 seconds, token
  ceiling and cost cap it names for the run, and names no per-person limit.
  If those prove too loose, a limit per person belongs in
  `client-limits.ts` and the assist route. If a reader is added, it asks that
  gate first too and goes into `ASSISTANT_READERS` with a test that pins the
  order.

### The OpenAPI document

`docs/api/openapi.json` is an OpenAPI 3.1 document of the described API,
generated from the runtime root's surface snapshot by `openApiDocument`
(`src/lib/gui/host/server/openapi.ts`):

- one operation per action route, however many actions are sent to it:
  its path parameters, each of the kind its actions bind; the whole body
  the route parses (`describeBody`, bound fields and `confirmation`
  included), required unless the route reads an empty body as `{}`
  (`EMPTY_BODY_ROUTES`); the codes it refuses with, `invalid_body`, the gate's two
  unless its actions declare `whilePluginOff`, and its `prepareAgainOn`
  codes. An action that takes a file has a `multipart/form-data` body
  from `fileBody` instead, and no `invalid_body` (ADR-006 decision 12); and under `x-mgm-actions` each action as the catalog describes it
  (`describeAction`), so the two cannot disagree. Each of its refusal
  responses says its list is partial (`x-mgm-codes-complete: false`), and
  its 401 is middleware's or the route's own, for a session Supabase Auth
  refuses. A write's answer and the route's own codes are not described
  yet;
- one operation per host route (`HOST_ROUTES` in the same file), its
  answer described by the strict schema the host parses it with, and the
  codes it refuses with;
- `x-mgm-error-codes`, the list from `error-codes.ts`, and on each
  response the codes it carries (`x-mgm-codes`);
- `x-mgm-released` on each operation, false for a route middleware does
  not serve in this build.

`info.version` is `GUI_CONTRACT`, and the document says the API is
experimental while that is 0.x; the generator throws once it is not, so
the stability statement is decided again then. It says too what that
version does not cover: the actions, routes and codes the document lists
change from one release to the next while `GUI_CONTRACT` stays, and an
action's body is versioned by its own `inputVersion`. It is deterministic, so one
commit always generates the same file. `npm run api:openapi` writes it,
and `src/lib/gui/host/server/__tests__/openapi.test.ts`, in the `Test`
gate, fails while the committed file differs from what the registry
generates, while a registered action or a host route file
(`src/app/api/gui/`) is not described, or while the gate's codes on an
action route disagree with `UNGATED_WRITES`. The generator runs under
vitest rather than as a script, because it needs the runtime root's
modules resolved as the tests resolve them. Anything the generator reads
changes the file, a route's release and `GUI_CONTRACT` included, so a
merge conflict in it is resolved by taking either side and running
`npm run api:openapi` again. Publishing the document with each release is
not done yet (#282).

## The gate

Every released API route enters the runtime. Routes that use a capability go
through a composer. Routes whose bodies still query Supabase directly call
`gateRoute()` first:

```ts
const gate = await gateRoute(supabase, {
  plugin: METERING_PLUGIN_NAME,
  target: { kind: "edge", id: edgeId },
  method: request.method,
});
if (gate) return gate; // 409 <plugin>_disabled or 503 <plugin>_gate_unavailable
```

The gate resolves the target's organization with one RLS-scoped query and asks
the database whether the plugin is enabled for that organization
(`mgm_plugin_enabled_for_org`). That function answers any signed-in caller,
tenants included, about any organization; who may act there is the
composer's check, not the gate's.

A missing `mgm_plugins` row means enabled, so existing organizations need no
backfill, except for a plugin the catalog marks `defaultEnabled: false`, as
it marks the tenant app, the operations plugin, the assistant, Notifying and
Monitoring:
that plugin is off for an organization until an operator turns it on there,
so no organization's tenants get an app nobody switched on (RFC mgm#197 §
3), no organization's investigations share the installation-wide evidence
budget without opting in (#133), no organization's data goes to an
assistant's model provider without its choice (ADR-007 decision 5), and no
organization's mail is sent on a schedule nobody switched on, and no
organization's backend is read on a schedule nobody switched on (RFC #454 §
3.3). `mgm_plugin_enabled_for_org` names those
plugins in SQL, while Settings → Plugins reads `defaultEnabled`
(`resolvePluginStatuses`, and `validatePluginToggle` for a plugin's
dependents). `src/lib/plugins/__tests__/default-off-plugins.test.ts` reads
the list from the newest migration that defines the function and fails while
it differs from the catalog's, so a plugin's default changes on both sides in
one commit, the SQL side in a new migration. The same test fails while a
bundled plugin is missing from `mgm_plugins_name_known`,
`mgm_plugin_audit_log_plugin_known` or `fn_mgm_set_plugin_enabled`, so a new
plugin ships with the migration that names it.

Policy:

- **Writes** (`POST`, `PUT`, `PATCH`, `DELETE`) on a non-core plugin return
  `409 <plugin>_disabled` while the plugin is off. Stored data is preserved.
- **Reads** stay available, matching the "disabling preserves data" promise in
  Settings → Plugins. The tenant app is the exception: `composeTenantApp`
  asks the gate as a write, so its reads refuse too, and a tenant of an
  organization that has it off is shown the "not in this release" page
  (RFC mgm#197 § 3).
- A target the caller cannot see resolves to no organization; the route's own
  404/403 handling applies (RLS remains the authority).
- If organization or plugin state cannot be read, writes fail closed with
  `503 <plugin>_gate_unavailable`.
- Core plugins (organization directory) are never gated.

The `409`/`503` part of this policy, with the gate's codes and copy, is also
applied without calling the gate: by `composeCommunityManagement`,
`composeMetering` and `composeBilling` (§ "Two lifetimes"), by the
re-checks in their capabilities before a write, and by the Payments
checkout (`requirePlugins` in `src/lib/payments/capability.ts`). A change to the policy or the copy in
`gate.ts` must be made in each of them as well; `compose-fail-closed.test.ts`
and `capability-gating.test.ts` compare their refusals with the gate's.

`src/lib/runtime/__tests__/route-surface.test.ts` fails the build when any
API `route.ts` — released or not — has a write handler (including inventoried
external-call GETs) that neither calls a composer that refuses its plugin nor
calls `gateRoute`/`checkGate`, or when the route has no owner in the
catalog's `routes` lists. The check is per handler, so a gated `PATCH` does
not cover an ungated `DELETE` in the same file. This is a source-level
guardrail, not a proof of all control flow. Direct `gateRoute` calls are
parsed as TypeScript and must check and return their blocked response; comments
do not count. Branches, composer result handling, and mutation ordering still
require review. `runtime-gate-wiring.test.ts` executes the direct gated routes
with 409 and 503 decisions and verifies they return before subsequent database
work. GETs constructing an OpenEMS client must appear in the external-call
inventory and declare `access: "write"`. Add behavioral coverage for new
mutation routes; a composer call alone does not prove its result is checked.

A composer call counts as gating only if the composer refuses a disabled
plugin before opening its scope (the table above; the test's `COMPOSERS` map
is the list it checks against). No composer takes an option that skips that
check; `composeBilling`'s `readOnly` did, and went once nothing passed it
(#287), with `BillingCapability.previewBills`, the one generation that skipped
the capability's re-check. `composeBillingReview` does not count, so a route
using it calls `checkGate`/`gateRoute` itself. `POST /api/billing-review/preview`
is one: preview can re-pin an empty draft period's tariff, so it is a billing
write even though it saves no bills, and its gate is the only plugin check on
that path. It asks the gate for the period before it composes, and answers
`404` unless the gate resolved the period to an organization. If a composer
gains an option that skips its plugin check, `route-surface.test.ts` must stop
counting a call that passes it, and the route must gate itself.

### Payments

The payments composers open their scope whatever the plugin state, because
most of the capability must keep working while Payments is off:
`docs/payments-rollout.md` requires that "plugin disablement blocks new
checkout while keeping history and verification available", and the
`payments_disabled` message also promises reconciliation. Only
`ensureCheckout` reads plugin state to refuse: `409 payments_disabled` or
`pesapal_disabled` while either plugin is off, `503 payments_gate_unavailable`
when their state cannot be read, before it obtains a provider or writes
anything. The reads (`getReadiness`, `stablePaymentLink`, `listHistory`),
verification of attempts already submitted (`refreshPaymentStatus`,
`handleNotification`) and `reconcile` run regardless. `getReadiness` answers
`disabled` when either plugin reads as off, and refuses with
`503 payments_unavailable` when a state cannot be read and neither plugin
reads as off, rather than say payments are turned off when they may not be.
Its callers (the invoice PDF route, the billing period page and the send
queue) offer a payment link only for `ready` or `sandbox` and treat that
refusal as no link, so an invoice renders without one instead of failing; a
new caller does the same. If a caller starts failing on that refusal, revisit
this paragraph and the comment in `getReadiness`. The `503` relies on the payments repository rejecting
when it cannot read the state, as `isPluginEnabledForOrg` does; a repository
that reads a failure as `false` answers `409` instead.

The payments composers do not count as gating. One kind of payments write
route is gated by the capability itself: a Payments or Pesapal route whose
every capability call is a method `capability-gating.test.ts` classes as
refusing while the plugin is off (`ensureCheckout` now), and which hands the
capability and its composition on nowhere, as the payment link's Pay
(`POST /api/billing-line-items/[id]/pay`, #219) does. route-surface checks
this with `refusesThroughCapability`, and such a route needs no
`UNGATED_WRITES` entry. If a method it calls stops refusing while off, the
route fails the build until it gates itself. The other write routes
(refresh, reconcile, the IPN webhook, the notification worker, merchant
setup and the community override) reach capability methods that only read
or keep running while Payments is off. Merchant setup
(`saveMerchantAccount`) and the community override (`setCommunityOverride`)
are configuration, which `docs/payments-rollout.md` does before Payments is
turned on. Setup tests candidate credentials through the provider registry's
`testConfiguration`, never a checkout. So each is listed in `UNGATED_WRITES`
(`src/lib/runtime/__tests__/route-rules.ts`) as a `PaymentExemption` naming
the one method it reaches. route-surface reads the whole route file, not
only the handler, since helpers, code that runs when the module loads and
sibling handlers can all run for it. It checks that the file composes
Payments and calls only that method on the capability. It checks that the
file hands neither the capability nor its composition on, whether by
aliasing the composer, destructuring the result or passing it along, and
reaches the capability no other way. It also checks that
`capability-gating.test.ts` classifies the method as available while
disabled, that Payments or Pesapal owns the route, and that the file
consults no plugin gate (`gateRoute`, `checkGate`, the plugin-state helpers
or their database function), since an exemption says the route accepts the
write while its plugin is off and the GUI host relies on that. A route whose
exemption is a plain reason may not reach the capability at all, under any
import name or module path. A new payments write route fails the build until
it calls `checkGate`/`gateRoute` itself or carries a `PaymentExemption`.
For the same reason the GUI host keeps `payments.refresh-attempt`,
`payments.record-adjustment` and `payments.accept-receipts`, whose routes are
the refresh and reconcile exemptions, and `payments.save-merchant-account`,
`payments.set-community-account` and `payments.clear-community-account`,
whose routes are the merchant setup and override exemptions, enabled and
preparable while Payments is off, and still lists the period review's Payments tab
(`payments.bill-attempts`), through the `whilePluginOff` fields described
under "GUI surface".

Two other tests hold what those methods and routes may do.
`src/lib/payments/__tests__/capability-gating.test.ts` classifies every
capability method, with the reason each available one may run. It checks the
provider operations and writes each method performs with the plugins off and
with their state unreadable. `payments-route-boundary.test.ts` follows every
import from `src/app`, the middleware and the instrumentation hook. It fails
when a request can reach a provider or write payment records other than
through the capability. It also checks every route Payments or Pesapal owns
that composes the capability, its GETs included. Such a route fails when the
code it runs does any of the following outside the capability: writes a
table, calls a database function, invokes an Edge Function, makes a Supabase
Auth call other than a read, reaches `fetch`, or imports a package outside
the allowlist `ROUTE_PACKAGES`. A write counts however its `from` or `rpc` is
spelled, with element access or through `.call`, `.apply` or `.bind`. Each
exception states why it is allowed while Payments is off: manual payment
recording under Billing, the webhook's and worker's notification queue, and
each allowed package. Merchant setup and community overrides need none: they
write through the capability. If either test is
dropped, the payment exemptions lose their footing, and the payments write
routes must gate themselves with `checkGate`/`gateRoute`.

### Callers without a user session

The payments webhook and worker run without a logged-in user and still enter
the runtime. They compose through `composePaymentsPublic` and verify through
`handleNotification`, which stays available while Payments is off (see
"Payments" above).

The OpenEMS proxy routes (`/api/openems/*`) call the vendor with stored
credentials, so they are gated like writes (`access: "write"`) even when
the HTTP method is `GET`.

**Worker runs** (RFC #398 § 5, ADR-010 decision 7, #464). An application
job's route, `POST /api/workers/<job>` on `WORKER_ROUTES`
(`src/lib/runtime/worker-routes.ts`), runs with no user too. pg_cron calls it
with the scheduler's header secret, which the route checks first
(`schedulerRefusal`, `src/lib/runtime/scheduler.ts`); middleware lets the
listed paths through with no session. The route leases one run
(`leaseWorkerRun`, `src/lib/runtime/worker-lease.ts`, over
`fn_worker_lease`) and, for each organization it takes work from, opens a
scope with `composeWorker` (`src/lib/runtime/worker.ts`): one worker, one
run, one organization, `audience: "worker"`, `userId: null`, no roles and
the route's service client, the leased worker and run in
`mgmRequest.worker`. For a job that declares `whileOff: "skip"` it first
asks `isPluginEnabledForOrg` for the organization and the job's plugin, and
takes no work there while it is off; a `run` job is not asked, so
`composeWorker` does not count as gating a route (`route-surface.test.ts`).
Every capability plugin refuses a worker scope in `requireOrganizationAudience`
unless it names the job in `workerJobs`, and the tenant app loads into no
scope but a tenant's. The route disposes each scope in `finally`, and settles
the run in `finally` too (`settleWorkerRun`, over `fn_worker_lease_settle`),
which records it through `fn_worker_run_settle`. The first job is
`notifying-deliver` (RFC #454, NTF 2 #469, migration `20261209130000`):
`POST /api/workers/notifying-deliver` leases a run, prunes Notifying's
outbox across every organization, and opens one scope per organization with
deliveries due, into which Notifying's plugin loads for that job by name and
provides `notifyingDelivery` (claim and settle, bound to the scope's
organization and the leased run) and nothing that rests on a person.
`monitoring-evaluate` (RFC #454 § 5.1, #472): Metering opts in to provide
`meteringSiteReader` and Monitoring to provide `monitoringWorker`, each by the
job's name, and nothing else loads into its scopes. `erpnext-sync` (RFC #494
§ 4.4, migration `20261215100000`): billing opts in to provide
`issuedInvoices`, community management `customerAccounts` and ERPNext
`erpnextSync`, each by the job's name, and nothing else loads into its
scopes; its route decrypts each organization's ERPNext secret on the
service role (`fn_erpnext_connection_secret`, bound to the connection the
run read) inside the leased run.

`/api/openems/*` is still outside the released-route allowlist
(`src/lib/mgm/released-routes.ts`), so middleware answers 404 until a release
opens it. It is on the runtime already, so opening it is an allowlist change,
provided each of its write handlers is named by an action or listed in
`UNDESCRIBED_WRITES`, as `described-writes.test.ts` requires of every
released write handler (§ "GUI surface"). Its one write handler today,
`POST /api/openems/channels`, is listed already; if a handler is added there,
or that entry goes, revisit this.

## Catalog pages

Each plugin in `src/lib/plugins/bundled.ts` lists the signed-in pages it owns
in `pages`. A page is its path as spelled under `src/app`, with route-group
folders left out, and the entity kind of each bracketed segment, one of
`CORE_ENTITY_KINDS` or the owning plugin's own: `/microgrids/[id]/billing/[periodId]`
is a microgrid and a billing period, and
`/microgrids/[id]/investigations/[operationId]` is a microgrid and an
`operations.operation`. A plugin's own kind is namespaced by its alias, is
declared in the plugin's contribution (`entities`, with the `organizationOf`
that resolves it to an organization through the caller's own client) and may
be named only by that plugin's pages (`OWN_KINDS` in
`catalog-pages.test.ts`); today that is the operations plugin's alone (ADR-007
decision 9). A second plugin wanting a kind of its own adds it there, in a
code-owned change. A page carries `servedBy: "view"` once a contributed GUI view
serves it instead of a `page.tsx`. A page that switches to a view deletes its
`page.tsx` in the same commit (`catalog-pages.test.ts` fails otherwise), and
the host's catch-all (`src/app/(gui)/[[...path]]/page.tsx`) then serves it
outside any segment layout, such as `microgrids/[id]/layout.tsx`: the page
loses that layout's header, tabs and notices, and shows the GUI's own dock
and trail instead. A billing screen's page switches only once no row of
that screen in `src/lib/billing/parity.ts` is pending (`parity.test.ts`).
Every billing page under a microgrid is served this way since a period's
review switched (the last to), so `microgrids/[id]/layout.tsx` and its
timezone nudge now frame only Setup's pages.

`getRouteOwner` reads page paths as ownership prefixes beside `routes`, so
`/microgrids/[id]/operations` belongs to metering and `…/setup/rates` to
billing. No page path starts with `/api` (the test below checks this), so
API ownership, and with it the gate checks above, is unchanged.
`matchCatalogPage(pathname)` gives the page a URL is, its plugin and its
segment values; a fixed segment beats a bracketed one, as in Next.js.

`src/lib/plugins/__tests__/catalog-pages.test.ts` walks `src/app` and fails
when a plugin page has no catalog entry or an entry has no `page.tsx`, when
a page path starts with `/api`, when a bracketed segment's kind differs from
the one its name gives in `SEGMENT_KINDS`, when a page's owner differs from
`PAGE_OWNERS`, when a page's release state differs from
`src/lib/mgm/released-routes.ts`, or when `getRouteOwner` gives a page to a
plugin that does not list it. A page that is not released yet is listed in
`UNRELEASED_PAGES` with a reason, and pages the host serves outside any
plugin (sign-in, password reset, first-run setup) in `HOST_PAGES`.

## Database verification

`src/lib/runtime/__tests__/gate.db.test.ts` runs in the `rls` project
against the local Supabase CI starts. It checks every target kind's
organization lookup through real PostgREST and RLS for an org manager, a
super admin and an outsider, and that disabled plugins refuse writes.
`src/lib/supabase/__tests__/tenant_access.test.ts` asks
`mgm_plugin_enabled_for_org` for each bundled plugin of an organization
with no state rows and expects the catalog's defaults, and checks that a
tenant reads the tenant app's state for their own organization with their
own token but cannot change it.

## Lifetime notes

- The root is created at most once per module instance. In development, HMR
  can re-evaluate the module and create a new root; the old one holds no
  resources and is garbage-collected.
- Request scopes must be disposed in `finally`. A scope that is never
  disposed stays registered on the root for the life of the process, holding
  the caller's Supabase client. `scope-dispose.test.ts` fails the build
  unless every composer call is bound alone to a `const`
  (`const c = await composeX(…)`) and followed, past `if (!c.ok) return`
  guards or inside `if (c.ok) { … }`, by a `try` whose `finally` starts with
  an unconditional `[await] c.data.dispose()` (or `c.dispose()`): no code
  before it, no condition, `&&`, `?.`, argument or closure around it, and not
  in a generator, which never runs its `finally` if abandoned. A composer may
  be referenced only as the callee of such a call, so storing, passing,
  re-exporting or dynamically importing it fails, in the module that defines
  it as much as anywhere else. Only the composer modules may bind
  `openOrganizationScope`, and there only a composer calls it: in its own
  body, or through an unexported function that only composers call. Neither
  they nor `runtime/scope.ts` may hand it on under another name. Names are
  resolved through each file's imports, renamed and namespace imports and the
  `@/lib/community-management` and `@/lib/runtime` barrels included. A new
  composer module goes in the test's `COMPOSER_MODULES`; until it does, its
  own `openOrganizationScope` binding fails the test.
- `compose-concurrency.test.ts` composes billing and metering for two
  organizations at once. It checks that each composition runs on its own
  organization's client, that disposing one organization's scopes makes its
  capabilities refuse while the other's keep working, that plugin state is
  read per organization, and that the root registry returns to its starting
  size. `compose-fail-closed.test.ts` checks that a composer refusing on
  plugin state opens no scope, and that one whose capability fails to load
  disposes the scope it opened.
