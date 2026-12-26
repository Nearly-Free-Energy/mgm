# Security policy

MGM holds billing records, payments, and the credentials operators use to reach their metering systems and payment providers. This page explains how to report a vulnerability in MGM and what happens after you do.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's private vulnerability reporting. **Do not open a public issue, pull request, or discussion about a vulnerability.**

1. On this repository's main page, open the security tab (**Security and quality**; if it is not shown, it is in the overflow menu next to the other tabs).
2. Click **Report a vulnerability**, fill in the form, and submit it.

GitHub's guide to the form: [Privately reporting a security vulnerability](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).

Your report creates a private security advisory. It is visible only to you, to the people who manage this repository's security advisories (repository administrators, the organization's owners, and, if the organization has assigned the security manager role, its security managers), and to anyone they invite to help with it. Further discussion happens there.

## What to include

- The MGM release tag you run, or, if you run from a branch, the commit SHA (the version in `package.json` is not enough).
- How MGM was installed (on Vercel from a release's deployment asset, from an image you built from the `Dockerfile`, or from source) and which Supabase setup it runs on (Supabase Cloud, the Supabase CLI local stack, or self-hosted).
- The affected part: a route, a plugin, a database migration or policy, a release artifact, the `Dockerfile`, or a documentation page.
- What an attacker can do, and what access they need first (none, any signed-in user, an organization manager, and so on).
- Steps to reproduce using synthetic data, and any proof-of-concept code.
- Any fix or mitigation you suggest.
- Whether anyone else knows about the problem, and any disclosure date you have in mind.

Leave out real personal data, customer data, and working credentials. If you found an exposed credential, say where you found it, not what it is.

## Scope

In scope:

- The code in this repository: the application, bundled plugins, database migrations and Row Level Security policies, and scripts.
- Release artifacts built from it. A release carries the Vercel deployment asset, the `mgm` command line's archive and the third-party notices file (`docs/releasing.md`), beside the source archives GitHub adds to every release. No container image is published yet: one is planned (#252), and will be in scope once releases carry it. Until then an image is one you build yourself from the `Dockerfile`, which is in scope as code in this repository.
- Installation, upgrade, and recovery documentation that would leave an installation insecure if followed.

We especially want to hear about anything that breaks one of MGM's guarantees:

- One organization can read or change another organization's data.
- OpenEMS or payment credentials reach the browser or logs, or are stored unencrypted.
- A plugin that is disabled for an organization can still change that organization's data or call an external system on its behalf (reads stay available by design).
- A closed billing period changes, or a period closes without a person closing it.

Out of scope:

- Vulnerabilities in the services and software MGM builds on, such as Supabase, Vercel, OpenEMS, payment providers, and npm packages, unless MGM's use of them makes an installation exploitable. Report those to their maintainers.
- Plugins distributed outside this repository.
- What trusted parties can do by design. Server plugins are trusted application code: the plugin gate controls which plugins can change an organization's data or call external systems for it, not what a plugin's code can do. Super administrators, and anyone holding an installation's Supabase service-role key or database credentials, have full access.
- The configuration of a particular installation. Contact that installation's operator.

Test only against an installation you run yourself, with synthetic data. Do not access, change, or delete data that is not yours.

## Supported versions

| Version | Receives security fixes |
|---|---|
| `main`, until 0.1.0 is published | Yes, as commits on `main`, released in the next `v0.0.N` pre-release |
| Latest minor release, from 0.1.0 | Yes, as patch releases |
| Earlier minor releases | No routine fixes; upgrade to the latest minor release |

Before 0.1.0, only the `main` branch is supported, and each fix ships in the next `v0.0.N` pre-release (`docs/releasing.md`); earlier `v0.0.N` releases receive no fixes. From 0.1.0 onward, fixes ship as patch releases of the latest minor release. Earlier releases receive no routine backports; their documentation and upgrade instructions remain available. Other prerelease tags, such as release candidates, are not supported.

## What happens after you report

1. **Acknowledgement within 7 days.** We acknowledge every report within 7 days of receiving it.
2. **Assessment.** We may ask questions in the advisory. Once we confirm the vulnerability, we give you a timeline for the fix and tell you in the advisory if it changes. If we decide the report is not a vulnerability or is out of scope, we tell you in the advisory and close it.
3. **Private fix.** We develop and review the fix in the advisory's temporary private fork, where we may invite you to collaborate. GitHub runs no CI there, and merging from the advisory merges all of the fork's open pull requests at once. So immediately before merging, a maintainer runs the full test suite and the release build checks on the combined result of those pull requests and the current `main`, on a machine they control, in a disposable environment (a local Supabase stack with synthetic data) that is discarded afterwards, and records privately which commits were tested and the results. If `main` or any of the pull requests changes before the merge, they test the new combination. Until it merges, the fix is not pushed to any other repository, or built or tested in GitHub Actions or in any other hosted or shared environment.
4. **Preparation.** Before the fix merges, we draft the patch release notes and the advisory, both privately. Nothing public is created before the merge: no version-bump or changelog pull request, tag, built image, or other release artifact.
5. **Release.** We merge the fix and, because merging makes it public, promptly publish the patch release with its artifacts. We then check that the release is usable: its artifacts can be downloaded without signing in, their checksums and build provenance verify, and the release installs. Before 0.1.0, the release is the next `v0.0.N` pre-release, and its artifacts are the ones described in `docs/releasing.md`: the deployment asset, the `mgm` command line's archive and the third-party notices file, each with a SHA-256 file, under one build-provenance attestation. A container image is planned (#252); once releases carry one, it is checked in the same way before the advisory is published.
6. **Advisory.** Only after the release passes those checks do we publish the advisory, naming the fixed version, so it always points to a fix operators can install. Before 0.1.0, the fixed version is the `v0.0.N` pre-release carrying the fix, and the advisory's description also names the fixing commit on `main`. If publishing or checking the release fails, the advisory stays in draft while we repair the release and check it again. The merged fix remains public in the meantime, because a merged commit cannot be made private again. We credit you in the advisory; GitHub asks you to accept the credit and shows your username only if you do. Tell us if you would rather not be credited. From 0.1.0 we may also request a CVE identifier for the advisory; an advisory published before then may have none.

During the 0.x series there is no advance notice. No installation is upgraded ahead of the release, including those run by MGM's maintainers, and no other operator is notified before it; every operator upgrades from the published release by following its upgrade instructions.

Please keep the vulnerability confidential until the advisory is published. If you plan to publish your own write-up, tell us in the advisory so we can agree on timing.
