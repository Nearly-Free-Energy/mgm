# ADR-008: Sign-in for clients that are not a browser

## Status: Accepted

Records the sign-in decisions of RFC #259 (accepted 25 November 2026), as phase 0's two spikes found them (#267, #268). `arindahills` asked for this record when reviewing #259, including the way out of the beta dependency below.

## Context

RFC #259 makes MGM usable from a terminal (`mgm`), from a script through the HTTP API, and through an assistant on the person's own machine. Each acts as the signed-in person, under the same routes, plugin gate and row-level security as their browser. Until now MGM has signed people in only through a browser cookie session, by email link (RFC #186).

A client that is not a browser needs three things the cookie session does not give:

- a token MGM can tell apart by client;
- a way for the person to end one client without ending the others;
- for an assistant, a bound that holds at the database itself, because a client's token also works against Supabase's database API directly, where only row-level security applies.

Phase 0 ran on a throwaway local stack built from main at 3a5ae4e. Versions: Supabase Auth v2.197.0, PostgREST v16.5, Storage v1.84.19, Realtime v2.147.1, Supabase CLI 2.122.1. The results, with what each step showed, are on #259. Phase 0 probed each API directly with the clients' tokens. It loaded no MGM view under the assistant's role, and it did not check a hosted project's dashboard settings.

**Supabase Auth v2.198.0 (16 November 2026) changed what some of this rests on, and phase 0 did not run it.**

- v2.197.0, which CI and local development ran when this was written, accepts a client's token on every user endpoint of Supabase Auth's own API, as it accepts a browser session's.
- v2.198.0 refuses client tokens on every user endpoint but `GET /user`. Its source marks that one as a temporary exception and points clients to `GET /oauth/userinfo`.
- A hosted project may already run v2.198.0 or later.
- CI and local development have run v2.198.0 since #294 (see the amendment at the end).

## Decision

1. **Supabase Auth's OAuth 2.1 server issues client tokens.** It is in beta, on all plans, and supported by the pinned CLI. It uses authorization code with PKCE (`S256`; the server also accepts `plain`, which MGM's clients never send) and refreshes tokens.
   - A token is the person's own: `sub` is their user id and `role` is `authenticated`. So the composers and row-level security work unchanged, and Supabase Auth answers for the token as for the person (decision 6).
   - The token carries the client as `client_id`, and the session row records it.
   - **MGM registers clients only on Supabase Auth v2.198.0 or later**, so that a client's token cannot use Supabase Auth's own user endpoints: change the account, revoke the person's other apps, approve a sign-in or sign the person out everywhere. Before #270 merges, CI and local development move to an Auth image at that version or later, and the `Test` gate checks that `PUT /user` and `DELETE /user/oauth/grants` refuse a client's token.

2. **Two registered public clients per installation, and MGM's table of them.**
   - The CLI is an *operator* client and the assistant bridge an *agent* client. Each is registered with no secret, and public registration stays off.
   - MGM keeps its own table of the clients it accepts: client id, kind and label.
   - `fn_auth_access_token_hook` refuses a token for a client that table does not list, and writes the client's kind into the token. A refused sign-in creates no session.
   - The hook refuses a client sign-in that asks for scope `openid`. MGM's clients get an access token and a refresh token, and nothing else.
   - **A new client sign-in counts only after MGM's own consent page has recorded the person's approval.**
     - The page writes a record for the person and the client when they click. Only MGM's server writes it, after a `getUser()` check of the cookie session, on a path that refuses a bearer token.
     - The table has row-level security on, no policy, and no grant to `anon`, `authenticated` or `mgm_agent`, so no client token can write one through the database API either.
     - The hook refuses an `authorization_code` sign-in for that person and client unless a record younger than the authorization lifetime (10 minutes by default) exists, and uses it up. Refreshes need no record.
     - Using a record up is a write, so the hook stops being `STABLE`, and `supabase_auth_admin` gets exactly the grants on the table that it needs. The hook fails closed, so a missing grant stops every sign-in, the emergency sign-in link included; #270's tests sign in through the hook both ways.
   - The hook runs on sign-in and on every refresh, so a client removed from the table cannot refresh.
   - **Removing a client from the table ends no session.** Tokens already issued keep working at MGM's routes and the database until they expire. Deleting a client in Supabase is the same. A ban ends no session, and the only admin routes that end sessions (deleting the person, setting their password) end all of them.
   - **These rules hold only while the hook is on.** While it is off, Supabase Auth still issues client tokens, with `client_id` and the person's ordinary role, so no kind, no consent record and no table check apply. When the hook is turned off to change it (`docs/setup.md`), the OAuth server is turned off first and back on last, and the resolver refuses a bearer token that carries `client_id` and no kind. Phase 1 checks that turning the OAuth server off stops refreshes.

