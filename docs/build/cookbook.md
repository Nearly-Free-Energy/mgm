# Cookbook: a metering source and a payment provider

This page has two recipes, each read from a provider MGM bundles: the OpenEMS metering source and the Pesapal payment provider. It is for a developer who has worked through [Write your first plugin](/build/tutorial) and wants to connect MGM to another meter backend or another payment service.

Every code block is copied from the file named under it, and a test fails if a block stops matching its file.

::: warning Read from two providers, not proven on a third
MGM bundles one metering source for real sites, a synthetic one for trying MGM without a site, and one payment provider. Each recipe says what the code does today. Nobody has yet added a third source or a second payment provider by following this page, and the payments recipe lists the places that name Pesapal today. Adding a provider to MGM itself also touches code-owned files; see [Shipping a plugin](/build/shipping).
:::

## Recipe 1: a metering source

### What it implements

A metering source implements `MeteringProvider` from [`src/lib/metering/types.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/types.ts).

| Member | Required | What it answers |
|---|---|---|
| `getReadings(request)` | Yes | One reading for each device over a billing period's dates, in the period's time zone |
| `getSiteSamples(request)` | No | Site power and battery samples for whole local days. Without it, the daily operations view says so instead of showing zeros |
| `getDeviceEnergySeries(request)` | No | Energy for each device by local day or local hour. Without it, a tenant's usage shows no figures |
| `synthetic` | No | Set to `true` by a source whose figures are generated, not measured, so a view can label them |

Rules the bundled sources keep, stated in that file and in [Two lifetimes](/cordis-runtime#two-lifetimes):

- **A missing value is `null`, never a substituted zero.** A reading the source cannot give must not become a bill for no use.
- **A device's reading comes from that device.** A source resolves the vendor's identifiers from the devices in the request and does not substitute a site total for a meter.
- **Failures are `MeteringError`s** from [`src/lib/metering/errors.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/errors.ts), with a code and a status. The OpenEMS source keeps the backend's own messages, which name its address, in the server log and gives the caller a plain sentence.

The sources to read are `OpenEmsMeteringProvider` in [`openems-provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/openems-provider.ts) and `FixtureMeteringProvider` in [`fixture-provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/fixture-provider.ts). The tutorial's [`FlatRateMeteringProvider`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/flat-rate/provider.ts) is the smallest one that works.

### How it registers

A platform plugin registers a factory under the source's name. This is the whole OpenEMS registration:

<!-- source: src/lib/metering/providers-plugin.ts -->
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

OpenEMS registers as the fallback: it serves every microgrid that no other source claims. A second source says which microgrids it serves with a `supports` selector instead. The synthetic source does, and registers only while the installation's setting for it is on:

<!-- source: src/lib/metering/fixture/plugin.ts -->
```ts
export const FixtureMeteringPlugin = {
  name: "fixture-metering",
  inject: ["meteringProviders"],
  apply(ctx: Context) {
    // Read once, when the root loads its platform plugins.
    if (!meteringFixturesEnabled()) return;
    // Registration is undone when this fiber unloads.
    ctx.effect(() =>
      ctx.meteringProviders.register(
        SYNTHETIC_PROVIDER_NAME,
        () =>
          new FixtureMeteringProvider([], {
            siteSamples: (request) => generateSiteSamples(request),
            // Today reads as far as the moment it is asked for, as a real
            // meter's: the caller's clock when the request carries one.
            energySeries: (request) => generateDeviceEnergySeries(request, { nowMs: request.nowMs ?? Date.now() }),
            // Billing readings exist only for the demonstration meters that
            // supabase/scripts/load-synthetic-demo.sql loads (ADR-005); any
            // other device is refused, never billed at zero. A period that
            // has not ended has no usage yet.
            readings: (request) => generateDemoReadings(request, { nowMs: Date.now() }),
          }),
        { supports: syntheticSupports }
      )
    );
  },
} satisfies Plugin.Object<void>;
```

