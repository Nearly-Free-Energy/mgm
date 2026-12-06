# Where to begin

This page is for a developer who wants to add a capability to MGM as a plugin, or to understand how the bundled plugins are put together. It says what exists today, what does not, and what to read first.

## What exists today, and what does not

::: warning A tested example, and no runtime plugin install
The [tutorial](/build/tutorial) walks through a worked example whose tests run on MGM's real runtime in the `Test` job. It stops where MGM's code-owned files begin: nobody has yet added a new plugin to MGM, or to a build of their own, by following these pages. The work is tracked in issue [#253](https://github.com/Nearly-Free-Energy/mgm/issues/253).
:::

Be clear about two limits before you plan work:

- **Every plugin is bundled.** MGM's plugins are source code in the repository, listed in one catalog file and loaded by the runtime once for each server process. MGM has no mechanism to install a plugin into a running installation, and Settings refuses any plugin name the build does not bundle.
- **Another plugin means another build.** A plugin that MGM does not bundle can only be added to the source and compiled into a build the operator makes and reviews themselves. The repository has no documented or tested procedure for that yet; [Shipping a plugin](/build/shipping) says what is known. A plugin kept in the MGM repository goes through the project's ordinary review ([Contribute](/community/contributing)).

MGM is before 0.1. The GUI contract a plugin contributes to is marked experimental while its version is 0.x, and the pinned Cordis version is a release candidate. Expect the shapes described here to change between releases.

## What a plugin is in MGM

MGM is built on [Cordis](https://github.com/cordiverse/cordis), a plugin framework with dependency injection, scoped services and lifecycle cleanup. `package.json` pins `cordis` at exactly `4.0.0-rc.12`.

One feature area, such as metering or billing, has several parts:

| Part | What it is | Where |
|---|---|---|
| Catalog entry | The plugin's name, alias, dependencies, default state, and the routes, pages and tables it owns | `src/lib/plugins/bundled.ts` |
| Capability plugin | A Cordis plugin loaded into one request's scope, which provides the capability as a service for that request only | `src/lib/NAME/compose.ts` |
| Platform plugins | Cordis plugins loaded once for each server process: provider registrations and the GUI contribution | `src/lib/NAME/providers-plugin.ts`, `src/lib/NAME/surface-plugin.ts` |
| Routes | The API routes under the catalog entry's prefixes. A write refuses while the plugin is off, unless the route has a written exemption | `src/app/api/` |
| GUI contribution | The views, actions, navigation, signals and searches the plugin offers to MGM's interfaces | `src/lib/NAME/surface.ts` |
| Tables | The plugin's tables, each with row-level security, added by migrations | `supabase/migrations/` |

[Write your first plugin](/build/tutorial) builds a small example of the platform and capability parts, with tests. [Anatomy of a plugin](/build/anatomy) walks through each part of the bundled metering plugin with the real code.

## Start here

These pages were written for plugin authors, from MGM's own code. They are original to MGM: nothing in them is adapted from another project's documentation.

<CardGrid :columns="2">

<DocCard title="Write your first plugin" href="/build/tutorial">A worked example, step by step: a metering source registered by a platform plugin and a capability that lives for one request, each step with the test that proves it.</DocCard>
<DocCard title="Plugin reference" href="/build/reference">The catalog entry's fields, the two lifetimes, the request services, the composers, the gate's answers, and the tests that hold a plugin to the rules.</DocCard>
<DocCard title="Cookbook" href="/build/cookbook">Two recipes read from the bundled code: a metering source and a payment provider.</DocCard>
<DocCard title="Shipping a plugin" href="/build/shipping">How a plugin reaches an installation today, compatibility, a plugin's data and backup, and the licence position.</DocCard>

</CardGrid>

## Read these

<CardGrid :columns="2">
<DocCard title="Anatomy of a plugin" href="/build/anatomy">A guided reading of the bundled metering plugin: catalog entry, capability, provider registry, gate, GUI contribution and tests.</DocCard>
<DocCard title="The Cordis runtime" href="/cordis-runtime">How plugins are loaded, how a request reaches them, and the rules for the plugin gate and the GUI surface.</DocCard>
<DocCard title="Why Cordis (ADR-001)" href="/adr/ADR-001-cordis-runtime-position">The decision to use Cordis as MGM's in-process runtime, and the conditions it was adopted under.</DocCard>
<DocCard title="The GUI contract (ADR-006)" href="/adr/ADR-006-gui-contract-v0">What capabilities contribute, what interfaces render, and the import boundaries between them. Experimental while 0.x.</DocCard>
<DocCard title="Entity model" href="/entity-model">How MGM's data is shaped and why: organization, community, microgrid, edge, device and tenant.</DocCard>
<DocCard title="The plugin catalog" href="https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts">The source file that lists every bundled plugin with its dependencies, routes, pages and tables.</DocCard>
<DocCard title="Operating model" href="/operating-model">The invariants every change must keep, and how a change moves from issue to release.</DocCard>
<DocCard title="Bundled plugins" href="/plugins/">What each bundled plugin does, as an operator sees it.</DocCard>
</CardGrid>

## Rules that shape every plugin

These are stated in [The Cordis runtime](/cordis-runtime) and [Operating model](/operating-model), and tests in the repository enforce most of them.

- **Organization isolation is enforced by the database.** Every table has row-level security. Checks in application code are a second line.
- **Writes fail closed.** A write route of a plugin that is not core refuses while the plugin is off for the organization, and also when the plugin's state cannot be read. The exceptions are listed with a written reason, most of them payments routes that must keep working while Payments is off. See [The gate](/cordis-runtime#the-gate).
- **Request scopes are isolated and disposed.** A capability lives for one request. The route disposes its scope in a `finally` block. See [Two lifetimes](/cordis-runtime#two-lifetimes).
- **Platform plugins hold no request data.** They hold no organization credentials and no database clients.
- **A new provider is a new plugin.** A second metering source or payment provider registers into the existing registry. Billing and the routes do not change.
- **The GUI contribution is deterministic.** It reads no environment, network or database when it registers, so the test gate refuses exactly what production would. See [GUI surface](/cordis-runtime#gui-surface).
- **Only the wiring imports Cordis.** ADR-001 keeps Cordis out of route handlers, database code and each capability's domain files, so the runtime could be replaced behind the `compose*` functions and the gate. Tests enforce this for the capabilities' domain files; ADR-001 records the matching test for route handlers as still open.

## Licence for plugins

MGM is under the Eclipse Public License 2.0. The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence) states the position for plugins:

- A plugin kept in the MGM repository is a contribution to MGM and is under EPL-2.0.
- A plugin distributed separately, in files of its own, carries the licence its author chooses.
- A plugin that alters MGM's files, or copies MGM code into its own files, is a change to MGM.
- Distributing a plugin together with MGM, including in the same bundle, requires that the terms of both licences can be met at once.
- No Secondary Licence is designated, so GPL code cannot be combined with MGM, whether in the repository or in a bundle distributed with it.

Since every plugin today is compiled into the build, the last two points apply to any build you distribute. The README is the authoritative text; this list is a summary. [Shipping a plugin](/build/shipping#licence) says more.

## Contributing a plugin

Contributions are accepted under EPL-2.0 with a Developer Certificate of Origin sign-off. The plugin catalog, the runtime gate, database migrations and the GUI contract are code-owned areas, so a new plugin needs a code owner's review. Start with [Contribute](/community/contributing) and [Get a plugin listed](/plugins/listing).