3. **The pasted code.** `mgm login` opens the browser to Supabase's authorize endpoint. Supabase sends the person to MGM's consent page. On approval, MGM's code page shows one string that carries the code and the request's `state`, and the person pastes it into the terminal.
   - The code page is the client's one registered return address. Return addresses must match exactly, port included, so a loopback return with a variable port is not available.
   - A code works once, only for its client, return address and PKCE verifier, and until the authorization expires: 10 minutes from the authorize request, Supabase Auth's default.
   - The CLI refuses a string whose `state` is not its own.
   - **Once a person has approved a client, Supabase approves the next sign-in without asking.** The consent page must still show its warning and wait for a click before it reveals the code. The page names the client and its kind, and for an agent client says that what the assistant reads goes to the assistant's provider. Its warning says that a program on the computer that ran the command will act as the person, so continue only if they ran `mgm login` themselves just now.
   - The code page says to paste the code only into the terminal that asked for it, and loads nothing from a third party.
   - When an app is connected to a person's account, MGM emails them which app and when, and where to revoke it. The mail goes through the deployment's sender, as sign-in mail does.

4. **Revoke ends access at once.** The person revokes a client from Connected apps (Supabase's `DELETE /user/oauth/grants`, called by MGM with the person's browser session). That deletes the client's sessions for them and revokes their consent.
   - The client's refresh fails at once, and so does Supabase Auth's answer for its token. The next sign-in asks for consent again.
   - An access token issued before the revoke keeps working at the database API until it expires: an agent token reads what its role is granted, and an operator token reads and writes whatever row-level security allows the person. That is the project's JWT expiry, one hour by default; production's setting is the one that counts. MGM's own routes refuse it at once (decision 6).
   - Phase 0 measured this on v2.197.0. Phase 1 repeats the revoke check on v2.198.0 or later.

5. **Ending another person's client, and a client's own sign-out, are MGM's own function.** Supabase has no admin API that ends one person's grant to one client, and no revocation endpoint.
   - A `SECURITY DEFINER` function, called after an organization check, deletes that person's sessions for the client and revokes their consent. Without revoking the consent, the next sign-in would be approved without asking.
   - `mgm logout` calls an MGM route that ends the calling client's own session through the same function, limited to that one session, and then deletes the token file. Supabase's `/logout` refuses client tokens from v2.198.0. If MGM cannot be reached, the CLI deletes the file and says to revoke the app from Connected apps.
   - It depends on the shape of Supabase's `auth.sessions` and `auth.oauth_consents`. A database test fails if those change.

6. **One resolver for a cookie session or a bearer token.**
   - A request carries one or the other, never both. A bearer token is accepted on `/api/*` only, and pages stay cookie-only.
   - Every bearer request is checked with Supabase Auth on an endpoint that accepts client tokens: `GET /user` today, `GET /oauth/userinfo` once `/user` refuses them. So a revoked client is refused at once on MGM's routes.
   - The caller's kind (browser session, operator client, agent client) comes from the verified claims.
   - An agent client may call only a pinned allow-list of host read routes.

