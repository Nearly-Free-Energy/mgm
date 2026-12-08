---
layout: home

hero:
  name: MGM
  text: Microgrid Manager
  tagline: Free software for running community microgrids. Sites, tenants, meters, billing and payments, each as a plugin an organization turns on or off.
  actions:
    - theme: brand
      text: Get started
      link: /start/
    - theme: alt
      text: Install
      link: /install/
    - theme: alt
      text: Browse plugins
      link: /plugins/
    - theme: alt
      text: View on GitHub
      link: https://github.com/Nearly-Free-Energy/mgm

features:
  - title: Get started
    details: What MGM is, the words it uses, and what is supported today.
    link: /start/
    linkText: Read the introduction
  - title: Install MGM
    details: Choose an installation path, deploy a release and sign in for the first time.
    link: /install/
    linkText: Choose a path
  - title: Explore the plugins
    details: The nine plugins bundled with MGM, what each provides and what it depends on.
    link: /plugins/
    linkText: Open the catalogue
  - title: Build a plugin
    details: How a plugin is put together on the Cordis runtime and how it contributes to the interface.
    link: /build/
    linkText: Where to begin
---

## Browse the docs

<CardGrid :columns="4">
<DocCard title="Get started" href="/start/">What MGM is, a local quick start, the vocabulary and the current status.</DocCard>
<DocCard title="Install" href="/install/">Installation paths, first sign-in and upgrades.</DocCard>
<DocCard title="Operate" href="/operate/">Running an installation, plugin switches and the runbooks.</DocCard>
<DocCard title="Plugins" href="/plugins/">The catalogue of bundled plugins and how a plugin gets listed.</DocCard>
<DocCard title="Build a plugin" href="/build/">A tested tutorial, a reference, a cookbook, the Cordis runtime and the GUI contract.</DocCard>
<DocCard title="Reference" href="/reference/">The API, the command line, the entity model and the decision records.</DocCard>
<DocCard title="Community" href="/community/">Contributing, getting help, security reports and how the project is run.</DocCard>
<DocCard title="Releases" href="https://github.com/Nearly-Free-Energy/mgm/releases">Published versions and their assets on GitHub.</DocCard>
</CardGrid>

## What is MGM?

MGM (Microgrid Manager) is an operating system for microgrid operators. An organization manages its communities, microgrids, tenants and meters, reads consumption from OpenEMS, bills tenants against tariffs and collects payments.

Each of those capabilities is a plugin. An organization turns on the plugins it needs, and each plugin owns its routes, tables and capability. New capabilities and providers are added as plugins, not as edits to existing ones.

These docs are written for two groups of people: operators who run community microgrids and need to manage sites, meter their customers and bill them, and developers who want to extend MGM with a plugin of their own. [What is MGM?](/start/) says more, including what MGM is not.

MGM is free software under the [Eclipse Public License 2.0](https://github.com/Nearly-Free-Energy/mgm/blob/main/LICENSE) (EPL-2.0). It was started and is maintained by Nearly Free Energy.

::: info Status
MGM is pre-0.1. Releases are `v0.0.N` pre-releases. [What is supported](/start/status) says what you can rely on today.
:::

## How it works

| Layer | What is there |
|---|---|
| People and clients | A browser, the `mgm` command line, or a person's own assistant through the assistant bridge. Each acts as the signed-in person; an assistant reads only the views marked for one, in an organization that has the assistant plugin on. |
| The MGM app | A Next.js application. Every write enters the Cordis plugin runtime, which loads the plugins and asks, for each organization, whether a plugin is on. |
| The database | Supabase: Postgres, Auth and row level security. The database enforces the separation between organizations. |
| Outside systems | Plugins reach OpenEMS for meter data and Pesapal for payments. Their credentials are stored encrypted and stay on the server. Mail goes out through a mail server you configure. With the assistant plugin on and a model key set for the installation, a run a person confirms sends an investigation's data to Anthropic ([Assistant](/plugins/assistant)). |

[How MGM is organised](/start/concepts) explains the vocabulary, and [The Cordis runtime](/cordis-runtime) explains how a request reaches a plugin.

## What MGM does

<CardGrid :columns="3">
<DocCard title="Organizations and people" href="/plugins/organization-directory">Organizations, membership roles, user invitations and organization settings.</DocCard>
<DocCard title="Communities and sites" href="/plugins/community-management">Communities, microgrids and tenants for one organization.</DocCard>
<DocCard title="Metering" href="/plugins/metering">Connects each microgrid to its metering source (OpenEMS today): meter discovery and registration, meter assignments, consumption reads and the site's day.</DocCard>
<DocCard title="Billing" href="/plugins/billing">Tariffs, billing periods, tenant bills, invoices and manual payments.</DocCard>
<DocCard title="Payments" href="/plugins/payments">Online checkout attempts, verification, receipts and reconciliation.</DocCard>
<DocCard title="Pesapal" href="/plugins/pesapal">The Pesapal provider for the Payments capability.</DocCard>
<DocCard title="Tenant app" href="/plugins/tenant-app">A tenant's own view of their unit, its meters and their use by day and hour.</DocCard>
<DocCard title="Investigations" href="/plugins/operations">Read a finished day of a site from the metering source, keep what was read, and answer from it with citations.</DocCard>
<DocCard title="Assistant" href="/plugins/assistant">Lets a person's own assistant read the views marked for an assistant. The same switch is the organization's consent for MGM's own assistant to send an investigation's data to a model provider.</DocCard>
</CardGrid>

The tenant app, investigations and the assistant are off for an organization until someone turns them on.

## Quick start

The shortest way to a local MGM needs Git and Docker Desktop.

1. Clone the repository and start the stack:

   ```bash
   git clone https://github.com/Nearly-Free-Energy/mgm.git
   cd mgm
   ./setup.sh --docker
   ```

2. Open `http://localhost:3000`, enter `admin@example.org` and choose **Email me a sign-in link**. MGM has no passwords.
3. Open the local mail catcher at `http://localhost:8025` and follow the link in the email.

[Quick start](/start/quickstart) has the prerequisites, the developer path with hot reload, and what the Docker path leaves out.

## Where next

<CardGrid :columns="3">
<DocCard title="Quick start" href="/start/quickstart">Run MGM on your own machine.</DocCard>
<DocCard title="How MGM is organised" href="/start/concepts">Organizations, microgrids, tenants, roles and plugins.</DocCard>
<DocCard title="What is supported" href="/start/status">What is released, what is experimental and what is not there yet.</DocCard>
<DocCard title="Choose an installation path" href="/install/">Deploy a release for real use.</DocCard>
<DocCard title="Contribute" href="/community/contributing">Set up, sign off and open a pull request.</DocCard>
<DocCard title="Report a security problem" href="/community/security">Report a vulnerability privately.</DocCard>
</CardGrid>
