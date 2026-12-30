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
   is no per-organization switch, no plugin row and no migration.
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

## Consequences

- Better: an evaluator can generate a reproducible sample bill, including
  missing-data cases, with no external credentials, and check it against the
  figures in docs/setup.md § "Synthetic billing demonstration".
- Better: no new provider, plugin, route, table or migration; the per-
  organization plugin row and its "missing row means off" special case are
  gone.
- Worse: a demonstration tenant's usage views (`meter-energy.ts`, keyed on the
  microgrid's and device's UUIDs) and its bill (`demo-readings.ts`, keyed on
  the component id) show different generated figures. Both are marked or
  named synthetic; neither claims to be measured.
- Watch: changing `DEMO_READINGS_SEED` or the generator changes a draft
  period's demonstration bills when they are generated again, and the expected
  figures in docs/setup.md and the generator's test. A closed period refuses
  regeneration, and its bills keep the figures they were closed with.
- Scope: provider selection covers billing (generation and line-item usage) and
  `POST /api/metering/readings` (#507). That route names no provider, so the
  metering capability reads the microgrid's own through the same selection: the
  eight demonstration meters come from the `synthetic` provider, each row
  marked `synthetic: true`, and any other meter on the demonstration microgrid
  has the whole request refused (400). A mixed microgrid gets 409; every other
  microgrid keeps OpenEMS. A caller still cannot choose a provider.
- Follow-up, not done here because it touches billing and payments: bills
  computed from synthetic readings are not marked synthetic. The rule to add
  is that they can only be settled by the synthetic payment provider (OSS 15,
  #252). Until then the loader's refusals and the community's empty payment
  override keep them away from a real checkout.
- No Structurizr DSL exists in this repository, so none was updated.
