# API

This page describes MGM's described API: what it is, where its OpenAPI document lives, how a caller authenticates, and how refusals are coded. It is for a developer who wants to read or write MGM from a script or a client of their own.

::: warning Experimental
The API is experimental while the GUI contract version is 0.x. It is `0.2.3` in the document on `main`. Until 1.0 a minor version may change any shape the contract defines, and a patch only adds optional fields, kinds or values. The actions, routes and codes the document lists also change from one MGM release to the next while the contract version stays the same. Read the document of the release you call.
:::

## What it is

MGM has no separate API. The described API is the routes MGM's own pages already use:

- **The GUI host's routes**, under `/api/gui/`. They describe MGM to a client and read it. They write nothing.
- **The route of each action a plugin contributes.** An action names an existing write route, its method, the records it acts on and the schema of its body. Actions are the only way to write.

Every operation needs a signed-in person, and acts with what that person may do in a browser: the same routes, the same plugin gate and the same row-level security.

The document is generated from the action registry, which is the set of contributions MGM's plugins register on the GUI surface, once for each server process. Nobody writes it by hand, so it cannot describe an action the running code does not have. See [The OpenAPI document](/cordis-runtime#the-openapi-document) for how it is generated, and [Anatomy of a plugin](/build/anatomy) for how a plugin contributes an action.

## Where the document is

The OpenAPI 3.1 document is in the repository:

