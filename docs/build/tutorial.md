# Write your first plugin

This page walks through a small, complete example: a metering source registered by a platform plugin, and a capability that lives for one request. It is for a developer who has read [Where to begin](/build/) and wants to see each Cordis concept in MGM's own code, with a test that proves it.

Every code block below is copied from a file in the repository, and each step names the tests that prove what it says. A test of its own, [`docs-code.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/docs-code.test.ts), fails if a block stops matching its file or a named test no longer exists.

## Before you start

- **The example runs on Cordis `4.0.0-rc.12`**, the exact version `package.json` pins. It is a release candidate; [Why Cordis (ADR-001)](/adr/ADR-001-cordis-runtime-position) records the decision and its conditions.
- **The example is original to MGM.** It and these pages were written from MGM's own code; nothing is adapted from another project's documentation, so no attribution applies beyond MGM's own [`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE).
- **The example is not a bundled plugin.** It lives in [`src/lib/examples/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/examples). Nothing adds it to the plugin catalog or to the runtime's platform plugins, so no installation loads it and Settings does not list it. Its tests load it themselves.
- **It uses MGM's real runtime.** The root context, the provider registry, the request scopes and the gate in the tests are the ones MGM runs. The only stand-in is the database behind each caller's client ([`fakes.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/fakes.ts)), which answers three reads: who is signed in, their role rows, and whether a plugin is on for an organization.