7. **An assistant's token runs as its own database role, `mgm_agent`, set by the token hook.**
   - Supabase Auth issues the token with that role and accepts it. A refresh keeps it.
   - The role is `NOLOGIN` and granted to `authenticator` only.
   - **Tables are closed by default.** The role reads only the tables and columns a migration grants it.
   - **Functions are not.** Postgres makes every new function executable through `PUBLIC`, and MGM's default privileges revoke that only from `anon` and `authenticated`. An invoker function runs as the role, so any write it tries on MGM's tables is refused (through `PUBLIC` the role may write only what extensions and Postgres give every role, `PUBLIC_WRITES` in `agent_role.test.ts`) and any read is bounded by the role's grants. A definer function is closed to the role only by its own `REVOKE … FROM PUBLIC`, so the guard test checks `has_function_privilege` for the role on every definer function against a pinned list.
   - Measured on the database API directly, the role is refused every write, every table and column not granted, the two definer functions tried, storage and GraphQL. On realtime it reaches only public broadcast channels, which carry no table data. No MGM table is in the realtime publication; adding one needs a decision about this role at the same time.
   - **Supabase Auth's own API is outside the role.** It is closed to client tokens by decision 1's version floor, not by the role.
   - **Grants follow ADR-007 as merged.** Grants are by column wherever a table holds a column outside ADR-007's boundary. Place names are granted. Device names, tenant names, addresses, coordinates and connection settings are not. A tenant view gets its own tenant's name and unit label, which ADR-007 decision 10 allows, through `fn_tenant_home`, never by a column grant on `tenants`. Phase 0's grant of `devices` whole is not the one #274 ships.
   - **A marked view's loader reads under the role only what is granted.** A loader that needs more reads it on the server after `getUser()`, and puts only values inside the boundary into its model; its view is not served to an agent client until it does. Several loaders call definer functions with the caller's client, and need `EXECUTE` on them: `mgm_plugin_enabled_for_org` (the plugin gate and the composers), `fn_tenant_home` (tenant views) and `fn_tenant_shared_meter_days` (tenant usage).
   - **#274 ships the role with what every agent call needs**: the caller's own role rows (decision 8), the ids and names of the organizations the person reaches, which the GUI host reads to pick the organization before it asks the assistant's gate (`organizations` granted by column under a `RESTRICTIVE` policy limiting it to `user_can_access_org(id)`, and `EXECUTE` on that function, which both policies call), and the plugin gate. Each view on ADR-007's list adds its loader's grants and policy twins in the pull request that first serves it to an agent client, with a test that loads the view with an agent token. That includes the rows the host reads for the view's path (a community's, a microgrid's, an edge's), which no agent call reads until then.
   - The hook never writes `service_role` or `supabase_admin`, the two roles Supabase Auth treats as administrators; `authenticator` can also switch to `service_role`. A test holds this.
   - A request-start function (PostgREST's `db-pre-request`) was tried as a second way and is not used: Storage takes the role from the token, so it would still see `authenticated`.

8. **Policies for the assistant role.** All of these add policies; none edits a helper or an existing policy.
   - **Twins.** No policy written `TO authenticated` applies to the role: the three tenant policies, `payment_notifications_read` and the `pilot_import_batches` policy among them. Each one a marked view reads gets a twin `TO mgm_agent` in the pull request that first serves the view to an agent client. ADR-007's investigation policies name the role themselves (`TO authenticated, mgm_agent`, its decision 3). If A2 builds those tables before #274 creates the role, they are `TO authenticated` alone, and the pull request that first serves the investigation view to an agent client adds the role.
   - **`user_roles`.** The host and the composers read the caller's own role rows with the caller's client. The policy for super admins calls `is_super_admin()` directly, so the role needs `EXECUTE` on it, and with that a super admin's assistant would read every role row. So #274 gives the role a `RESTRICTIVE` policy on `user_roles` limiting it to `user_id = auth.uid()`. Under it, `user_id` is only ever the caller's own and no loader puts it into a model, so #274 grants `user_roles` whole.
   - **Tenant data.** The staff policy on `tenants` names no role and would otherwise let a staff member's assistant read tenant names. So the role gets `RESTRICTIVE` policies on `tenants` and `tenant_devices` that limit it to the person's own units. They ship with the first grant to the role on either table, with a test that a staff member's assistant reads no tenant row. Restricting `tenants` alone is not enough to keep `tenant_devices` readable for staff assistants, as ADR-007 decision 10 expected: the staff policy on `tenant_devices` looks up the tenant's microgrid in `tenants` as the caller (`00002_rls.sql`), so once a staff member's assistant reads no tenant row, it reads no link either. ADR-007 is corrected to match.
   - **What a staff member's assistant loses with them.** Site-day reads its house meters through `tenant_devices` with the caller's client, so under these policies it would show "Needs tenant meters". Site-day is served to an agent client only once a definer function returns the house-meter ids in force for a microgrid and day (ids are inside the boundary), or its view says by name that house figures are not available to an assistant.

9. **The way out of the beta dependency.** Only the issuing of tokens depends on Supabase's OAuth server; nothing stored does.
   - **The setting:** one server-side setting makes the resolver refuse every bearer token, and the operator removes both clients from MGM's table, so the hook refuses every refresh. MGM's routes refuse clients at once, and tokens already issued keep working at the database API until they expire. The browser is unaffected and no data is lost. A new RFC then picks the replacement: the candidates are the sign-in email, which names no client, and MGM issuing tokens itself. Phase 1 tests the hook refusing a refresh.
   - **When it is used:** the feature is withdrawn, is priced so that an installation cannot accept it, or changes so that revoke or the client claim stops working, or Supabase Auth stops refusing a revoked client's token at once.
   - **The early warning:** a test in the `Test` gate signs in both clients through the OAuth server on the job's own Supabase. It checks that the agent token runs as `mgm_agent` and is refused a write, calls a route, revokes the grant, and checks that the refresh and Supabase Auth's answer then fail. It runs the Auth version the pinned CLI names, so it fails the pull request that moves the CLI. A hosted project upgrades with no pull request here, so when its `/auth/v1/health` reports a version CI does not run, the revoke check is run by hand on that version. The same hand check confirms that the database owner, `postgres`, still holds `SELECT` on `auth.oauth_consents` and `auth.sessions`, which Connected apps' lists and an administrator's end read as their owner (#273, amendments of 30 Nov 2026), as well as `DELETE` on `auth.sessions` and `UPDATE` on `auth.oauth_consents`, which decision 5's function writes with (`docs/releasing.md`).

## Consequences

- An installation turns on the OAuth server (its dashboard for a hosted project, `[auth.oauth_server]` locally), registers the two clients and lists them in MGM's table (`docs/setup.md`). Phase 0 did not check the hosted dashboard settings (the authorization path and dynamic registration off), and it ran with an ES256 signing key, which Supabase recommends for the OAuth server.
- Five migrations follow, each with its database tests in the same commit:
  - the clients table and the consent records;
  - the token hook's new rules;
  - the assistant role with its grants and policies;
  - the function that ends a client's session or another person's client;
  - the audit column for the client id.
- Middleware, the runtime and the GUI host gain the resolver and the caller's kind (#272). These are code-owned paths.
- A revoked client can use the database API until its token expires (one hour by default). The token lifetime bounds it, as it bounds a browser session signed out elsewhere today (`CLAUDE.md`, "Session checks before privilege").
- Two `mgm` commands that refresh with the same token can sign the person out: reusing a refresh token outside the reuse window revokes the session's tokens. The window is the project's `refresh_token_reuse_interval`: 10 seconds in `supabase/config.toml`, and a hosted project's own setting governs. The CLI therefore locks and re-reads its token file before it refreshes. The token file itself (owner-only, checked on write and on read, RFC #259 decision 15) is the CLI's design, recorded in its documentation with C1.
- A refresh token has no age limit unless the project sets a session time-box or inactivity timeout; those apply to client sessions as to browser sessions. On a hosted project they need the Pro plan or above.
- The page-recorded approval (decision 2) leaves one narrow window. An approval that does not pass through the page could use up a record the person made by approving a sign-in for the same client in the same 10 minutes, and a refused code stays usable for its whole 10 minutes. That other sign-in then gets a token and the person's own fails. Connected apps shows one grant per client, so the person cannot tell the two apart; revoking the client ends both.
- ADR-007's per-organization assistant switch holds at MGM's routes and the bridge, not at the database: an agent token reads through the database API whatever the switch says. The switch governs what MGM sends to an assistant. An agent token at the database reads less than the same person's operator token or browser session, so it gives the person nothing they could not already read. An installation that wants no assistant at all removes the agent client from its table.
- If the hook can no longer set `mgm_agent`, the operator removes the agent client from MGM's table and #259 § 5 waits; no restrictive policy keyed on the client's id takes the role's place (#259 decision 12, ADR-007 decision 1).
- MGM depends on the shape of two Supabase Auth tables (decision 5), on the hook accepting a custom role (decision 7), and on Supabase Auth refusing client tokens on its user endpoints (decision 1). Supabase can change any of these. The tests above fail when it does on the version CI runs; a hosted project's newer version is checked by hand (decision 9).

## Alternatives considered

- **Per-organization API tokens.** Removed by #241: a token that identifies an organization cannot act as a person under row-level security.
- **The sign-in email reused for the CLI.** It gives a session that names no client, so clients cannot be told apart or revoked one at a time.
- **MGM as its own authorization server.** A token store and a consent protocol for two maintainers to keep safe.
- **A loopback return address.** Not supported with a variable port, and of no use over SSH. It can be added later with a fixed port.
- **Restrictive policies keyed on the client's id, instead of a role.** A policy governs rows, not the functions a token may call.
- **A request-start function instead of the hook** (decision 7). It leaves Storage open.
- **Changing the default privileges so new functions are closed to `PUBLIC`.** It would also close every new invoker function to `authenticated` unless its migration granted it. The guard test on definer functions is narrower.

## References

- RFC #259 and its phase 0 results; #267, #268.
- ADR-006 (the GUI contract), ADR-007 (agentic operation and the model data boundary, #261, #288).
- RFC #186 (sign-in by email link), RFC #197 (tenant access).

## Amendment (25 Nov 2026): CI and local development on Auth v2.198.0

#294 moved the pinned Supabase CLI from 2.122.1 to 3.4.0. CI and the stack `supabase start` runs locally now use Supabase Auth v2.198.0 (`ghcr.io/supabase/gotrue:v2.198.0` in `.github/supabase-ci-images.txt`), and the same change moved the Docker mode (`./setup.sh --docker`, `docker-compose.yml`) from v2.187.0 to v2.198.0. So the first half of decision 1's precondition holds: both ways this repository starts Supabase Auth, the pinned CLI and the Docker mode, run a version that refuses client tokens on Supabase Auth's user endpoints. Two exceptions: a global CLI older than 3.2 runs v2.197.0 or older (`./setup.sh` refuses one older than 3.4), and a checkout linked with `supabase link` runs the Auth version in `supabase/.temp/gotrue-version`, the linked project's, until that file is removed (`docs/setup.md`, "Upgrading to Supabase CLI 3"). The `Test` gate's check that `PUT /user` and `DELETE /user/oauth/grants` refuse a client's token is still #270's to add. Phase 0's results above were taken on v2.197.0 and CLI 2.122.1 and are not re-run by this change.

Whoever changes the pinned CLI or the Docker mode's Auth image keeps both at v2.198.0 or later; the CLI's pin is the `gotrue` line of `.github/supabase-ci-images.txt`, regenerated with each CLI upgrade (ADR-004).

## Amendment (26 Nov 2026): the approval records and the hook's grants (#270)

Decision 2 says the approval records table has row-level security on and no policy, and that `supabase_auth_admin` gets exactly the grants on it that the hook needs. Both cannot hold. Supabase Auth runs the hook, which is `SECURITY INVOKER`, as `supabase_auth_admin`, a role that owns no MGM table and does not bypass row-level security, so under no policy the hook would find no record and refuse every client sign-in.

#270 therefore gives `supabase_auth_admin`, on each of the two tables (`mgm_clients` and `mgm_client_approvals`), column grants and a policy of its own: it reads a client's id and kind, reads an approval record, and marks an unused record used, and nothing else. No policy and no grant on either table names `anon`, `authenticated` or `mgm_agent`, so no client token reads or writes them through the database API, as decision 2 intends. The hook stays `SECURITY INVOKER`. A record is used up by setting its `used_at`, not by deleting it.

Decision 2 also says a missing grant stops every sign-in. A missing `EXECUTE` on the hook does. A missing table grant or policy stops every client sign-in, and no browser sign-in, because the hook reads neither table for a browser. A missing column grant makes the hook raise permission denied, which Supabase Auth answers with a 500; a missing policy makes it find no row and refuse with its own 403. #270's tests sign in through Supabase Auth both ways, a browser by email link and a client by authorization code, so each is caught; they also check the grants and policies in the catalogs, and that the hook returns a browser event unchanged to a caller that holds no grant on either table. The same tests check that `PUT /user` and `DELETE /user/oauth/grants` refuse a client's token (decision 1 and the amendment above).

Until #274 creates `mgm_agent` and the hook sets it, the hook refuses every sign-in and refresh of a client listed as `agent`: with the role `authenticated`, an agent token would hold the person's full authority at the database API, which decision 7 exists to bound. This is the Consequences' "the operator removes the agent client from MGM's table", enforced by the database rather than left to the operator. `mgm_clients` already accepts the kind `agent`, so #274 changes only the hook.

## Amendment (26 Nov 2026): the consent page reads Supabase Auth's authorizations (#271)

Decision 3 has the consent page show its warning and wait for a click even for a client the person approved before. Supabase Auth's `GET /oauth/authorizations/{id}`, the call that would tell the page which client is asking, cannot be used for that: on its first call for a client the person approved before, it approves the sign-in and issues the code, and it answers with the code alone, without naming the client. So the page asks Supabase Auth nothing until the person clicks Connect, and reads the client from Supabase Auth's own table, `auth.oauth_authorizations`, which the database API does not expose.

That takes a sixth migration beyond the five the Consequences list, `20261126150000_client_consent.sql`, with its database tests in the same commit:

- `fn_client_authorization_read` (what the page shows) and `fn_client_approval_record` (the record Connect writes), both `SECURITY DEFINER`, run by `service_role` only, after a `getUser()` check of the person's cookie session and with that person's id.
- `mgm_client_approvals.authorization_id`, unique, so one sign-in gets one record however often the person clicks or reloads, and a second person cannot record a sign-in the first recorded. The hook does not read it.
- A record's `created_at` is its authorization's (never later than the click), not the click's, so the hook's ten minutes end with the sign-in the record was written for. Without it, a record written late in its sign-in's life would stay usable for up to ten minutes after that sign-in expired, which is wider than the window the Consequences accept.

MGM now also depends on the shape of a third Supabase Auth table. The functions read six columns of `auth.oauth_authorizations` as Supabase Auth v2.198.0 defines them: `authorization_id` (text), `client_id` (uuid), `user_id` (uuid), `status` (`auth.oauth_authorization_status`), `expires_at` and `created_at` (timestamptz), and the status labels `pending`, `approved`, `denied` and `expired`. `client_consent.test.ts` pins them on the version CI runs. A renamed column fails closed: the function that reads it raises, and the page or the approvals route answers with an error, so no approval is recorded. A changed status label makes the page answer that the sign-in was already answered.

So the Consequences' "the shape of two Supabase Auth tables" is three, and when a hosted project runs a newer Auth version than CI (decision 9), this table's columns and status labels are among what is checked by hand, with `auth.sessions` and `auth.oauth_consents`.

## Amendment (26 Nov 2026): a bearer token must name a client (#272)

Decision 6 says a request carries a cookie session or a bearer token, and that the caller's kind comes from the verified claims. It does not say what a bearer token with no `client_id` is. That is a browser session's token, copied out of the browser and sent from a script: Supabase Auth v2.198.0 sets `client_id` only on a session an OAuth client started, and the hook returns a browser's token unchanged.

The resolver refuses it: a bearer token must carry `client_id` (a uuid), a kind and the role that kind runs as, or middleware answers `401 unauthenticated` before asking Supabase Auth (`callerFromClaims` in `src/lib/runtime/caller.ts`). So every bearer request comes from a registered client the person approved and can revoke on its own, and a browser session is used only through its cookie. A token with `client_id` and no kind stays refused as decision 2 says. `docs/cordis-runtime.md` ("Who is calling: the session resolver") states the same rule. If Supabase Auth ever sets `client_id` on a browser session, or MGM wants scripts to use a browser session, revisit this together with the resolver.

## Amendment (26 Nov 2026): the function that ends a client, and `mgm logout` (#297)

Decision 5's function is `fn_client_sessions_end(_user_id, _client_id, _session_id)`, added by `20261126170000_client_sessions_end.sql` with its database tests in the same commit. It is `SECURITY DEFINER`, and only `service_role` may run it; revoking it from `PUBLIC` also keeps `mgm_agent` out (decision 7).

- **With a session**, it ends that one session, and only when it is that person's session for that client; otherwise it ends nothing and answers `not_found`. The consent is left as it is. `POST /api/auth/logout` calls it for `mgm logout`, for an operator client's bearer token only, with the person, client and session taken from the token's own claims (`sub`, `client_id`, `session_id`) after `getUser()`, never from the body.
- **With no session**, it ends every session the person has for the client, revokes their consent, and uses up any approval record the consent page wrote for that client that the hook has not used yet, so a sign-in in flight when the client is ended gets no token (decision 2). #273's "end this person's app" calls it this way.

With no session it uses up the approval records first, then revokes the consent, then deletes the sessions (`20261201140000_client_sessions_end_order.sql`). The hook uses up its record inside the code exchange's transaction that creates the session, so an end that meets an exchange holding the record waits for it and then deletes the session it committed, and an exchange that reaches the record after the end has locked it is refused by the hook and leaves no session. The consent's `revoked_at` is never earlier than its `granted_at`, which Supabase Auth's CHECK requires and its own clock writes. If the hook stops using up the record in that transaction, revisit the order (the migration's header says more).

So `mgm logout` ends only the session that sent it. The person's browser session, their other clients, another `mgm` session of theirs and their consent stay, so Connected apps keeps listing the client and the person can still revoke it there. As with a revoke (decision 4), the access token issued before logout keeps working at the database API until it expires; the session's refresh fails, and Supabase Auth and MGM's routes refuse the token at once. Whether a sign-out should also revoke the consent was left open by #297; C1 leaves it.

The function runs as its owner, `postgres`, which needs `DELETE` on `auth.sessions` and `UPDATE` on `auth.oauth_consents`. The local stack and CI grant both. A hosted project is checked by hand before the CLI's routes are released there, with the shapes below (decision 9). `client_sessions_end.test.ts` pins, on the version CI runs, the columns the function writes (`auth.sessions`: `id`, `user_id`, `oauth_client_id`; `auth.oauth_consents`: `id`, `user_id`, `client_id`, `scopes`, `granted_at`, `revoked_at`), the cascade that takes a session's refresh tokens with it, and the one consent per person and client. A renamed column makes the function raise, so logout answers with an error and the CLI deletes its token file and says to revoke the app from Connected apps.

The token store, the lock before a refresh, and what logout does and does not end are recorded in the CLI's documentation (`packages/mgm-cli/README.md`), as the Consequences say.

## Amendment (30 Nov 2026): where a person revokes, Connected apps (#273)

Decision 4's Connected apps is Settings → Connected apps (`/settings/connected-apps`) for staff. It lists the person's unrevoked consents, read with their own client through `fn_client_grants_list()` (`20261201100000`), which joins `auth.oauth_consents` to `mgm_clients` for the kind and label and counts the person's sessions of each client not yet ended. The page names each app by its kind first ("Command line", "Assistant"), as the command line names it when it says to revoke it, then by its label. A client MGM no longer lists shows as "An app MGM no longer accepts" and can still be revoked. The count is of sessions, not devices: a session on a machine the person no longer uses counts until it is revoked.

Revoke calls `DELETE /api/auth/connected-apps/[clientId]`, which only the person's browser session may call, from MGM's own pages: middleware answers a cross-site or same-site request with 403 `cross_site_request` before the route runs (#374); the route refuses any `Authorization` header and a client's caller with 403 `browser_only`, and also requires `Sec-Fetch-Site: same-origin`, or this site's `Origin` where that header is missing, answering 403 `cross_site` otherwise (a typed address or bookmark, `Sec-Fetch-Site: none`, or a request with neither header), all before reading anything; it checks the cookie session with `getUser()` and refuses a client's token put in the cookie. It answers 404 `not_connected` when the person's own list holds no such app, so an app already revoked does not depend on what Supabase Auth answers for a grant it no longer holds. Otherwise it calls Supabase Auth's `DELETE /user/oauth/grants` with the person's session, as this decision says, and answers 204 on success and 502 `revoke_failed` for anything else. No service role is used. The route is not a described action (an action is offered to any signed-in caller, a client's bearer token included) and has a permanent entry in `UNDESCRIBED_WRITES`.

Supabase Auth's revoke does not use up an approval record the consent page wrote in the last ten minutes for a sign-in still in flight, which `fn_client_sessions_end` with no session would (the amendment for #297). A sign-in the person approved just before revoking can therefore still get a token; the person sees the app listed again and can revoke it again.

The same list and Revoke are also at `/oauth/apps`, a host page outside the interface shell and outside any plugin, like the consent page, for staff and for people whose rows are all tenant rows, who cannot open Settings. It needs no unit and asks no plugin, so it works whatever the tenant app's state. The tenant app adds a Connected apps view (`tenant.connected-apps`, `/my/apps`, cost `db`) that lists the same apps, read with the person's own client after `composeTenantApp`, and links each row to `/oauth/apps`: a tenant view offers no action, and the GUI contract does not change. The links name no app, since a fragment is lost when a signed-out person goes through `/login?next=`.

## Amendment (30 Nov 2026): an administrator ends another person's app (#273)

Decision 5 says #273's "end this person's app" calls `fn_client_sessions_end` with no session after its organization check, from a route that uses the service role. It is built instead from two `SECURITY DEFINER` functions (`20261201110000`) called with the administrator's own client. Each checks the caller and ends the app in the same transaction, calling `fn_client_sessions_end` as its owner, so no MGM route reaches the service role for it, the same rule holds for a signed-in caller who calls the function through the database API, and `fn_client_sessions_end` stays the service role's alone.

- **From the Users page**, `fn_client_app_end_for_user(_user_id, _client_id)` (`POST /api/users/[id]/apps/end`). A super admin reaches any other person the Users page lists. An org manager reaches any other person holding an `org_manager` row for an organization they manage, never a super admin, whether the super admin's row carries a `scope_id` or they also hold an `org_manager` row.
- **From a unit's access list**, `fn_client_app_end_for_tenant_access(_tenant_id, _access_id, _client_id)` (`POST /api/tenants/[id]/access/[accessId]/apps/end`). The person is named by their tenant row, never by a user id, and only a person whose rows are all tenant rows is reached, on a unit whose microgrid the caller can access, while community management is on for its organization; the function asks the plugin itself. A tenant who also holds a staff row is reached only from the Users page, so giving someone a unit gives no manager a way to end their apps.

Both refuse the caller's own id or row with 42501 and DETAIL `self`: a person revokes their own apps from Connected apps (decision 4), and an operator client cannot end its person's other apps (decision 1). Both are described actions (`org.end-user-app`, `community.end-tenant-app`), so `mgm do` runs them as the page does; they are not in `AGENT_ROUTES`, and `mgm_agent` cannot run the functions. Their routes refuse a caller holding no staff row before reading anything. A second end answers 200 with nothing ended. Nothing is recorded beyond a server log line with ids, and the person whose app was ended is not emailed; an audit record or a notice is a decision of its own.

The functions read `auth.oauth_consents` and `auth.sessions` as `postgres`, and `fn_client_sessions_end` writes them, so decision 9's hand check of a hosted project covers `SELECT` on both tables as well as the `DELETE` and `UPDATE`. `client_app_end.test.ts` pins the grants and who reaches whom; `end.db.test.ts` signs a client in twice through the OAuth server and shows that after an end both refreshes fail, Supabase Auth refuses the tokens, the browser session stays, and the next sign-in asks again.

## Amendment (30 Nov 2026): the notice that an app was connected (#273)

Decision 3 says that when an app is connected to a person's account, MGM emails them which app and when, and where to revoke it, through the deployment's sender. It is sent from the approvals route (`POST /api/auth/oauth/approvals`) each time the consent page writes a new approval record, not only the first time a person approves a client. Supabase Auth approves the next sign-in of a client the person approved before without asking (decision 3), so a new `mgm login` on another machine is a new record and a new notice; otherwise someone holding the person's browser session could add a client session without the person hearing of it. A second click or a reload of the same sign-in writes no record and sends nothing.

`fn_client_approval_record` cannot tell those apart by its answer alone, so `20261201120000_client_approval_record_reports_fresh.sql` adds `recorded_now`, true only for the call whose insert wrote the record. The function is dropped and created again, since its return type changes, with the same body, comment and grants (`service_role` only). An app built before it ignores the extra column. An app run against a database without it reads a missing `recorded_now` as false: approvals still answer 201, and no notice is sent. So the migration goes in before the app for the notice to send; a `recorded_now` that is present but not a boolean is still refused.

The record is written before Supabase Auth issues the code, so the notice says the app "was approved to sign in", not that it signed in, and a sign-in the person abandons after clicking Connect still sends one. It names the app by its label and kind, says what that kind may do (and, for an assistant, that what it reads goes to the company that runs it), gives the time in UTC, and links to `/oauth/apps`, which staff and tenants alike can open. It carries no sign-in link, token or code, and no IP address or device, and says that it does not sign the person in. The route sends it in `after()`, once the response has gone, through `sendNotice` with no organization, so it goes only through the deployment's sender (`MGM_SMTP_URL`) and never reads an organization's. A send that fails or is not configured is logged by outcome alone and does not change the answer or the sign-in. An account with no email address gets no notice.