[`docs/api/openapi.json`](https://github.com/Nearly-Free-Energy/mgm/blob/main/docs/api/openapi.json)

It is not yet published with each release (issue #282). The file is committed and a test keeps it equal to what the code generates, so the copy at a release's tag describes that release.

Its top-level shape, as generated on `main` when this page was written:

| Key | Holds |
|---|---|
| `openapi` | `3.1.0` |
| `info` | The title "MGM described API", `version` (the GUI contract version), the licence (EPL-2.0), `x-mgm-stability: experimental`, and a description of how to read the document |
| `tags` | Seven: `gui-host`, and one for each plugin that contributes actions (`billing`, `community-management`, `metering`, `operations`, `organization-directory`, `payments`) |
| `paths` | 56 paths holding 63 operations: 7 on the GUI host's routes and 56 on action routes |
| `components` | The schemas the host parses its answers with, and one shared response |
| `x-mgm-error-codes` | The list of error codes, 42 entries, each with its statuses and meaning |

These counts move with every release that adds or changes an action. Compute them from the file you use.

MGM adds its own fields, all prefixed `x-mgm-`:

| Field | On | Meaning |
|---|---|---|
| `x-mgm-actions` | An action route's operation | Each action sent to that route, as the action catalog describes it: id, title, plugin, target, input schema, `inputVersion`, risk, confirmation level, whether only a person may start it, and what a repeat does |
| `x-mgm-released` | Every operation | `false` for a route this build's middleware does not serve |
| `x-mgm-codes` | A response | The error codes that response carries |
| `x-mgm-codes-complete` | An action route's refusal responses | `false`: the list of codes for that response is partial |
| `x-mgm-error-codes` | The document | Every listed code with what it means |

## The GUI host's routes

| Route | Purpose |
|---|---|
| `GET /api/gui/manifest` | The person's manifest: places, navigation and the views it names |
| `GET /api/gui/catalog` | The actions in an organization or on records, and whether the person may send each now |
| `GET /api/gui/view` | One contributed view, by its link |
| `GET /api/gui/signals` | What needs attention in an organization |
| `GET /api/gui/search` | Search for places and records by name |
| `GET /api/gui/agent/places` | For an assistant: the organizations where the assistant is on, and what it may read there |
| `POST /api/gui/prepare` | An action's form, confirmation, route and method for this caller. It writes nothing |

## Sending an action

1. Find the action in the catalog (`GET /api/gui/catalog`), which also says whether the person may send it now.
2. Prepare it with `POST /api/gui/prepare`. The answer carries the action's form, its confirmation step, and the route and method to send to.
3. Send the write to the action's own route. The route checks the confirmation again, and keeps its own gate and schema.

An action's body is versioned on its own, by `inputVersion`. The [command line](/reference/cli) follows these same three steps in `mgm do`.

## How a caller authenticates

A request carries a browser's cookie session or an `Authorization: Bearer` token, never both. The rules are in [Who is calling](/cordis-runtime#who-is-calling-the-session-resolver) and [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser).

| | Cookie session | Bearer token |
|---|---|---|
| Who | A person in a browser | A client acting as the signed-in person: the command line (an operator client) or the assistant bridge (an agent client) |
| Issued by | Sign-in by email link | Supabase Auth's OAuth server, after the person approves the client on MGM's consent page |
| Accepted on | Pages and `/api/*` | `/api/*` only |
| Checked | The token's signature and expiry | Supabase Auth is asked about the token on every request, so a revoked client is refused at once |
| Rate limit | Not counted | Counted for each person and client; past the limit the answer is `429 rate_limited` with a `Retry-After` header |

What follows from that:

- **A client must be registered with the installation.** Each installation registers its own clients with Supabase Auth and lists them in MGM's table of clients. A token for a client the table does not list is refused. [Setup](/setup#clients-that-are-not-a-browser) has the steps, and an installation can refuse every bearer token with `MGM_CLIENT_TOKENS=off`.
- **An operator client holds the person's access.** It may call what the person may call.
- **An agent client may call four routes only**: the catalog, the view and signals routes, and the agent listing. Every other request is `403 agent_route_refused`, and the database reads its token as a narrower role than the person's.
- **A bearer token with a session cookie is refused** with `400 credentials_conflict`.
- **A write without a bearer token is taken from MGM's own pages only.** Middleware answers any other `403 cross_site_request` before the route runs.
- **A webhook or worker cannot authenticate with a bearer secret.** Middleware reads any bearer header as a client token.

The documented way to get a token is to sign in with the command line, [`mgm login`](/reference/cli).

::: warning Depends on a beta feature
Client sign-in uses Supabase Auth's OAuth 2.1 server, which ADR-008 records as being in beta. The hosted steps in [Setup](/setup#clients-that-are-not-a-browser) say which of them have not yet been checked against a hosted project.
:::

## How errors are coded

The codes of the described API are listed once, in [`src/lib/gui/host/server/error-codes.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/host/server/error-codes.ts), and the document repeats them under `x-mgm-error-codes`.

The GUI host's routes refuse with a body of the shape `{ error, code }`. Read `code`, which is stable, and show `error` to a person.

| Family | Example | Where it comes from |
|---|---|---|
| Host codes | `gui_not_found`, `gui_action_unavailable`, `gui_rate_limited` | The GUI host's own routes. All begin `gui_` |
| Gate codes | `metering_disabled` (`409`), `metering_gate_unavailable` (`503`) | The plugin gate: two for each plugin that is not core. The plugin is off for the organization, or its state could not be read |
| Body codes | `invalid_body` | A route that could not parse the JSON body, or the file, it was sent |
| Middleware code | `cross_site_request` (`403`) | A write sent without a bearer token from a page that is not one of MGM's own |
| Assistant codes | `assistant_output_too_large`, `assistant_reference_refused` | The assistant read interface's refusals, which the view route answers an assistant's client with, and the signals route with the first. A view an assistant's client may not read is `gui_not_found`; `assistant_not_listed` goes only to an assistant inside MGM, in the person's own session, and no route answers with it |
| Prepare-again codes | `billing_period_totals_changed`, `version_conflict` | An action route's own `409`, on which the caller prepares the action again and shows the new step |

Three things to allow for:

- **An action route's own refusals are not all alike.** They were written before the described API. Some carry `code`, many carry a `reason` instead, and some only `error`. The document's `ActionRefusal` schema says how to read them, and each refusal response on an action route says its list of codes is partial.
- **Middleware answers two requests with no code**, before any route runs: a request with no session (`401`, with `{ error }`), and a request to a path this release does not serve (`404`, plain text).
- **Do not depend on a code being present.** Fall back to the status and the message.

## Regenerating the document

The document is regenerated in the same commit as any change to what the generator reads: an action, a host route's entry, a schema the host answers with, an error code, a route's release, the contract version or a plugin's display name.

```bash
npm run api:openapi
```

The command writes `docs/api/openapi.json`. A test in the `Test` gate ([`openapi.test.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/gui/host/server/__tests__/openapi.test.ts)) fails while the committed file differs from what the registry generates. Resolve a merge conflict in the file by taking either side and running the command again, never by hand.

## Related

- [Command line](/reference/cli): a client of this API.
- [The GUI contract (ADR-006)](/adr/ADR-006-gui-contract-v0): the contract the version number refers to.
- [The Cordis runtime](/cordis-runtime#gui-surface): how contributions reach the host.
