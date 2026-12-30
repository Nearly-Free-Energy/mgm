# ADR-005: Synthetic billing readings and the demonstration dataset

## Status: Accepted

## Context

Operators evaluating MGM need a meaningful sample bill without physical meters
or an OpenEMS account (OSS 14 in the M4 tracker #252, first filed as #44).
Demonstration data must be obviously fake, reproducible, selected explicitly,
and must not weaken organization isolation, the Cordis write gates,
provider-neutral billing or human-only period close.

The first draft of this record (PR #66, October 2026) proposed a
per-organization `synthetic-metering` plugin, off unless an organization
enabled it, with a migration that made a missing plugin row mean off. On #66
(6 and 9 November) that was replaced by a per-installation switch, and the
switch and provider have since merged (#146, #147): with
`MGM_METERING_FIXTURES` on, the `fixture-metering` platform plugin registers
the fixture provider as the `synthetic` metering provider, for microgrids
whose edges all carry the reserved `SYNTHETIC-EDGE-` ids
(`src/lib/metering/fixture/plugin.ts`, docs/cordis-runtime.md). That provider
generated site samples and per-meter energy series, but no billing readings,
so generating a bill for a synthetic microgrid failed. This record covers what
was left: billing readings and a dataset to bill.

## Decision

1. **One provider.** Billing readings come from the same fixture provider, not
   a second synthetic provider. `FixtureMeteringProvider` takes an optional
   `readings` generator; with it, `getReadings` first refuses any device whose
   edge id lacks the `SYNTHETIC-EDGE-` prefix (400), then answers from the
   generator. The fixture plugin passes `generateDemoReadings`
   (`src/lib/metering/fixture/demo-readings.ts`). Billing is unchanged and
   sees only `MeteringProvider`.
2. **Selection is the installation's, then the microgrid's.** Nothing new: the
   provider exists only while `MGM_METERING_FIXTURES` is on, serves only a
   microgrid whose edges are all synthetic, and refuses a microgrid that mixes
   synthetic and real edges (409). Production never sets the variable. There
   is no per-organization switch and no plugin row.
3. **Readings only for the demonstration meters.** The generator answers only
   for the eight `SYNTHETIC-METER-001..008` meters of the dataset
   (`src/lib/metering/fixture/demo-dataset.ts`). Any other device on a
   synthetic edge, such as the investigation cases' meters, is refused (400),
   so its bill fails rather than billing zero.
4. **Deterministic, never zero for missing data.** A reading is a pure function
   of (seed, meter, day), keyed on the meter's component id and not on a
   database UUID, so the setup guide can state each meter's expected usage.
   Missing data is `null`, never zero. Meters are cumulative registers, as in
   the OpenEMS provider's complete-period check: a missing opening or closing
   day gives `null`; interior gaps do not hide consumption. A period whose last
   day has not ended, in the period's timezone, gives `null` for every meter,
   so no bill covers a day that has not happened; the fixture plugin passes the
   clock in. The seed is fixed in code (`DEMO_READINGS_SEED`); there is no
   setting for it.
5. **The dataset is an operator script, not a migration.**
   `supabase/scripts/load-synthetic-demo.sql` creates one community, one
   microgrid, one `SYNTHETIC-EDGE-DEMO-001` edge, eight meters and eight
   tenants in an organization the operator names, only with an explicit
   confirmation value. It stores no readings, tariffs, periods or bills. It
   refuses an organization that already holds a `SYNTHETIC-EDGE-DEMO-` edge,
   one with a live (enabled, non-sandbox) merchant account, and one whose
   ERPNext connection has customers or invoices turned on, verified or not,
   because the synthetic tenants and their bills would be written to real
   books (ADR-012). It checks only when it runs: ERPNext turned on later is not
   stopped. It gives the demonstration community a payment override with no
   merchant account, so checkout for its bills is refused even if a merchant
   account is added to the organization later.
6. **Reserved ids are refused by the route, not the database.** As recorded in
   #147 and docs/setup.md § "Synthetic site data": while
   `MGM_METERING_FIXTURES` is off, only the edge registration route refuses
   `SYNTHETIC-EDGE-` ids. The setting is an environment variable the database
   never sees, so a direct insert or update under row-level security still
   accepts the prefix. That is limited to people who can already edit the
   microgrid, and it fails closed: such an edge does nothing while the setting
   is off, and if it is turned on later a microgrid that mixes it with real
   edges is refused (409). The loader runs as the database owner and is the
   intended way to create the demonstration edge.
7. **Bills from synthetic readings are marked, and only a synthetic payment
   provider may open a payment for them** (#506).
   `billing_line_items.synthetic` is true for a bill whose meter is on a
   `SYNTHETIC-EDGE-` edge. A trigger (`trg_billing_line_item_mark_synthetic`,
   migration `20261230120000`) sets it on every insert and update, whatever
   the writer sends, and once true it stays true, even when the device or edge
   is later deleted. The marker is by meter, not by reading source, so a bill
   typed in by hand for a demonstration meter is marked too. The marker
   follows the bill's `device_id`, which its writer chooses: the billing
   engine writes the meter it read, and a bill written directly with no meter
   is not marked. A second trigger (`trg_payment_attempt_synthetic_guard`)
   refuses a new payment attempt for a marked bill, or moving one to it,
   unless its merchant account's provider is `synthetic`. Every online payment
   starts with an attempt, so no new payment through a real provider can be
   opened for such a bill. The one exception is an attempt opened before the
   migration for a bill its backfill marked: it can still be verified and
   reconciled, because money taken through it must stay accounted for. The
   Payments capability refuses the same case first, before it reuses or
   reserves an attempt, with `payments_synthetic_bill` (409), which the pay
   page shows as "pay your operator the usual way" (`providerMayCollect`,
   `SYNTHETIC_PAYMENT_PROVIDER` in `src/lib/payments/providers/types.ts`). No
   synthetic payment provider exists yet, and `payment_merchant_accounts`
   admits `pesapal` only, so today a marked bill cannot be paid online at all;
   a synthetic payment provider adds its name to that constraint and to the
   registry, and the guard needs no change. Recording a payment by hand
   (`PATCH .../payment-status`) is a person recording money received, not a
   provider, and is not restricted. The marker stops payment providers, not
   ERPNext (ADR-012): `issued-invoice-reader.ts` reads an organization's
   closed periods and does not look at the marker, so marked bills are drafted
   in its books where invoices are turned on. The loader refuses such an
   organization (decision 5), but nothing stops ERPNext being turned on later.
   If decision 6's direct insert puts a `SYNTHETIC-EDGE-` edge on a real
   microgrid, its meters' bills are marked and cannot be paid online: it fails
   closed.

## Consequences

- Better: an evaluator can generate a reproducible sample bill, including
  missing-data cases, with no external credentials, and check it against the
  figures in docs/setup.md § "Synthetic billing demonstration".
- Better: no new provider, plugin, route or table; the per-organization
  plugin row and its "missing row means off" special case are gone. The one
  migration (`20261230120000`, decision 7) adds a column and two triggers.
- Worse: a demonstration tenant's usage views (`meter-energy.ts`, keyed on the
  microgrid's and device's UUIDs) and its bill (`demo-readings.ts`, keyed on
  the component id) show different generated figures. Both are marked or
  named synthetic; neither claims to be measured.
- Watch: changing `DEMO_READINGS_SEED` or the generator changes a draft
  period's demonstration bills when they are generated again, and the expected
  figures in docs/setup.md and the generator's test. A closed period refuses
  regeneration, and its bills keep the figures they were closed with.
- Scope: provider selection here covers billing (generation and line-item
  usage). `POST /api/metering/readings` still selects only OpenEMS, so it
  answers 503 for the demonstration microgrid; reading it through the
  registry's selection is a follow-up for the tutorial.
- Better: a bill from synthetic readings cannot reach a real checkout even if
  an operator changes the demonstration community's payment override, since
  the marker and the attempt guard are in the database (decision 7, #506).
- Watch: the edge prefix is written in the migration as well as in
  `SYNTHETIC_EDGE_ID_PREFIX`; if it ever changes, a new migration changes the
  triggers. A synthetic payment provider, when one is built, needs its
  merchant-account provider name to be exactly `synthetic`.
- No Structurizr DSL exists in this repository, so none was updated.
