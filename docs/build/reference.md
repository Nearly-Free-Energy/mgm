# Plugin reference

This page lists the pieces a plugin is made from and the rules each one keeps. It is for a developer who has worked through [Write your first plugin](/build/tutorial) and needs to look something up. Each section links to the part of [The Cordis runtime](/cordis-runtime) that states the rule; where this page and that one differ, that one and the code are right.

MGM is before 0.1. Every name here is today's and may change between releases.

## The catalog entry

A bundled plugin is described by one `BundledPlugin` object in [`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts). The file has no server imports, so the server, Settings and the navigation read the same definitions.

| Field | Type | Meaning |
|---|---|---|
| `name` | `MgmPluginName` | The plugin's identifier. Each organization's plugin state is stored under it, and the gate's refusal codes are built from it. `MgmPluginName` is a closed list of the bundled names. |
| `alias` | `string` | A short prefix for the ids the plugin names, as in `billing.period`: lowercase letters, digits and hyphens, starting with a letter, and unique in the catalog. |
| `version` | `string` | The plugin's version, shown in Settings → Plugins. |
| `displayName` | `string` | The name people see. The gate uses it in its messages. |
| `description` | `string` | One or two sentences, shown in Settings → Plugins. |
| `dependencies` | `MgmPluginName[]` | The plugins that must be on before this one can be turned on. This one cannot be turned off while a plugin that depends on it is on. |
| `core` | `boolean` | A core plugin cannot be turned off and is never gated. The organization directory is the only one. |
| `defaultEnabled` | `false`, or absent | Absent means the plugin is on for an organization that has no stored state for it. `false` means it is off until someone turns it on for that organization. The database keeps the same list; see below. |
| `provides` | `MgmCapability[]` | The capabilities the plugin provides, from `MGM_CAPABILITIES` in the same file. Each is named as a behaviour, a verb phrase such as "Measure Energy Use", never a noun such as "Metering", so it keeps its name when its implementation changes. A plugin may provide several, and several plugins may provide one, as Payments and its provider Pesapal both provide "Collect Payments". An application on top of other plugins, such as the tenant app, provides none. A capability MGM needs that the list lacks is added there first. These are what the plugin lets people do, not the request-scoped service a capability plugin provides (`metering`, `billing`) described below. |
| `routes` | `string[]` | The route prefixes the plugin owns. Every API route must have an owner. |
| `pages` | `CatalogPage[]` | The signed-in pages the plugin owns. Each has its `path`, the entity kind of every bracketed segment in `params`, and `servedBy: "view"` when a contributed view serves it and no `page.tsx` exists. |
| `tables` | `string[]` | The tables the plugin owns. |

Things that follow from an entry:

- **Ownership.** `getRouteOwner` finds the plugin whose `routes` entry or page path is the longest prefix of a path. The gate rule is checked against that owner. See [Catalog pages](/cordis-runtime#catalog-pages).
- **Switching.** `validatePluginToggle` applies the dependency rules and refuses a name the catalog does not list. [Turn plugins on and off](/operate/plugins#order-of-changes) lists its refusals.
- **The database names the plugin too.** A migration adds a new plugin to the database's plugin-name checks and to the function that stores a change, and a plugin that is off by default goes into the database's default-off list in the same commit. See [The gate](/cordis-runtime#the-gate).

The tutorial's example has an entry of its own that no catalog lists: [`catalog-entry.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/catalog-entry.ts).

## Platform and request lifetimes