::: warning What this tutorial does not do
It does not add a plugin to an installation. MGM loads only the plugins compiled into its build, and the files that would bundle a new one are code-owned. [What a bundled plugin adds](#what-a-bundled-plugin-adds) lists those steps, with the real plugin that shows each. They are described here, not tested here.
:::

### Run the tests

With the repository cloned and `npm install` run ([Quick start](/start/quickstart)):

```bash
npx vitest run src/lib/examples
```

The tests need no database and no network. They are part of the `lib` project in `vitest.config.ts`, so `npm test` and the `Test` job run them on every pull request.

### The files

| File | What it is | Lifetime |
|---|---|---|
| [`flat-rate/provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/provider.ts) | The metering source: domain code, no Cordis | Built when asked for |
| [`flat-rate/provider-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/provider-plugin.ts) | The platform plugin that registers the source | The server process |
| [`flat-rate/usage-estimate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/usage-estimate.ts) | The capability: domain code, no Cordis | One request |
| [`flat-rate/usage-estimate-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/usage-estimate-plugin.ts) | The capability plugin that provides it | One request |
| [`flat-rate/catalog-entry.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/catalog-entry.ts) | The catalog entry the plugin would have if it were bundled | Static data |
| [`__tests__/compose-usage-estimate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/compose-usage-estimate.ts) | The composer a route would call | One request |

The two lifetimes are the centre of the design; [Two lifetimes](/cordis-runtime#two-lifetimes) states them.

## Step 1: write the source as plain code

A metering source implements `MeteringProvider` from [`src/lib/metering/types.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/types.ts). Only `getReadings` is required. The example gives every meter the same energy for each whole day, so it needs no backend:

<!-- source: src/lib/examples/flat-rate/provider.ts -->
```ts
export class FlatRateMeteringProvider implements MeteringProvider {
  /** Its figures are generated, not measured, so a view can label them. */
  readonly synthetic = true as const;

  constructor(private readonly kwhPerDay: number) {
    if (!Number.isFinite(kwhPerDay) || kwhPerDay < 0) {
      throw new Error("The flat-rate source needs a daily energy of zero or more");
    }
  }

  async getReadings(request: MeteringReadRequest): Promise<DeviceReading[]> {
    const days = wholeDays(request.startDate, request.endDate);
    return request.devices.map((device) => ({
      deviceId: device.id,
      usageKwh: days * this.kwhPerDay,
      startDate: request.startDate,
      endDate: request.endDate,
    }));
  }
}
```

Source: [`src/lib/examples/flat-rate/provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/provider.ts)

This file imports no Cordis. ADR-001 keeps Cordis in the wiring only, so that the runtime could be replaced behind the composers and the gate.

Proved by:

- `lifecycle.test.ts`: "keeps Cordis out of the example's domain files, as ADR-001 keeps it out of a capability's"

## Step 2: register it with a platform plugin

A platform plugin is a Cordis plugin object loaded once into the root context. It says what it needs with `inject`, and Cordis loads it only when those services exist. Here it needs `meteringProviders`, the registry the bundled `metering-providers` plugin provides:

<!-- source: src/lib/examples/flat-rate/provider-plugin.ts -->
```ts
export function flatRateMeteringPlugin(options: FlatRateOptions) {
  return {
    name: "example-flat-rate-metering",
    inject: ["meteringProviders"],
    apply(ctx: Context) {
      // Registration is undone when this fiber unloads.
      ctx.effect(() =>
        ctx.meteringProviders.register(
          FLAT_RATE_PROVIDER,
          // A source that calls a vendor keeps this client and reads its own
          // configuration through it. This one has nothing to read.
          () => new FlatRateMeteringProvider(options.kwhPerDay),
          { supports: options.supports }
        )
      );
    },
  } satisfies Plugin.Object<void>;
}
```

Source: [`src/lib/examples/flat-rate/provider-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/provider-plugin.ts)

Three things to notice:

- **`ctx.effect` ties the registration to the plugin's life.** `register` returns a function that removes the registration. Returning it from the effect means Cordis calls it when the plugin's fiber is disposed.
- **The registry holds a factory, not a provider.** The factory is called with the client of whoever asks, normally the request's own, so row-level security applies to the caller. A platform plugin holds no request data and no organization credential.
- **`supports` says which microgrids the source serves.** The registry asks it through the caller's client. Exactly one source must match a microgrid: a source whose selector matches comes ahead of a fallback, and an ambiguous or failed selection is an error.

The bundled registration this is shaped like is `OpenEmsMeteringPlugin` in [`src/lib/metering/providers-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/providers-plugin.ts), which registers as the fallback.

A consumer never names a source. Billing asks the registry for `forRequest(client)` and reads from whichever source serves the microgrid, so a new source changes nothing in billing or the routes.

Proved by:

- `provider-registration.test.ts`: "registers the source under its name, and the registry builds it by that name"
- `provider-registration.test.ts`: "answers a name nothing registered with an error, never another source"
- `provider-registration.test.ts`: "refuses a second registration of the same name, and unloads what the failed start had loaded"
- `provider-registration.test.ts`: "is chosen for the microgrids its selector answers for, ahead of the OpenEMS fallback"
- `provider-registration.test.ts`: "serves a consumer that names no source: billing's forRequest reads from it unchanged"
- `provider-registration.test.ts`: "registers beside the bundled sources on the root MGM runs, and leaves it as it was when unloaded"
- `lifecycle.test.ts`: "removes the source from the registry when the platform plugin's fiber is disposed"

## Step 3: write the capability as plain code

A capability is what a request uses. The example's is small: the energy a set of meters used over a period, read from whichever source serves the microgrid.

<!-- source: src/lib/examples/flat-rate/usage-estimate.ts -->
```ts
export class UsageEstimate {
  private asked = 0;

  constructor(
    readonly scope: UsageEstimateScope,
    private readonly provider: MeteringProvider,
    private readonly isActive: () => boolean,
    /** The organization a microgrid belongs to, or null when the caller cannot see it. */
    private readonly organizationOf: (microgridId: string) => Promise<string | null>
  ) {}

  /** How many totals this request has asked for. One request's count, never another's. */
  get requests(): number {
    return this.asked;
  }

  async total(request: MeteringReadRequest): Promise<UsageTotal> {
    if (!this.isActive()) throw new Error("The request this usage estimate was made for has ended");
    this.asked += 1;
    // The scope's organization is the one access and the gate were checked
    // for. A microgrid of any other organization is refused before a source
    // is asked, in the same words as one the caller cannot see.
    if ((await this.organizationOf(request.microgridId)) !== this.scope.organizationId) {
      throw new Error("This microgrid is not in the organization this request was made for");
    }
    const readings = await this.provider.getReadings(request);
    const missing = readings.some((reading) => reading.usageKwh === null);
    return {
      totalKwh: missing ? null : readings.reduce((sum, reading) => sum + (reading.usageKwh ?? 0), 0),
      meters: readings.length,
    };
  }
}
```

Source: [`src/lib/examples/flat-rate/usage-estimate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/usage-estimate.ts)

It takes what it needs as arguments: the scope it acts for, a provider, an `isActive` guard and a function that answers which organization a microgrid belongs to. It imports no Cordis, no database client and no route code, so it can be tested alone. It also holds state, the count of requests, which makes isolation between requests something a test can observe.

## Step 4: provide it for one request

The capability plugin is the second kind of Cordis plugin. It injects `mgmRequest`, which exists only inside a request's scope, so it can load nowhere else:

<!-- source: src/lib/examples/flat-rate/usage-estimate-plugin.ts -->
```ts
export const UsageEstimatePlugin = {
  name: "example-usage-estimate",
  inject: ["mgmRequest", "meteringProviders"],
  apply(ctx: Context) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "The usage estimate example");
    if (!request.userId) throw new Error("The usage estimate example requires an authenticated user");
    let active = true;
    const estimate = new UsageEstimate(
      { organizationId: request.organizationId, userId: request.userId },
      // Bound to this request's client: the registry asks each source's
      // selector through it, so the caller's row-level security applies.
      ctx.meteringProviders.forRequest(request.supabase),
      () => active,
      organizationOfMicrogrid(request.supabase)
    );
    ctx.provide(USAGE_ESTIMATE_SERVICE, estimate);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<void>;
```

Source: [`src/lib/examples/flat-rate/usage-estimate-plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/usage-estimate-plugin.ts)

What each line is for:

- **`requireOrganizationAudience` comes first.** The plugin trusts `organizationId` as access its composer has checked. A tenant's request carries an organization the caller need not be staff of, so the plugin refuses to load into one.
- **That trust covers the organization only.** The composer checked access and the gate for one organization, and a request may name any microgrid. So the capability looks up each microgrid it is asked about through the request's own client, and refuses one that is not in its organization before any source is asked, as the bundled capability in [`src/lib/metering/capability.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/capability.ts) does. The lookup is the last argument, `organizationOfMicrogrid` in the same file. It gives the same refusal for a microgrid the caller cannot see, so the answer does not say whether one exists.
- **`ctx.provide` makes the service available in this request's scope only.** The plugin also declares the service's type on Cordis's `Context`, in the same file.
- **The effect's cleanup turns the capability off.** When the scope is disposed, `active` becomes false, so a reference kept after the request cannot be used.

### Why two requests do not collide

`openOrganizationScope` in [`src/lib/runtime/scope.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/scope.ts) creates an isolated child of the root for each request. Isolation gives the request its own slot for every service name listed in `REQUEST_SERVICES`. A bundled plugin adds its service names to that list. The example is not bundled and that file is code-owned, so the example passes its name in the `isolate` option instead, which exists for tests and new plugins.

If a service name is not isolated, the second request to provide it fails: Cordis rejects the second `provide`. The omission is loud, never a leak.

Proved by:

- `isolation.test.ts`: "gives two concurrent requests their own service, with their own state"
- `isolation.test.ts`: "ends one request without touching the other"
- `isolation.test.ts`: "refuses a microgrid of another organization before any source is asked, and reads its own through its own client"
- `isolation.test.ts`: "refuses another organization's microgrid to a person who can see both, so one organization's request does not reach another's"
- `isolation.test.ts`: "fails loudly, and leaks nothing, when a service name is not isolated"
- `isolation.test.ts`: "refuses to load into a tenant's request, whose organization the caller need not be staff of"
- `lifecycle.test.ts`: "ends the capability and removes its service when the request's scope is disposed"

## Step 5: compose it behind the gate

A route does not open a scope itself. It calls a composer, which checks access, asks the gate, opens the scope and loads the plugin, in that order. The example's composer begins:

<!-- source: src/lib/examples/__tests__/compose-usage-estimate.ts -->
```ts
  // 1. Who is calling, and may they act on this organization?
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return { ok: false, ...ACCESS_REFUSALS[access.reason] };

  // 2. Is the plugin on for the organization? The capability calls a
  //    metering source, so it asks metering's gate, and as a write: a read
  //    that calls a plugin's outside integration is gated like one.
  const gate = await checkGate(options.supabase, {
    plugin: METERING_PLUGIN_NAME,
    target: { kind: "organization", id: options.organizationId },
    method: "GET",
    access: "write",
  });
  if (!gate.ok) return gate;
```

Source: [`src/lib/examples/__tests__/compose-usage-estimate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/compose-usage-estimate.ts)

Access is checked first, so a caller without it gets `401` or `403` and learns nothing about the plugin's state. Then the gate answers one of three ways:

| The plugin's state | The gate's answer |
|---|---|
| On | The request continues |
| Off | `409` with the code `metering_disabled` |
| Cannot be read | `503` with the code `metering_gate_unavailable`: writes fail closed |

A read is not gated unless the caller asks for it to be, as this composer does with `access: "write"`. [The gate](/cordis-runtime#the-gate) states the full policy.

Only then does the composer open the scope and load the plugin:

<!-- source: src/lib/examples/__tests__/compose-usage-estimate.ts -->
```ts
  const scope = await openOrganizationScope(
    {
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    },
    { isolate: [USAGE_ESTIMATE_SERVICE] }
  );
  try {
    await scope.load(UsageEstimatePlugin);
    const estimate = scope.ctx.get(USAGE_ESTIMATE_SERVICE);
    if (!estimate) throw new Error("The usage estimate did not register");
    return { ok: true, data: { estimate, dispose: () => scope.dispose() } };
  } catch (error) {
    await scope.dispose();
```

Source: [`src/lib/examples/__tests__/compose-usage-estimate.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/compose-usage-estimate.ts)

The caller owns `dispose` and calls it in a `finally` block. A scope that is never disposed stays registered on the root for the life of the process, holding the caller's database client.

The example asks the gate of the bundled metering plugin because the runtime's catalog does not list the example's entry, and the gate knows only plugins in the catalog. The second group of gating tests builds a gate whose catalog also lists the example's entry, to show what an entry gives a plugin: refusal codes named after it, and the display name in the message.

::: info Why the composer is in the tests directory
Only the modules listed in `COMPOSER_MODULES` in [`scope-dispose.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/scope-dispose.test.ts) may call `openOrganizationScope`, and that list names the bundled plugins' composers. A bundled plugin's composer is its `compose.ts`, listed there. The real one to read is `composeMetering` in [`src/lib/metering/compose.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/compose.ts).
:::

Proved by:

- `gating.test.ts`: "refuses a write with 409 metering_disabled while the plugin is off"
- `gating.test.ts`: "hands a route the response to send: gateRoute answers 409 with the code, or null to continue"
- `gating.test.ts`: "lets a read through while the plugin is off, without asking for its state"
- `gating.test.ts`: "fails closed with 503 metering_gate_unavailable when the plugin's state cannot be read"
- `gating.test.ts`: "does not know a plugin the catalog does not list"
- `gating.test.ts`: "names the refusal after the plugin, hyphens as underscores, with the catalog's display name"
- `gating.test.ts`: "passes a write with the organization it resolved while the plugin is on"
- `gating.test.ts`: "refuses with the gate's own answer while the plugin is off, and opens no scope"
- `gating.test.ts`: "refuses with 503 when the plugin's state cannot be read"
- `gating.test.ts`: "checks access first, so a caller without it learns nothing about the plugin"
- `gating.test.ts`: "composes while the plugin is on"
- `lifecycle.test.ts`: "leaves nothing of a request on the root once its composition is disposed"

## What a bundled plugin adds

The example stops where the code-owned files begin. A plugin bundled into MGM also needs the steps below. None of them is tested by the example; each links to the bundled code that does it and to the rule.

One guard reaches the example all the same. [`service-role-session-check.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/__tests__/service-role-session-check.test.ts) follows every import in `src/` and tracks the provider registries by name, because a source built from one can read a stored credential. A file that names a registry fails that test until it is listed there with the reason it is safe, so the example's two plugin files are listed. A new plugin's files are listed the same way.

The first is the catalog entry. This is the one the example would have:

<!-- source: src/lib/examples/flat-rate/catalog-entry.ts -->
```ts
export const FLAT_RATE_PLUGIN: BundledPlugin = {
  name: FLAT_RATE_PLUGIN_NAME,
  alias: "example",
  version: "0.1.0",
  displayName: "Flat-rate example",
  description: "A metering source that gives every meter the same energy each day. The plugin tutorial's example.",
  dependencies: [METERING_PLUGIN_NAME],
  core: false,
  defaultEnabled: false,
  provides: ["flat-rate metering source"],
  routes: [],
  pages: [],
  tables: [],
};
```

Source: [`src/lib/examples/flat-rate/catalog-entry.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/catalog-entry.ts)

[Plugin reference](/build/reference#the-catalog-entry) explains each field.

| Step | Where | The bundled code to read |
|---|---|---|
| Add the plugin's name to `MgmPluginName` and its entry to `MGM_BUNDLED_PLUGINS` | [`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts) | `METERING_PLUGIN` |
| Name the plugin in the database's plugin-name checks, in a new migration. If it is off by default, add it to the database's default-off list in the same commit | [`supabase/migrations/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/supabase/migrations) | [The gate](/cordis-runtime#the-gate) |
| Create the plugin's tables, each with row-level security | A migration | [Entity model](/entity-model) |
| Add each service name the capability plugin provides to `REQUEST_SERVICES` | [`src/lib/runtime/scope.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/scope.ts) | `metering`, `meteringScope`, `meteringRegistry` |
| Add the platform plugins to `PLATFORM_PLUGINS` | [`src/lib/runtime/root.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/root.ts) | `OpenEmsMeteringPlugin`, `MeteringSurfacePlugin` |
| Put the composer in the plugin's `compose.ts` and list it in `COMPOSER_MODULES` | [`scope-dispose.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/scope-dispose.test.ts) | `composeMetering` |
| Write the API routes under the entry's `routes`, each write gated | [`src/app/api/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/app/api) | [Anatomy of a plugin](/build/anatomy#4-the-gate-on-write-routes) |
| Contribute views, actions and navigation to the GUI surface | The plugin's `surface.ts` and `surface-plugin.ts` | [Anatomy of a plugin](/build/anatomy#5-the-gui-contribution) |

Most of these files are code-owned, so the change needs a code owner's review ([Contribute](/community/contributing)). Nobody has yet added a bundled plugin by following this list.

## Where to go next

<CardGrid :columns="2">

<DocCard title="Plugin reference" href="/build/reference">The catalog entry's fields, the two lifetimes, the request services, the composers, the gate's answers, and the tests that hold a plugin to the rules.</DocCard>
<DocCard title="Cookbook" href="/build/cookbook">Two recipes from the bundled code: a metering source and a payment provider.</DocCard>
<DocCard title="Anatomy of a plugin" href="/build/anatomy">The bundled metering plugin, part by part.</DocCard>
<DocCard title="Shipping a plugin" href="/build/shipping">What it takes to run a plugin MGM does not bundle, and what is not documented yet.</DocCard>

</CardGrid>
