---
plugin: organization-directory
category: Core
summary: Organizations, the people who work in them, sign-in by email, and the settings every other plugin is switched from.
---

# Organization directory

<PluginFacts />

## What it does

The organization directory is MGM's core plugin. It holds the organizations of an installation and the staff who work in them, and it owns the pages every other plugin is managed from.

With it an operator can:

- Create, edit and delete organizations. All three are a super admin's only: the routes answer anyone else `403`. The one exception is the first organization of a new installation: while none exists, a signed-in person creates it on `/setup` with the installation's bootstrap token and becomes its organization manager, not a super admin ([First sign-in and first organization](/install/first-run)).
- Invite staff by email and resend an invitation, on Settings → Users. Changing a person's role and removing a person are there too, for super admins only. Two staff roles ship: `super_admin` (all organizations) and `org_manager` (one organization). See [Roles](/entity-model#roles).
- Sign in by a link sent to their email address. MGM has no passwords.
- Turn each of the organization's plugins on or off, on Settings → Plugins.
- Give an organization its own mail sender for the notices MGM sends on its behalf.
- Edit their own profile, and see and revoke the apps (such as the command line) connected to their account, on Settings → Connected apps.
- See the installation's workers, the jobs MGM runs on a schedule with no one signed in, on Workers (`/workers`), and pause a duty for 1 to 24 hours or resume it sooner. Both are a super admin's only. Each worker shows its pause, its last run and its flags: failed runs in a row at its job's limit, no recorded run within three times its schedule's interval, and, for a job that keeps a limit, its oldest waiting row more than a day old, counting the time since its last successful run reported it ([ADR-010](/adr/ADR-010-unattended-work-and-worker-identity)). No job ships yet, so the page is empty until a release adds one.

It also owns the home page (Today) and the GUI host's routes under `/api/gui`, which serve every plugin's views and actions to the signed-in person.

## Turning it on and off

It is always on and cannot be turned off: Settings → Plugins refuses with `plugin_core_locked`, because this plugin owns organizations, membership and the settings themselves. It needs no other plugin, and [Community management](/plugins/community-management) needs it. The plugin gate never applies to a core plugin, so its routes do not answer the "plugin disabled" refusals the others do. [Turn plugins on and off](/operate/plugins) covers the rest.

## What it keeps

It owns five tables: the organizations, the role rows that say who may do what (`user_roles`), people's profiles, each organization's plugin states (`mgm_plugins`) and each organization's mail sender. Since it cannot be turned off, the question of what happens to its data while off does not arise. A missing `mgm_plugins` row means the plugin's default, so an organization needs no rows to start with.

## Things to know

- **Sign-in needs a mail server.** Sign-in links are sent only through the deployment's own sender (`MGM_SMTP_URL` and `MGM_MAIL_FROM`), never an organization's. Without it the sign-in button sends nothing. If a super admin must get in while mail is broken, use the [emergency sign-in runbook](/runbooks/emergency-sign-in).
- **An organization's sender carries notices only.** Where an organization has no sender of its own, its notices fall back to the deployment's.
- **Invitations are limited.** One person can make at most 20 invitation attempts an hour, resends included; past that the route answers `429 rate_limited`. The count is kept in memory per server process, so it stops a runaway client and is not a quota.
- **A person can hold several role rows.** Tenant access is a role row too, granted from the tenant's record by [Community management](/plugins/community-management), not from Settings → Users. Removing someone on the Users page removes only their staff rows.
- **Anyone with access to an organization can change its plugins.** That is a super admin or that organization's manager. A tenant cannot.
- **A pause ends by itself.** A duty's pause lasts at most 24 hours and stops counting at its end, so a forgotten pause cannot switch a limit off. Pausing a duty that is already paused changes nothing: to change when a pause ends, resume it and pause it again. Every pause and resume is recorded with who made it.

## Learn more

- [Entity model](/entity-model): the hierarchy and the roles
- [The Cordis runtime](/cordis-runtime): who is calling, the GUI surface and [the gate](/cordis-runtime#the-gate)
- [Setup and configuration](/setup#runtime-configuration): the mail settings
- [First sign-in and first organization](/install/first-run)
- Source: [`src/lib/organization-directory`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/organization-directory) and the catalog entry in [`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts)