A Cordis plugin in MGM has one of two lifetimes. [Two lifetimes](/cordis-runtime#two-lifetimes) is the full statement.

| | Platform plugin | Capability plugin |
|---|---|---|
| Loaded into | The root context, by `getMgmRuntime()` | One request's isolated scope, by a composer |
| Lives for | The server process | One request |
| Listed in | `PLATFORM_PLUGINS` in [`root.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/root.ts) | Nowhere: its composer loads it |
| Injects | Root services, such as `meteringProviders` or `mgmSurface` | `mgmRequest`, and the root services it needs |
| May hold | Factories and definitions. No request data, no organization's credential and no database client | The request's client, organization and roles |
| Typical job | Register a provider, or a GUI contribution | Provide the capability as a service |

Both kinds use the same three Cordis calls:

- **`inject`** names the services a plugin needs. Cordis loads the plugin only when they exist, and `requireActive` in `root.ts` turns a plugin that did not become active into an error.
- **`ctx.provide(name, value)`** makes a service available on the context the plugin was loaded into.
- **`ctx.effect(fn)`** runs `fn` and keeps the function it returns. Cordis calls that function when the plugin is unloaded, so a registration or a guard is undone with the plugin.

### Root services

| Service | What it is | Provided by |
|---|---|---|
| `mgmCatalog` | The bundled plugin catalog | `mgm-catalog` |
| `mgmGate` | The plugin gate | `mgm-gate` |
| `mgmSurface` | The GUI surface: contributions and installed interfaces | `mgm-surface` |
| `meteringProviders` | The registry of metering sources | `metering-providers` |
| `paymentProviderRegistry` | The registry of payment providers | `payment-providers` |
| `mailTransports` | The registry of mail transports | `mail-transports` |
| `modelProviders` | The registry of model providers | `model-providers` |

Their types are declared in [`src/lib/runtime/services.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/services.ts).

## Request services

`REQUEST_SERVICES` in [`src/lib/runtime/scope.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/scope.ts) lists every service a request may provide. Each request gets its own slot for each name. A capability plugin that provides a name missing from the list shares one slot across concurrent requests, and Cordis rejects the second `provide`, so the omission fails loudly and leaks nothing. A test fails when this table and the list differ.

| Service | Provided by |
|---|---|
| `mgmRequest` | The request scope itself, when `openOrganizationScope` opens it |
| `organizationScope` | Community management |
| `communityManagement` | Community management |
| `meteringScope` | Metering |
| `meteringRegistry` | Metering, and billing review |
| `metering` | Metering |
| `meteringSiteReader` | Metering, in the `monitoring-evaluate` job's worker scope only |
| `billingScope` | Billing |
| `billing` | Billing |
| `issuedInvoices` | Billing's contract, in an organization's request and the `erpnext-sync` job's worker scope |
| `customerAccounts` | Community management's contract, in an organization's request and the `erpnext-sync` job's worker scope |
| `organizationMicrogrids` | Community management's contract, in an organization's request only |
| `billingReview` | Billing review |
| `paymentsScope` | Payments |
| `paymentProviders` | Payments |
| `payments` | Payments |
| `tenantAppScope` | Tenant app |
| `tenantApp` | Tenant app |
| `operationsScope` | Investigations |
| `operations` | Investigations |
| `notifyingScope` | Notifying |
| `notifying` | Notifying |
| `notifyingDelivery` | Notifying, in a worker scope of the `notifying-deliver` job only |
| `monitoringScope` | Monitoring |
| `monitoring` | Monitoring |
| `monitoringWorker` | Monitoring, in the `monitoring-evaluate` job's worker scope only |
| `erpnextScope` | ERPNext |
| `erpnext` | ERPNext |
| `erpnextSync` | ERPNext, in the `erpnext-sync` job's worker scope only |

`mgmSurface` and the provider registries are root services and stay out of this list: a request scope that isolated one of them would see it empty.

## The request scope

These are in [`src/lib/runtime/scope.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/scope.ts).

| Function | What it does |
|---|---|
| `authorizeOrganization(supabase, organizationId)` | The access step of an organization's request: the id is a UUID, a person is signed in, and they are a super admin or a manager of that organization. It answers the user and their roles, or one of `invalid_org`, `unauthenticated`, `forbidden`. |
| `authorizeTenant(supabase, tenantId)` | The access step of a tenant's request about one unit they rent. Staff rows do not count. |
| `openOrganizationScope(request, options)` | Creates the isolated child of the root and provides `mgmRequest` in it. It does not authenticate or authorize: the caller has done that. `options.isolate` adds service names to isolate, for tests and new plugins. `options.audience` is `"organization"` unless the composer says `"tenant"` or, with `options.worker`, `"worker"`. |
| `scope.load(plugin, config)` | Loads a capability plugin into the request and waits until it is active. |
| `scope.dispose()` | Unloads everything loaded for the request, newest first. Calling it again does nothing. |

What `mgmRequest` carries: `organizationId`, `userId`, `roles`, the caller's `supabase` client, the `audience`, the `caller` (a browser session, or a client acting for the person) and, for a worker's request only, the `worker` (the worker, its job and the leased run).

A capability plugin that trusts `organizationId` or `roles` calls `requireOrganizationAudience(request, name)` first in `apply`. It throws unless the request's audience is `"organization"`, so the plugin never loads into a tenant's request, or a worker's unless it passes the job's name in `{ workerJobs }`.

Only a composer may call `openOrganizationScope`, and only from a module listed in `COMPOSER_MODULES` in [`scope-dispose.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/scope-dispose.test.ts). See [Lifetime notes](/cordis-runtime#lifetime-notes).

## Composers

A composer is the function a route calls. It checks access, decides on the plugin's state, opens the scope and loads the capability plugin. The caller disposes the composition in a `finally` block. The bundled composers differ in what they check, and a route must supply whatever its composer does not:

| Composer | Checks access | Refuses a disabled plugin |
|---|---|---|
| `composeCommunityManagement` | Yes, as staff of the organization | Yes: `409`, or `503` when the state cannot be read |
| `composeMetering` | Yes | Yes: `409` or `503` |
| `composeBilling` | Yes | Yes: `409` or `503` |
| `composeOperations` | Yes | Yes, reads included: `409` or `503` |
| `composeOperationsReader` | Yes | No. It hands out the capability's two reads only, so stored investigations stay readable while the plugin is off |
| `composeNotifying` | Yes | Yes, reads included: `409` or `503` |
| `composeNotifyingReader` | Yes | No. It hands out a person's own subscriptions and the delivery health only, so the subscriptions page stays readable while the plugin is off |
| `composeMonitoring` | Yes | Yes, reads included: `409` or `503` |
| `composeMonitoringReader` | Yes | No. It hands out the reads of stored incidents and of when each microgrid was last checked only, so the incident pages stay readable while the plugin is off |
| `composeErpnext` | Yes | Yes: `409` or `503` |
| `composeTenantApp` | Yes, as the unit's tenant, not as staff | Yes, reads included: `409` or `503` |
| `composePayments` | Yes | New checkouts only, inside the capability |
| `composePaymentsPublic` | No: the caller has no user session | New checkouts only, inside the capability |
| `composeBillingReview` | No | No |
| `composeWorker` | No: one leased run of an application job, called by a worker route after the scheduler's secret | For a job that skips while its plugin is off: `plugin_off`, so the run takes no work from that organization. Not for a job that runs while it is off |

A composer that refuses a disabled plugin checks access first, so a caller without access gets `401` or `403` and learns nothing about the plugin. A call to a composer counts as gating a write route only when the composer is in the `COMPOSERS` map of [`route-surface.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/route-surface.test.ts). The table in [Two lifetimes](/cordis-runtime#two-lifetimes) is the source of this one.

The plugin can be turned off between composition and a write, so the capabilities behind the composers that refuse read its state again before each write or provider call.

## The gate

The gate decides whether a plugin is live for the organization a request targets. It is in [`src/lib/runtime/gate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/gate.ts), and [The gate](/cordis-runtime#the-gate) states its policy.

### Helpers

| Helper | Use |
|---|---|
| `gateRoute(supabase, request)` | For a route. It answers the response to send when the gate blocks the request, or `null` to continue. |
| `checkGate(supabase, request)` | For a composer or a route that needs the decision itself. It answers a `GateDecision`. |
| `gateResponse(decision)` | Turns a blocking decision into the JSON response: `error` with the message, `code`, and the decision's status. |
| `MgmGate` | The class behind them, provided on the root as `mgmGate`. `check` is the method the helpers call. |
| `resolveTargetOrganization(supabase, target)` | Finds the organization that owns a record, through the caller's own client. It answers `null` for a record the caller cannot see. |

A request to the gate names:

- `plugin`: the plugin that owns the route.
- `target`: the record the request is about, as a kind and an id. The kinds are `organization`, `community`, `microgrid`, `edge`, `device`, `tenant`, `billingPeriod`, `lineItem`, `rateSchedule` and `paymentAttempt`.
- `method`: the route's HTTP method. `POST`, `PUT`, `PATCH` and `DELETE` are writes.
- `access`, optional: `"write"` gates a request that calls the plugin's outside integration even when it is a `GET`; `"read"` exempts a `POST` that only computes a preview.

### Answers

| Case | The gate's answer |
|---|---|
| The plugin is not in the catalog | It throws: `Unknown MGM plugin "NAME"` |
| A read, or a core plugin | The request continues. The plugin's state is not read |
| The caller cannot see the target, or it does not exist | The request continues with no organization. The route's own `404` or `403` applies |
| The plugin is on for the target's organization | The request continues, with the organization's id |
| The plugin is off | `409` with the code `PLUGIN_disabled` |
| The organization or the plugin's state cannot be read | `503` with the code `PLUGIN_gate_unavailable`: writes fail closed |

`PLUGIN` is the plugin's name with hyphens as underscores, so `community-management` gives `community_management_disabled`. The message for a disabled plugin comes from [`disabled-messages.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/disabled-messages.ts) when the plugin has one there, and otherwise names the plugin by its `displayName`.

A missing state row means the plugin's default, so existing organizations need no backfill. Disabling a plugin deletes nothing.

The tutorial's [`gating.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/gating.test.ts) runs the unknown plugin, the read, the plugin on, the plugin off and the unreadable plugin state. The core plugin, the target the caller cannot see and the failed organization lookup are in [`gate.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/gate.test.ts).

## Provider registries

A registry is a root service that holds factories. A provider is one more platform plugin that registers into it; [Cookbook](/build/cookbook) has a recipe for each.

| | Metering sources | Payment providers |
|---|---|---|
| Root service | `meteringProviders` | `paymentProviderRegistry` |
| Class | `MeteringProviderFactories` | `PaymentProviderRegistry` |
| Registers | A name, a factory that takes the asking client, and a selection: `supports` or `fallback` | A name and a `ProviderFactory` |
| A consumer asks | `forRequest(client)`, which reads from the one source that serves the microgrid, or `select(client, microgridId)` for its name | `forAccount(account)`, for the provider of a merchant account, or `testConfiguration(input)` |
| An unknown name | `create` throws | The answer is a refusal with the code `payments_unknown_provider` |
| Registered twice | `register` throws | `register` throws |

`register` returns the function that removes the registration, which is why a registration is written inside `ctx.effect`.

## Surface contributions

A plugin's place in MGM's interfaces is a contribution to the GUI surface: data and references to its existing API routes, never interface components. [The GUI contract (ADR-006)](/adr/ADR-006-gui-contract-v0) records the contract, which is experimental while its version is 0.x, and [GUI surface](/cordis-runtime#gui-surface) states the rules. In outline:

- A contribution is a `Contribution` object from [`src/lib/gui/surface.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/surface.ts). It names its `plugin` and may carry `nav`, `views`, `actions`, `signals`, `status`, `search` and `entities`.
- A platform plugin registers it on the root with `ctx.effect(() => ctx.mgmSurface.contribute(…))`. The request-scoped capability plugin never does.
- `contribute()` checks the contribution when it registers and throws on any broken rule. A refused contribution stops the runtime. The check reads no environment, network or database, so the `Test` job refuses exactly what production would.
- A view has a loader, which is handed its own request. An action describes an existing write route, which keeps its own gate and body schema; an action is not a new way to write. Every action declares what a repeated send does.
- Definitions are the same for every organization. Whether a plugin is on for an organization is data, so the host filters by plugin state when it serves a request.
- The routes, the gate and the database stay the authority for every read and write, whatever a contribution says.

[Anatomy of a plugin](/build/anatomy#5-the-gui-contribution) shows metering's contribution. The tutorial's example contributes nothing to the surface: the files that pin a contribution are code-owned.

## The tests that hold a plugin to the rules

These run in the `Test` job on every pull request. A new bundled plugin fails them until it is wired correctly.

| Test | What it fails on | The rule |
|---|---|---|
| [`runtime.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/runtime.test.ts) | A root that does not build, a contribution the surface refuses, a request service that is not isolated, and the Cordis behaviour the request scopes rely on | [Two lifetimes](/cordis-runtime#two-lifetimes) |
| [`route-surface.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/route-surface.test.ts) | A write handler that neither calls a composer that refuses its plugin nor calls the gate, and a route no catalog entry owns | [The gate](/cordis-runtime#the-gate) |
| [`described-writes.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/described-writes.test.ts) | A released write handler that no action names and no written entry excuses | [GUI surface](/cordis-runtime#gui-surface) |
| [`scope-dispose.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/scope-dispose.test.ts) | A composer call whose scope is not disposed in a `finally` block, and a scope opened outside a listed composer module | [Lifetime notes](/cordis-runtime#lifetime-notes) |
| [`compose-fail-closed.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/compose-fail-closed.test.ts) | A composer whose refusal differs from the gate's, or that opens a scope before refusing | [Two lifetimes](/cordis-runtime#two-lifetimes) |
| [`compose-concurrency.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/compose-concurrency.test.ts) | Two organizations' compositions sharing a client or a capability, and a root that grows | [Lifetime notes](/cordis-runtime#lifetime-notes) |
| [`request-audience.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/request-audience.test.ts) | A capability plugin that loads into the other audience's scope | [Two lifetimes](/cordis-runtime#two-lifetimes) |
| [`bundled.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/bundled.test.ts) | The catalog itself: aliases, defaults and the dependency rules | [The gate](/cordis-runtime#the-gate) |
| [`catalog-pages.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/catalog-pages.test.ts) | A plugin page with no catalog entry, an entry with no page, and a page whose owner, segment kinds or release state differ from the pinned lists | [Catalog pages](/cordis-runtime#catalog-pages) |
| [`default-off-plugins.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/default-off-plugins.test.ts) | The catalog's default-off list differing from the database's, and a bundled plugin the database's checks do not name | [The gate](/cordis-runtime#the-gate) |
| [`gui-surface.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/__tests__/gui-surface.test.ts) | What a contribution names: its routes, body schemas, links and the capability methods its modules use | [GUI surface](/cordis-runtime#gui-surface) |
| [`service-role-session-check.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/__tests__/service-role-session-check.test.ts) | A new path to the service role or a stored credential that is not listed with its session check | [Two lifetimes](/cordis-runtime#two-lifetimes) |
| A capability's own `import-boundary.test.ts`, such as [metering's](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/__tests__/import-boundary.test.ts) | A domain file that imports a database client, a vendor package or the framework | [Why Cordis (ADR-001)](/adr/ADR-001-cordis-runtime-position) |

`route-surface.test.ts` is a source-level guardrail, not a proof of all control flow. Database-backed tests, such as [`gate.db.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/gate.db.test.ts), check the gate against a real database; see [Database verification](/cordis-runtime#database-verification).

The example's own tests are in [`src/lib/examples/__tests__/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/examples/__tests__), and the tutorial names each one.
