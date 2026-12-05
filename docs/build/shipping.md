# Shipping a plugin

This page is for a developer or operator who wants a plugin to run in an MGM installation, and needs to know what that takes today. It covers how a plugin gets into a build, what it must stay compatible with, what happens to its data, and the licence position. Much of the answer is that a procedure does not exist yet, and the page says so where that is the case.

## How a plugin reaches an installation today

- **MGM loads only the plugins compiled into its build.** The plugins are source code, listed in one catalog file and loaded by the runtime when the server starts. MGM has no mechanism to install a plugin into a running installation.
- **An installation refuses a plugin its build does not bundle.** Settings shows only the bundled plugins, a request to change the state of any other name is answered `400` with the code `unknown_plugin`, and the database's own checks name the bundled plugins.
- **MGM's published releases carry the bundled plugins only.** A release's deployment asset is built from one commit of MGM's repository ([Releasing and deploying](/releasing)).

So there are two ways for a plugin to run:

1. **It is contributed to MGM** and becomes a bundled plugin. It goes through the project's ordinary review, and the catalog, the runtime, migrations and the GUI contract are code-owned, so a code owner reviews it. Start with [Contribute](/community/contributing).
2. **An operator adds it to their own build.** The operator adds the plugin to the source, builds MGM themselves, and reviews the plugin's code as they would any code that runs with their installation's data and credentials.

::: warning No procedure for an operator's own build is documented or tested
The repository has no written or tested procedure for building MGM with a plugin it does not bundle, and nobody has done it by following these pages. [What a bundled plugin adds](/build/tutorial#what-a-bundled-plugin-adds) lists the files a bundled plugin touches today, which is the nearest thing to one. A build made this way is not one of MGM's published release assets, and how it follows later MGM releases is not described anywhere.
:::

## Compatibility

A plugin is written against two things that are both still moving.

- **The pinned Cordis version.** `package.json` pins Cordis `4.0.0-rc.12` exactly. It is a release candidate. [Why Cordis (ADR-001)](/adr/ADR-001-cordis-runtime-position) keeps the pin exact, re-runs the whole test suite on every change of version, and names what would make the project revisit the choice. A plugin's wiring, the files that import Cordis, is written for the version MGM pins.
- **The GUI contract version.** A plugin's place in the interface is a contribution to the GUI contract, whose version is `GUI_CONTRACT` in [`src/lib/gui/contract.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/contract.ts). It is experimental while it is 0.x: through 0.x a minor version may change shapes, and a patch only adds optional fields, kinds or values ([The GUI contract (ADR-006)](/adr/ADR-006-gui-contract-v0)).

MGM itself is before 0.1, and its releases are pre-releases. No interface a plugin uses is promised to stay as it is between releases. The tests are the practical check: the [worked example](/build/tutorial) runs on MGM's real runtime in the `Test` job, so a change to the runtime that breaks the pattern it shows fails there.

## Dependencies

**On other plugins.** A catalog entry lists the plugins it depends on in `dependencies`. A plugin can be turned on only while every plugin it depends on is on, and cannot be turned off while a plugin that depends on it is on. [Turn plugins on and off](/operate/plugins#order-of-changes) gives the refusals. Pesapal, for example, depends on Payments, which depends on Billing.

**On packages.** A package a plugin adds becomes part of the build. Two things in the repository bear on that choice:

- The licence position below: no Secondary Licence is designated, so GPL code cannot be combined with MGM.
- MGM's releases publish the notices of the third-party packages they bundle beside each release asset ([Releasing and deploying](/releasing)). That list covers MGM's own release, not a build an operator makes.

## A plugin's data

A plugin's data is its tables. The catalog entry names them in `tables`, migrations create them, and every table has row-level security, which is what keeps one organization's records from another. Metering, for example, owns `edges`, `devices`, `tenant_devices` and `meter_readings`. A plugin may own none: Pesapal's accounts, attempts and receipts are in the tables Payments owns.

### What backup covers

[Backup and restore](/runbooks/backup-and-restore) is the runbook. Its database export holds the installation's schema and data, so a plugin's tables are part of it like any other table. The same runbook lists what an export does not hold, and a plugin that adds to that list adds to what a restore needs:

- **Stored secrets.** An encrypted column needs the credential encryption key, which is kept apart from the export. A new encrypted column is added to the key's runbook in the same pull request ([Credential encryption key](/runbooks/dek)).
- **Vault secrets, scheduled jobs and uploaded files.** The runbook asks for a Vault secret a migration adds to be added to it and to its restore steps. A job a migration schedules is left out of the export and must be re-created at the cutover, and a test fails until the runbook schedules it. Uploaded files are copied separately from the export, and the runbook covers only the bucket MGM has today (invoice logos); it states no rule for a new one, so a plugin that stores files in another bucket adds that bucket to the runbook's copy and restore steps itself.
- **Settings outside the database**, such as the application's environment.

The runbook is written for the plugins MGM bundles. Nothing in it has been tried with a plugin MGM does not bundle.

### Turning a plugin off preserves its data

Turning a plugin off for an organization deletes nothing. The gate refuses writes on the plugin's routes while it is off, and reads of stored records stay available, which matches what Settings → Plugins promises. The tenant app refuses reads too while it is off, and the access its tenants were given is kept all the same. [The gate](/cordis-runtime#the-gate) states the policy, and [Turn plugins on and off](/operate/plugins#what-happens-while-a-plugin-is-off) says what each bundled plugin does while it is off.

A plugin's state belongs to one organization, so turning it off for one changes nothing for another.

### Deleting a plugin's data is not automated

MGM has no switch or command that removes a plugin's data as a whole. Records go only through a plugin's own features, such as deleting a tenant, or through a rule a plugin documents, such as the retention of old investigations.

Removing a plugin's tables or rows is therefore a change to the database that an operator makes deliberately, and MGM documents no procedure for it. Neither does it document what becomes of a plugin's stored state and tables when a later build no longer includes the plugin.

## Licence

MGM is under the Eclipse Public License 2.0. The README's [Licence section](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence) states the position for plugins, and is the authoritative text:

- A plugin kept in MGM's repository is a contribution to MGM and is under EPL-2.0.
- A plugin distributed separately, in files of its own, carries the licence its author chooses.
- A plugin that alters MGM's files, or copies MGM code into its own files, is a change to MGM.
- Distributing a plugin together with MGM, including in the same bundle, requires that the terms of both licences can be met at once.
- No Secondary Licence is designated, so GPL code cannot be combined with MGM, whether in the repository or in a bundle distributed with it.

Two consequences for today's code. Every plugin is compiled into the build, so the last two points apply to any build you distribute. And adding a plugin to a build means editing MGM's own files, such as the catalog; the README says that the source code of changes to MGM's own files that you distribute must be made available under EPL-2.0.

The example and these pages are original to MGM. [`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE) carries MGM's attribution.

## Today's boundaries may change

The interfaces these pages describe are the ones in today's code: the catalog entry, the provider registries, `MeteringProvider`, `PaymentProviderClient`, the composers, the gate and the GUI contract. They are described so a developer can read and extend MGM now. They are not a frozen plugin interface, and the project's plan keeps plugin and provider boundaries open to change ([issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)). Where a boundary names one vendor today, as the payments types name Pesapal, read that as the present state, not as a decision.

## Learn more

- [Get a plugin listed](/plugins/listing): proposing a plugin for the catalogue, and what a listing is not.
- [Where to begin](/build/): what exists today for plugin authors.
- [Operating model](/operating-model): the invariants every change keeps.
- [Report a security problem](/community/security): where a weakness goes, instead of a public issue.
