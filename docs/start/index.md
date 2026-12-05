# What is MGM?

This page says what MGM is, what problem it addresses and who it is for. Read it first if you have never seen MGM.

## In one paragraph

MGM (Microgrid Manager) is an operating system for microgrid operators. An organization manages its communities, microgrids, tenants and meters, reads consumption from [OpenEMS](https://github.com/Nearly-Free-Energy/openems), bills tenants against tariffs and collects payments. Each of those is a plugin the organization can turn on or off.

## The problem it addresses

A microgrid operator bills the tenants connected to each microgrid: families, shops and institutions. To do that, MGM keeps four things in step:

- **The places and the people.** Which sites exist, which customers are connected to each, and which meter belongs to which customer, including when a meter is swapped.
- **The readings.** What each meter recorded, read from OpenEMS.
- **The bills.** A tariff applied to a period of readings, in a way that can be reproduced later.
- **The money.** Payments recorded by hand or collected online, matched to the bills they pay.

MGM holds these in one system, with one model of who may see what.

## Who it is for

| You are | MGM gives you | Start at |
|---|---|---|
| An operator of community microgrids | A web application for your staff, and optionally a page for each tenant to see their own use | [Quick start](/start/quickstart), then [Install](/install/) |
| A developer extending MGM | A plugin runtime with stated rules, a contract for contributing pages and actions, and an API described from it | [Build a plugin](/build/) |

## How it is built

MGM is organised as plugins on the [Cordis](https://github.com/cordiverse/cordis) plugin runtime. Each plugin owns its routes, its tables and its capability. A new capability, a new metering source or a new payment provider is added as a plugin, not as an edit to an existing one. The [plugin catalogue](/plugins/) lists the nine plugins bundled today.

| Part | What MGM uses |
|---|---|
| Application | Next.js (App Router) |
| Plugin runtime | Cordis |
| Database and sign-in | Supabase: Postgres, Auth and row level security |
| Meter data | OpenEMS, through its B2B API |
| Online payments | Pesapal, as a provider plugin of the Payments capability |

## What MGM holds to

The [operating model](/operating-model#invariants) lists the rules every change keeps. These are the ones an operator will notice, and the last comes from the [setup guide](/setup):

- **Organizations are kept apart by the database.** Every table has row level security. Checks in the application are a second line, not the first.
- **Turning a plugin off really stops it.** Every write enters the runtime, where a write route of a disabled plugin refuses; the few exceptions each have a written reason in the repository. Stored data is kept, and reads stay available by design.
- **Credentials stay on the server, encrypted.** OpenEMS and payment secrets are encrypted at rest and never reach the browser.
- **Money is reproducible.** A tariff is pinned to a period before its first bill, a closed period does not change, and a person closes a period, never a schedule.
- **Sign-in is by email link.** MGM has no passwords.

## What MGM is not

- **Not an energy management system.** MGM does not control inverters, batteries or meters. It only reads from OpenEMS: the list of edges and components, and meter data.
- **Not a hosted service.** You install and run MGM yourself. Publishing a release deploys nothing; each operator deploys a release they have verified, with their own credentials.
- **Not a plugin marketplace.** The catalogue on this site is a read-only list of the bundled plugins. There is no install button and no registry.
- **Not a stable 1.0.** MGM is pre-0.1, and the API described from its plugins is experimental. [What is supported](/start/status) has the detail.

## Licence

MGM is free software under the [Eclipse Public License 2.0](https://github.com/Nearly-Free-Energy/mgm/blob/main/LICENSE) (EPL-2.0). It began as a fork of an earlier project, which is also EPL-2.0 and which [`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE) names, and keeps that licence. The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence) explains what the licence means for changes, hosted use and plugins.

## Where next

<CardGrid :columns="3">
<DocCard title="Quick start" href="/start/quickstart">Run MGM on your own machine and sign in.</DocCard>
<DocCard title="How MGM is organised" href="/start/concepts">The vocabulary: organizations, microgrids, tenants, roles, plugins.</DocCard>
<DocCard title="What is supported" href="/start/status">What you can rely on today.</DocCard>
</CardGrid>
