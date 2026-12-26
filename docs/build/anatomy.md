# Anatomy of a plugin

This page reads one bundled plugin, metering, part by part, so a developer can see what a plugin in MGM is made of and where each part lives. It is for someone who has read [Where to begin](/build/) and wants to follow the code.

Every snippet is copied from the repository and links to its file. The rules behind each part are in [The Cordis runtime](/cordis-runtime); this page links to the section that states them.

::: warning Reference reading, not a tutorial
This page describes code that exists. It is not a step-by-step guide to writing a new plugin: [Write your first plugin](/build/tutorial) is. MGM cannot install a plugin at runtime: a plugin is added to the source and built in. See [Where to begin](/build/).
:::

## The parts at a glance

| Part | File | Lifetime |
|---|---|---|
| Catalog entry | [`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts) | Static data |
| Capability plugin and composer | [`src/lib/metering/compose.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/compose.ts) | One request |
| Capability (domain logic) | [`src/lib/metering/capability.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/capability.ts) | One request |
| Provider registration | [`src/lib/metering/providers-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/providers-plugin.ts) | The server process |
| GUI contribution | [`src/lib/metering/surface.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/surface.ts) and [`surface-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/surface-plugin.ts) | The server process |
| Routes | [`src/app/api/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/app/api) | One request |

The two lifetimes are the centre of the design. One root context for each server process holds the platform plugins. Each API call opens an isolated child scope, loads the capability plugins it needs, and disposes the scope when the request ends. See [Two lifetimes](/cordis-runtime#two-lifetimes).

## 1. The catalog entry

The catalog is a plain list with no server imports, so the server, Settings and the navigation all read the same definitions. Metering's entry begins:

```ts
export const METERING_PLUGIN: BundledPlugin = {
  name: METERING_PLUGIN_NAME,
  alias: "metering",
  version: METERING_PLUGIN_VERSION,
  displayName: "Metering",
  description:
    "Connects each microgrid to its metering source (OpenEMS today): connection testing, meter discovery and registration, meter-to-tenant assignments, consumption reads and the site's day, for one organization.",
  dependencies: [COMMUNITY_MANAGEMENT_PLUGIN_NAME],
  core: false,
```

Source: [`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts)

The fields of a catalog entry:

| Field | Meaning | Metering's value |
|---|---|---|
| `name` | The plugin's identifier, stored with each organization's plugin state | `metering` |
| `alias` | A short, unique prefix for the ids the plugin names, as in `metering.site-day` | `metering` |
| `version`, `displayName`, `description` | Shown in Settings → Plugins | `0.1.0`, "Metering" |
| `dependencies` | Plugins that must be on before this one can be turned on | Community management |
| `core` | A core plugin cannot be turned off and is never gated | `false` |
| `defaultEnabled` | Absent means on for an organization with no stored state. `false` means off until turned on | Absent |
| `provides` | The capabilities the plugin provides, from `MGM_CAPABILITIES`, each named as a behaviour | Measure Energy Use, Observe Energy Flows, Monitor Device Connectivity, Register Devices |
| `routes` | The API route prefixes the plugin owns | `/api/edges`, `/api/devices`, `/api/metering`, `/api/openems` and four more |
| `pages` | The signed-in pages the plugin owns, with the entity kind of each bracketed segment | Five pages under `/microgrids/[id]/` |
| `tables` | The tables the plugin owns | `devices`, `edges`, `tenant_devices`, `meter_readings` |

Ownership matters because the gate asks about a plugin. `getRouteOwner` finds the plugin whose `routes` entry or page path is the longest prefix of a path. A page entry names the kind of each bracketed segment, for example `{ id: "microgrid", edgeId: "edge" }`, so MGM can resolve which organization a page is about. A page served by a contributed view instead of a `page.tsx` carries `servedBy: "view"`. See [Catalog pages](/cordis-runtime#catalog-pages).

## 2. The capability plugin and its request-scoped service

The capability plugin is a Cordis plugin object. It declares what it needs with `inject`, and Cordis loads it only when those services exist. `MeteringPlugin` injects `mgmRequest`, which exists only inside a request scope, and `meteringProviders`, a platform service. It builds the capability for that one request and provides it:

```ts
    ctx.provide("meteringScope", scope);
    ctx.provide("meteringRegistry", registry);
    ctx.provide("metering", capability);
    ctx.effect(() => () => {
      active = false;
      registry.clear();
    });
```

Source: [`src/lib/metering/compose.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/compose.ts)

Three things to notice:

- **The service names are isolated for each request.** `meteringScope`, `meteringRegistry` and `metering` are all listed in `REQUEST_SERVICES` in [`src/lib/runtime/scope.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/scope.ts). A capability plugin that provides a new service name must add it there, or two concurrent requests collide.
- **The capability turns itself off.** The effect's cleanup sets `active` to false when the scope is disposed, so a reference kept after the request cannot write.
- **The plugin refuses the wrong audience.** Before anything else, `MeteringPlugin` calls `requireOrganizationAudience`, so it will not load into the tenant app's scope, which carries no organization access.

Routes do not load the plugin themselves. They call the composer, `composeMetering`, which does four things in order: it authenticates the caller and checks access to the organization, reads whether metering is on for that organization, opens the request scope, and loads `MeteringPlugin` into it. Because access is checked first, a caller without access gets `401` or `403` and learns nothing about the plugin's state.

The capability itself, `MeteringCapability` in `capability.ts`, imports no Cordis. ADR-001 keeps Cordis in the wiring only (`compose.ts`, `scope.ts` and the plugin files), and import-boundary tests in the capabilities' `__tests__` directories enforce it for those domain files. See [Why Cordis (ADR-001)](/adr/ADR-001-cordis-runtime-position).

## 3. The provider registry

Metering does not talk to a vendor directly. The platform plugin `metering-providers` provides a registry of provider factories, `meteringProviders`, on the root context. A source registers itself with a second platform plugin. This is the whole OpenEMS registration:

```ts
export const OpenEmsMeteringPlugin = {
  name: "openems-metering",
  inject: ["meteringProviders"],
  apply(ctx: Context) {
    // Registration is undone when this fiber unloads.
    ctx.effect(() =>
      ctx.meteringProviders.register("openems", (supabase) =>
        createOpenEmsMeteringProvider(supabase),
        { fallback: true }
      )
    );
  },
} satisfies Plugin.Object<void>;
```

Source: [`src/lib/metering/providers-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/providers-plugin.ts)

The factory receives the database client of whoever asks for a provider, normally the request's own client, so row-level security applies to the caller. The registry keeps factories only: a platform plugin holds no request data and no organization credential.

A registration may pass a `supports` selector that reads its own configuration for a microgrid. Exactly one matching provider is required. A provider whose selector matches comes ahead of a fallback, and an ambiguous or failed selection is an error; it never falls back silently. OpenEMS registers as the fallback.

Payments follows the same pattern: `payment-providers` provides `paymentProviderRegistry` on the root, and the Pesapal plugin registers the `pesapal` factory into it. That is why Pesapal is a separate catalog entry that depends on Payments.

A second metering source or payment provider is one more platform plugin shaped like this one. Billing and the routes do not change. The new plugin is added to `PLATFORM_PLUGINS` in [`src/lib/runtime/root.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/root.ts).

## 4. The gate on write routes

A write route of a plugin that is not core must refuse while the plugin is off for the organization. There are two ways to do it.

**Through a composer.** A route that uses the capability calls the composer, returns its refusal if there is one, and disposes the scope in `finally`:

```ts
  const composed = await composeMetering({
    supabase,
    organizationId: microgrid.communities.org_id,
  });
  if (!composed.ok) return mapError(composed);
```

```ts
  try {
    const result = await composed.data.metering.recordOpeningRegister({
      deviceId,
      readingKwh: body.reading_kwh,
      readAt: body.read_at,
    });
    if (!result.ok) return mapError(result);
    return NextResponse.json({ reading: result.data }, { status: 201 });
  } finally {
    await composed.data.dispose();
  }
```

Source: [`src/app/api/meter-readings/opening/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/meter-readings/opening/route.ts)

`composeMetering` answers `409 metering_disabled` while the plugin is off and `503 metering_gate_unavailable` when its state cannot be read, before it opens any scope. The plugin can be turned off between composition and the write, so the capability reads the state again (`requirePlugin` in `capability.ts`) before each write or provider call.

**Through `gateRoute`.** A route whose body still queries the database directly calls the gate first and returns the blocked response:

```ts
  const pluginGate = await gateRoute(supabase, {
    plugin: "metering",
    target: { kind: "edge", id: id },
    method: "PATCH",
  });
  if (pluginGate) return pluginGate;
```

Source: [`src/app/api/edges/[id]/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/edges/%5Bid%5D/route.ts)

The gate resolves the target's organization with one query under the caller's own access, then asks the database whether the plugin is on for that organization. Writes are refused while it is off; reads stay available; an unreadable state fails closed. Not every composer counts as a gate: the table in [Two lifetimes](/cordis-runtime#two-lifetimes) says which composers refuse a disabled plugin, and [The gate](/cordis-runtime#the-gate) states the full policy.

## 5. The GUI contribution

A plugin's place in the interface is a contribution to the GUI surface: definitions that MGM's interfaces render. Some of metering's setup pages are still ordinary pages outside the contract, and its navigation marks those entries `legacy: true`. Metering's contribution begins:

```ts
export const METERING_SURFACE: Contribution = {
  plugin: METERING_PLUGIN_NAME,
  nav: [
    {
      id: "metering.operations",
      title: "Operations",
      icon: "live",
      group: "operate",
      order: 40,
      view: "metering.site-day",
    },
```

Source: [`src/lib/metering/surface.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/surface.ts)

The same object goes on to declare the `metering.site-day` view with its loader, the plugin's actions (each one names an existing write route and its body schema), its watchers, which report signals such as a failed connection check, and its searches.

A platform plugin registers the contribution on the root:

```ts
export const MeteringSurfacePlugin = {
  name: "metering-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(METERING_SURFACE));
  },
} satisfies Plugin.Object<void>;
```

Source: [`src/lib/metering/surface-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/surface-plugin.ts)

Rules that follow from this shape:

- **It is registered by a platform plugin, never by the request-scoped capability plugin.** `mgmSurface` is a root service and stays out of `REQUEST_SERVICES`.
- **Registration is deterministic.** `contribute()` reads no environment, network or database. It throws on any broken rule, and a refused contribution stops the runtime.
- **Definitions are the same for every organization.** Whether a plugin is on for an organization is data, so the host filters contributions by plugin state when it serves a request.
- **An action is not a new way to write.** It describes an existing API route, which keeps its own gate and schema. The described API is generated from these actions; see [API](/reference/api).

[GUI surface](/cordis-runtime#gui-surface) has the full rules, and [The GUI contract (ADR-006)](/adr/ADR-006-gui-contract-v0) records the contract itself.

## 6. The tests that hold a plugin to the rules

Most of the rules above are checked by tests that run in the `Test` gate on every pull request. A new plugin fails them until it is wired correctly.

| Test | What it fails on |
|---|---|
| [`src/lib/runtime/__tests__/route-surface.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/route-surface.test.ts) | A write handler in any API route that neither calls a composer that refuses its plugin nor calls `gateRoute` or `checkGate`, and a route no catalog entry owns. The check is made for each handler, so a gated `PATCH` does not cover an ungated `DELETE` in the same file. |
| [`src/lib/gui/__tests__/gui-surface.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/__tests__/gui-surface.test.ts) | What a contribution names: its routes, body schemas, links, and the capability methods its modules use. A contributing plugin lists its surface module in the test's `SURFACE_MODULES`. |
| [`src/lib/plugins/__tests__/catalog-pages.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/catalog-pages.test.ts) | A plugin page with no catalog entry, an entry with no page, a segment whose kind differs from the pinned one, or a page whose owner or release state differs from the pinned lists. |
| [`src/lib/plugins/__tests__/default-off-plugins.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/default-off-plugins.test.ts) | The catalog's list of plugins that are off by default differing from the database's list, and a bundled plugin missing from the database's plugin-name checks. So a new plugin ships with the migration that names it. |
| [`src/lib/plugins/__tests__/bundled.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/__tests__/bundled.test.ts) | The catalog itself: aliases, defaults, and the dependency rules of `validatePluginToggle`. |
| [`src/lib/runtime/__tests__/scope-dispose.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/scope-dispose.test.ts) | A composer call whose scope is not disposed in a `finally` block. |
| [`src/lib/runtime/__tests__/runtime.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/runtime.test.ts) | Builds the same root context production builds, so a contribution the surface would refuse fails here first. |

`route-surface.test.ts` is a source-level guardrail, not a proof of all control flow: branches, the handling of a composer's result and the order of writes still need review. Exemptions from the gate rule need a written reason in [`route-rules.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/route-rules.ts).

## Where a new plugin touches the repository

Reading the metering plugin back as a list, a new capability plugin touches at least the following. The list is not complete, and nobody has yet added a plugin by following it:

1. The catalog, `src/lib/plugins/bundled.ts`: its entry, with routes, pages and tables.
2. A migration that names the plugin in the database's plugin-name checks, creates its tables with row-level security, and, if the plugin is off by default, adds it to the database's default-off list.
3. Its capability directory under `src/lib/`: domain files with no Cordis imports, and the wiring (`compose.ts`, `scope.ts`, plugin files).
4. `REQUEST_SERVICES` in `src/lib/runtime/scope.ts`, for each service name it provides.
5. `PLATFORM_PLUGINS` in `src/lib/runtime/root.ts`, for its surface plugin and any provider registration.
6. Its API routes, each write gated.
7. Its surface contribution, and the test lists that pin it.

Most of these files are code-owned, so the change needs a code owner's review ([Contribute](/community/contributing)). The detailed rules for each step are in [The Cordis runtime](/cordis-runtime), and [Plugin reference](/build/reference) lists them by part.