Source: [`src/lib/metering/fixture/plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/fixture/plugin.ts)

How the registry chooses, from `select` in [`src/lib/runtime/services.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/services.ts):

- The registry asks each `supports` selector through the client of whoever asks, so the selector reads its own configuration under the caller's access.
- A source whose selector matches comes ahead of a fallback.
- Exactly one source must be left. None or several is a `503`, and an error a selector throws passes through. Selection never falls back silently.

The synthetic source's selector, `syntheticSupports` in [`src/lib/metering/fixture/plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/fixture/plugin.ts), reads the microgrid's edges and serves the microgrid only when every edge id carries the reserved prefix. It refuses a microgrid that mixes them with real edges. [Synthetic site data](/setup#synthetic-site-data) describes that source for an operator.

### What does not change

Billing does not name a source. Its capability plugin asks the registry for whichever source serves the microgrid:

<!-- source: src/lib/billing/compose.ts -->
```ts
          meteringProvider: meteringProviders.forRequest(request.supabase),
```

Source: [`src/lib/billing/compose.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/billing/compose.ts)

So with a new source registered:

- **Billing does not change.** It reads through `forRequest`.
- **The API routes do not change.** They call the composers, which do not choose a vendor.
- **The operations day and the tenant app do not change.** The operations day asks `select` for the source's name, the same choice `forRequest` makes, and the tenant app builds the unit's source from the same registry.

What does change in MGM itself: the new platform plugin is added to `PLATFORM_PLUGINS` in [`src/lib/runtime/root.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/root.ts), a code-owned file. A source that keeps configuration of its own also needs somewhere to keep it, which is a migration with row-level security.

### Credentials

What the documentation states about the OpenEMS source's credentials:

- **A platform plugin holds none.** The registry keeps factories only. A factory is handed the client of whoever asks, normally the request's own, and the source reads its configuration through it.
- **Stored secrets are encrypted in the database** with the installation's credential encryption key, and only the server decrypts them. [Credential encryption key](/runbooks/dek) lists the columns the key protects. A new encrypted column is added to that list and to the scripts the runbook names, in the same pull request.
- **Access is checked before a secret is read.** The OpenEMS configuration is read first as the caller, under row-level security, and a secret is decrypted on the server only after that read has found the row ([`src/lib/openems/config.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/openems/config.ts)).
- **A new path to a stored credential is listed.** [`service-role-session-check.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/__tests__/service-role-session-check.test.ts) fails for a path that reaches a stored credential until it is listed with the session check it passes.
- **Calling the vendor is gated like a write.** A request that calls OpenEMS with stored credentials asks the gate with `access: "write"` even when it is a `GET`, so it is refused while metering is off. See [Callers without a user session](/cordis-runtime#callers-without-a-user-session).
- **Credentials never reach the browser.** Every call to OpenEMS is made from MGM's server.

### Tests to copy

| Test | What to take from it |
|---|---|
| [`examples/__tests__/provider-registration.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/examples/__tests__/provider-registration.test.ts) | Registration and lookup by name, the duplicate name, selection ahead of the fallback, on a root with no database |
| [`metering/fixture/__tests__/plugin.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/fixture/__tests__/plugin.test.ts) | A source that registers only while a setting is on, and a `supports` selector tested through a stand-in client |
| [`runtime/__tests__/metering-selection.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/metering-selection.test.ts) | The selection rules: a configured source ahead of the fallback, and the refusals for none, several and a failed lookup |
| [`metering/__tests__/openems-provider.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/__tests__/openems-provider.test.ts) | A source tested against a stand-in for its vendor client: incomplete periods, missing meters, and limits checked before the vendor is called |
| [`metering/__tests__/fixture-provider.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/__tests__/fixture-provider.test.ts) | An omitted reading fails instead of becoming zero |
| [`metering/__tests__/import-boundary.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/metering/__tests__/import-boundary.test.ts) | Keeping the database client, vendor packages and the framework out of domain files |

## Recipe 2: a payment provider

### What it implements

Payments owns checkout attempts, verification, receipts and reconciliation. A provider supplies the calls to one payment service, behind `PaymentProviderClient`:

<!-- source: src/lib/payments/providers/types.ts -->
```ts
export interface PaymentProviderClient {
  readonly provider: PaymentProviderKind;
  testConnection(): Promise<ConnectionTestResult>;
  createCheckout(request: CheckoutRequest): Promise<CheckoutResult>;
  getTransaction(trackingId: string): Promise<TransactionSnapshot>;
  parseNotification(raw: unknown): NotificationEnvelope | null;
}
```

Source: [`src/lib/payments/providers/types.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/providers/types.ts)

What each method is for, from that file and from Pesapal's implementation in [`providers/pesapal/provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/providers/pesapal/provider.ts):

| Method | What it does |
|---|---|
| `testConnection` | Checks the account's credentials with the service. It creates no checkout |
| `createCheckout` | Submits one order and answers where to send the payer, with the service's tracking id |
| `getTransaction` | Looks an order up with the service. Its answer, never a claim in a redirect, is what Payments treats as verified |
| `parseNotification` | Reads the service's notification into a tracking id and MGM's reference, or `null` |

Two things a provider must get right:

- **Map the service's statuses to the neutral ones.** `getTransaction` answers `completed`, `failed`, `reversed`, `pending` or `unknown`, and Payments maps those to an attempt's outcome. The service's own status names stay inside the provider.
- **Say whether a failed checkout could have created an order.** An error from `createCheckout` carries `submission`: `not_submitted` when the order was never sent or the service answered without creating one, `unknown` when it may have arrived. An error without it reads as `unknown`, the cautious case.

### How it registers

What registers is a `ProviderFactory`: it builds a client for one merchant account, and tests candidate credentials before anything is saved.

<!-- source: src/lib/payments/repository.ts -->
```ts
export interface ProviderFactory {
  /**
   * Tests candidate credentials with the provider and registers MGM's
   * notification URL there, before anything is saved. Creates no checkout.
   */
  testConfiguration(input: {
    provider: MerchantAccountPublic["provider"];
    consumerKey: string;
    consumerSecret: string;
    sandbox: boolean;
  }): Promise<MerchantConfigurationTest>;
  forAccount(
    account: MerchantAccountSecret
  ): Promise<
    | { ok: true; provider: import("./providers/types").PaymentProviderClient }
    | { ok: false; code: string; message: string }
  >;
}
```

Source: [`src/lib/payments/repository.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/repository.ts)

A platform plugin registers the factory under the provider's name:

<!-- source: src/lib/payments/providers/pesapal/plugin.ts -->
```ts
export const PesapalProviderPlugin = {
  name: "pesapal",
  inject: ["paymentProviderRegistry"],
  apply(ctx: Context) {
    // Registration is undone when this fiber unloads.
    ctx.effect(() =>
      ctx.paymentProviderRegistry.register(PESAPAL_PROVIDER, pesapalProviderFactory)
    );
  },
} satisfies Plugin.Object<void>;
```

Source: [`src/lib/payments/providers/pesapal/plugin.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/providers/pesapal/plugin.ts)

The registry is keyed by the merchant account's `provider`. Asked for a provider nothing registered, it answers a refusal with the code `payments_unknown_provider`; it never throws and never picks another.

Pesapal is also a catalog entry of its own, which depends on Payments, so an organization can turn it off separately. Its entry owns one route, the notification address the service calls, and no tables: the accounts, attempts and receipts are in the tables Payments owns. [Pesapal](/plugins/pesapal) describes it for an operator.

### What does not change, and what names Pesapal today

- **Billing does not change.** Billing and the shared interface call the Payments capability and never import a provider. [`payments-import-boundary.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/__tests__/payments-import-boundary.test.ts) keeps Pesapal's imports inside the provider.
- **The routes that start a checkout or check a payment do not choose a provider.** They compose Payments, and the capability asks the registry for the provider of the account it resolved.

The registry takes any name, but several things beside it name only Pesapal today. A second provider would change them too:

- `PaymentProviderKind` in [`providers/types.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/providers/types.ts), and the `provider` field of the account and attempt types in [`repository.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/repository.ts).
- The database's check on a merchant account's provider, in the migration that created the payment tables.
- The Payments capability, which checks that the Pesapal plugin is on before a new checkout and tests an account's credentials as a Pesapal account.
- The shape of `testConfiguration`'s input, which is a consumer key, a consumer secret and a sandbox flag.
- The reconcile worker's route ([`src/app/api/payments/reconcile-worker/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/payments/reconcile-worker/route.ts)), which queues a notification for every pending attempt under the provider `pesapal`, with Pesapal's payload keys (`OrderTrackingId`, `OrderMerchantReference`).
- The payer's link route ([`src/app/api/billing-line-items/[lineItemId]/pay/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/billing-line-items/%5BlineItemId%5D/pay/route.ts)), which does not choose a provider but matches two of MGM's codes that are named after Pesapal: the refusal `pesapal_disabled` and the error `PESAPAL_LINE_ITEM_NOT_FOUND`.
- The bill's `pesapal_order_id` and `pesapal_redirect_url` columns, which the invoice PDF route ([`src/app/api/billing-line-items/[lineItemId]/pdf/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/billing-line-items/%5BlineItemId%5D/pdf/route.ts)) reads.

That work has not been done or designed. Treat the list as what the code shows, not as a plan.

### Credentials

- **The provider plugin and the registry hold none.** The factory is handed a merchant account, with its secret, for one call, and builds a client from it.
- **The secret is stored encrypted** in the tables Payments owns, under the installation's credential encryption key ([Credential encryption key](/runbooks/dek)).
- **Access is checked before the secret is read.** The Payments repository reads the account's row through the request's client first, and decrypts on the server only when that read found it ([`infrastructure/supabase-repository.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/infrastructure/supabase-repository.ts)).
- **Credentials, API types and status mappings stay inside the provider's directory.** The import-boundary test above enforces it.
- **Test in the service's sandbox first.** [Payments rollout](/payments-rollout) has the checklist an operator follows for Pesapal.

### Gating

Payments is gated differently from the other capabilities, because most of it must keep working while Payments is off: history, verification of attempts already submitted, and reconciliation. Only a new checkout reads plugin state to refuse. A new payments write route fails the build until it gates itself or carries a written exemption that names the one capability method it reaches. [Payments](/cordis-runtime#payments) states the rules; read it before adding a route.

### Tests to copy

| Test | What to take from it |
|---|---|
| [`runtime/__tests__/runtime.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/runtime/__tests__/runtime.test.ts), `PaymentProviderRegistry` | The registry's answers: an unknown provider, a configuration test handed to the factory, a duplicate registration |
| [`payments/__tests__/pesapal-provider-checkout.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/__tests__/pesapal-provider-checkout.test.ts) | Classifying each way a checkout can fail as `not_submitted` or `unknown`, against a stand-in for the service |
| [`payments/pesapal/__tests__/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/payments/pesapal/__tests__) | Testing the service's client on its own |
| [`payments/__tests__/payments-import-boundary.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/__tests__/payments-import-boundary.test.ts) | Keeping a provider's imports inside its own directory |
| [`payments/__tests__/capability-gating.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/__tests__/capability-gating.test.ts) | What each capability method may do while the plugins are off |

## Learn more

- [Write your first plugin](/build/tutorial): the worked example these recipes build on.
- [Plugin reference](/build/reference#provider-registries): the two registries side by side.
- [Metering](/plugins/metering), [Payments](/plugins/payments) and [Pesapal](/plugins/pesapal): the bundled plugins, as an operator sees them.
- [Shipping a plugin](/build/shipping): what it takes to run a provider MGM does not bundle.
