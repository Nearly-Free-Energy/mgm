# Get help

This page says where to ask for help with MGM and what kind of help to expect. It is for operators running an installation and for developers working on the code.

## Where to ask

| What you have | Where it goes |
|---|---|
| A question, an idea or a request for a feature | [GitHub Discussions](https://github.com/Nearly-Free-Energy/mgm/discussions) |
| A bug you can reproduce | [GitHub Issues](https://github.com/Nearly-Free-Energy/mgm/issues) |
| A gap or an error in this documentation | [GitHub Issues](https://github.com/Nearly-Free-Energy/mgm/issues), or a pull request ([Contribute](/community/contributing#change-the-documentation)) |
| A vulnerability | Never in public. Follow [Report a security problem](/community/security) |

Discussions opened with the launch of this documentation. Use it for anything that is not yet a defect someone can reproduce; when a discussion turns one up, it becomes an issue.

::: warning Do not post a vulnerability in public
An issue and a pull request are both public. If what you found could let someone read or change data they should not, report it privately as [Report a security problem](/community/security) describes.
:::

## What to expect

Support for MGM is community support, through the public channels above. The repository states no response time for questions or issues, and this page promises none. A written support model is not published yet; it is tracked in [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253), which also records that commercial support is kept separate from this project.

The one commitment the repository makes about response is for vulnerability reports: [`SECURITY.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md) says every private report is acknowledged within 7 days.

## Which versions are supported

MGM is pre-0.1. Releases are `v0.0.N` pre-releases. The security policy sets out which versions receive fixes:

| Version | Receives security fixes |
|---|---|
| `main`, until 0.1.0 is published | Yes, as commits on `main`, released in the next `v0.0.N` pre-release |
| Latest minor release, from 0.1.0 | Yes, as patch releases |
| Earlier minor releases | No routine fixes; upgrade to the latest minor release |

In practice, before 0.1.0:

- Only the `main` branch is supported.
- Each fix ships in the next `v0.0.N` pre-release. Earlier `v0.0.N` releases receive no fixes.
- If you have a problem on an older pre-release, upgrade to the latest one first ([Upgrade](/install/upgrade)).

[What is supported](/start/status) says more about what is and is not ready.

## Before you ask

A report that someone else can act on saves a round of questions. Include:

- The MGM release tag you run, or the commit SHA if you run from a branch. The version in `package.json` is not enough.
- How MGM was installed (on Vercel from a release's deployment asset, from an image you built from the `Dockerfile`, or from source) and which Supabase setup it runs on.
- What you did, what you expected, and what happened instead.
- Steps to reproduce, using synthetic data.

Leave out real personal data, customer data and working credentials. Everything you post is public.

## Problems that belong somewhere else

- **A fault in a service MGM builds on**, such as Supabase, Vercel, OpenEMS or a payment provider: report it to that project or provider, unless the fault is in how MGM uses it.
- **A problem with one particular installation's configuration or data**: contact the operator of that installation.
