# Report a security problem

This page is for anyone who has found a vulnerability in MGM. It is a short version of the project's security policy. The full policy is [`SECURITY.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md), and where this page and that file differ, the file is right.

::: warning Report privately
Do not open a public issue, pull request or discussion about a vulnerability.
:::

## How to report

Report vulnerabilities through GitHub's private vulnerability reporting:

1. On the [repository's main page](https://github.com/Nearly-Free-Energy/mgm), open the security tab (**Security and quality**). If it is not shown, it is in the overflow menu next to the other tabs.
2. Click **Report a vulnerability**, fill in the form, and submit it.

GitHub's guide to the form is [Privately reporting a security vulnerability](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).

Your report creates a private security advisory. It is visible only to you, to the people who manage the repository's security advisories, and to anyone they invite to help with it. Further discussion happens there.

## What to include

- The MGM release tag you run, or the commit SHA if you run from a branch. The version in `package.json` is not enough.
- How MGM was installed (on Vercel from a release's deployment asset, from an image you built from the `Dockerfile`, or from source) and which Supabase setup it runs on (Supabase Cloud, the Supabase CLI local stack, or self-hosted).
- The affected part: a route, a plugin, a database migration or policy, a release artifact, the `Dockerfile`, or a documentation page.
- What an attacker can do, and what access they need first (none, any signed-in user, an organization manager, and so on).
- Steps to reproduce using synthetic data, and any proof-of-concept code.
- Any fix or mitigation you suggest.
- Whether anyone else knows about the problem, and any disclosure date you have in mind.

Leave out real personal data, customer data and working credentials. If you found an exposed credential, say where you found it, not what it is.

Test only against an installation you run yourself, with synthetic data. Do not access, change or delete data that is not yours.

## What is in scope

In scope:

- The code in the repository: the application, bundled plugins, database migrations and Row Level Security policies, and scripts.
- Release artifacts built from it.
- Installation, upgrade and recovery documentation that would leave an installation insecure if followed.

Out of scope:

- Vulnerabilities in the services and software MGM builds on, unless MGM's use of them makes an installation exploitable. Report those to their maintainers.
- Plugins distributed outside the repository.
- What trusted parties can do by design, such as super administrators and anyone holding an installation's service-role key or database credentials.
- The configuration of a particular installation. Contact that installation's operator.

`SECURITY.md` has the complete scope, including the guarantees the project most wants to hear about if they break.

## Supported versions

| Version | Receives security fixes |
|---|---|
| `main`, until 0.1.0 is published | Yes, as commits on `main`, released in the next `v0.0.N` pre-release |
| Latest minor release, from 0.1.0 | Yes, as patch releases |
| Earlier minor releases | No routine fixes; upgrade to the latest minor release |

Before 0.1.0, only the `main` branch is supported, and each fix ships in the next `v0.0.N` pre-release. Earlier `v0.0.N` releases receive no fixes. Other prerelease tags, such as release candidates, are not supported.

## What happens after you report

1. **Acknowledgement within 7 days.** The maintainers acknowledge every report within 7 days of receiving it.
2. **Assessment.** They may ask questions in the advisory. Once they confirm the vulnerability, they give you a timeline for the fix and tell you in the advisory if it changes. If they decide the report is not a vulnerability or is out of scope, they tell you in the advisory and close it.
3. **Private fix.** The fix is developed and reviewed in the advisory's temporary private fork, where you may be invited to collaborate.
4. **Preparation.** Before the fix merges, the patch release notes and the advisory are drafted privately. Nothing public is created before the merge.
5. **Release.** The fix is merged and, because merging makes it public, the patch release is published promptly and checked to be usable.
6. **Advisory.** Only after the release passes those checks is the advisory published, naming the fixed version. If publishing or checking the release fails, the advisory stays in draft while the release is repaired; the merged fix is public in the meantime. You are credited in the advisory if you accept the credit; say so if you would rather not be credited.

During the 0.x series there is no advance notice: no installation is upgraded ahead of the release, and no operator is notified before it.

Please keep the vulnerability confidential until the advisory is published. If you plan to publish your own write-up, say so in the advisory so the timing can be agreed.

## For operators

The policy is that an advisory is published only after the release carrying the fix, so it names a release you can install. To act on one, follow [Upgrade](/install/upgrade). How maintainers handle a fix before it is public is in the [operating model](/operating-model#security-fixes).
