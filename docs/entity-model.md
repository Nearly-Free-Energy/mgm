# Entity model

How MGM's data is shaped, and why. The schema itself is the source of
truth (`supabase/migrations/`, typed in `src/lib/types/database.gen.ts`);
this page records the reasoning that the schema cannot.

## Hierarchy

```
Organization ─▶ Community ─▶ Microgrid ─▶ Edge ─▶ Device
                              │
                              └▶ Tenant ─▶ tenant_devices (M:N to Device, effective-dated)
                                     └▶ user_roles tenant rows (people who sign in to its data)
```

- **Organization** — the operator business (a microgrid entrepreneur or
  developer). It is the unit of access control, plugin enablement, and payment
  merchant accounts.
- **Community** — a place an organization serves. Invoice branding and the
  payment-account override live here.
- **Microgrid** — one electrical system with its own currency, timezone,
  tariff, billing periods, and OpenEMS backend connection. All edges under a
  microgrid share one OpenEMS backend.
- **Edge** — one OpenEMS Edge (gateway) registered from the backend's Discover
  list.
- **Device** — a component on an edge. `device_type` mirrors OpenEMS's
  component model; `consumption_meter` is the billable kind.
- **Tenant** — a customer of the microgrid. A tenant is linked to its
  meters through `tenant_devices`, whose assignments carry
  `effective_from` (inclusive) and `effective_to` (exclusive, `NULL` = current),
  so a period is billed against the meter that was actually connected.

Addresses live at organization, community, and microgrid level, and
optionally on a tenant. `microgrids` uses structured address columns
(`address_city`, `address_region`, `address_country`, `lat`, `lng`).

## Naming

A tenant is a customer the microgrid bills: a family, a shop, or an
institution. MGM uses the word in that sense only. The operator business is
an organization, never a tenant, even where hosting vocabulary would say
"multi-tenant".

Tenants were called households until
`20261116230000_rename_households_to_tenants.sql` renamed the tables
(`households`, `household_devices`, `household_users`), the `household_id`
columns, and the functions and messages that used the word. Migrations
applied before that file use the old name, and bills generated before it keep
`household_name` in their audit details. `tenant_users` (formerly
`household_users`) was never written and was dropped by
`20261118100100_tenant_role_access.sql`; tenant access is a role row (see
"Roles").

## Why this shape

- **Access follows the organization.** Every Row Level Security policy
  resolves a row up the chain to its organization (`user_can_access_org`,
  `user_can_access_microgrid`). Keeping one owner per row makes that chain
  unambiguous and keeps policies simple. See `CLAUDE.md` § "RLS helper
  functions" before touching them.
- **Configuration is per microgrid.** OpenEMS connections, tariffs, currency,
  and timezone differ between sites of the same organization, so they live on
  the microgrid, never on a global default.
- **Devices generalize meters.** Generation, storage, and grid meters are
  recorded alongside consumption meters so the same model serves monitoring
  and billing; only consumption meters are billed.
- **Meter assignments are dated, not overwritten.** Meters get swapped. Dated
  assignments let a closed period be reproduced exactly and let billing refuse
  overlapping or missing assignments.

## Roles

`user_roles` holds `(user_id, role, scope_type, scope_id)` rows, and a user
may hold several. Three roles ship:

- `super_admin` — staff, all organizations (`scope_type = 'org'`,
  `scope_id` NULL);
- `org_manager` — staff, one organization (`scope_type = 'org'`);
- `tenant` — someone who rents a unit, one row per unit, as many units as
  they rent, in any organizations (`scope_type = 'tenant'`, `scope_id` =
  `tenants.id`). It is not staff: a tenant reads their own tenant rows,
  their meter assignments and those meters, and nothing else (`CLAUDE.md`
  § "RLS helper functions").

Staff is not a role (`user_role` has no `staff` value): it means holding a
`user_roles` row whose role is not `tenant` (`super_admin`, `org_manager`, or
the inert `ems_operator`), now. `staff_access_accounts` records history: the
accounts that have ever held such a row. `src/lib/roles.ts` holds the
definition.

`user_roles_role_scope_type_consistent` pins each role to its scope type and
rejects any role it does not list. A tenant who is later made staff holds a
tenant row and a staff row (and a manager who rents may be given tenant
access on the same address, below), so "has a role row" no longer means "is
staff": a staff check filters on the staff roles or the org scope. Further
roles —
`microgrid_manager`, `community_admin`, `region_admin` — are future
extensions by enum addition; before adding one, read `CLAUDE.md` on why a
scoped configuration role was added and then removed.

## Decision: tenant access

Decided 17 November 2026 (RFC mgm#197, decisions 1 and 2). The people on a
tenant's account are **Supabase Auth users** who sign in by email link at the
same deployment, as staff do. A signed, single-purpose link without a login
(the other option considered, as the payment link `/p/<slug>` works) suits a
receipt, but not a month of daily use someone returns to, and it cannot carry
bills or payment later.

Their access is a `user_roles` row with `role = 'tenant'` and
`scope_type = 'tenant'`, not a separate join table, so sign-in, the layout and
the host read one table. `tenant_users`, which had been reserved for this,
was dropped (`20261118100100_tenant_role_access.sql`).

- Organization managers give and remove access from the tenant record
  (`fn_tenant_access_grant`, `fn_tenant_access_revoke`,
  `fn_tenant_access_list`); tenants never register themselves and never appear
  on the Users page, also after their access ends (`tenant_access_accounts`
  remembers who has been a tenant). Matching on `tenants.primary_email` would
  turn a contact field into a credential, so access is always granted
  explicitly. The grant is made by the access route with the service role, on
  the manager's behalf, for the account of the address the manager typed; no
  signed-in caller names an account by id. Tenant access does not depend on
  organization roles: the grant looks only at the manager's authority, the
  unit and the account, so a manager who rents may be given the unit on the
  same address, and a person may rent several units, each with its own
  meters, in different organizations.
- The tenant record's App access section lists the addresses that can sign
  in to the unit. **Give access** is `POST /api/tenants/[id]/access` with
  the address as its only field; it answers
  `201 { access_id, email, email_sent }`, refuses an address already
  listed for the unit (a second request for the same address made at the
  same moment gets the same access and a second notice, since the check
  comes before the grant), and gives no access while the tenant app is off
  for the unit's organization. A new account is created with no password,
  and Supabase Auth sends it nothing. MGM then sends a notice through the
  organization's sender (`sendNotice`, falling back to the deployment's)
  saying where to sign in; it carries no sign-in link or code and names no
  unit. If it cannot be sent, the access stands and the section tells the
  manager to send the person to the sign-in page.
- **Remove** is `DELETE /api/tenants/[id]/access/[accessId]`, which calls
  `fn_tenant_access_revoke` with the manager's own client and answers 204.
  The tenant record sends it no body. Described as the
  `community.revoke-tenant-access` action, it is sent the GUI host's
  confirmation, a ceremony with nothing to tick or type, so the route
  parses an optional body (`RevokeTenantAccessBody`) and has nothing in it
  to check.
  Reads of the unit are refused at once, because the RLS helpers read the
  role rows on every query. When the person holds no other role row, their
  sessions are deleted too, so the next token refresh fails; an access
  token already issued stays valid until it expires (within an hour) but
  reads nothing of the unit. When they keep another unit or a staff row,
  their session stays. Their account is kept either way, and access can be
  given again.
- **End app** (#273) is `POST /api/tenants/[id]/access/[accessId]/apps/end`
  with `{ client_id }`, described as `community.end-tenant-app`. Under each
  address the tenant record lists the person's connected apps (the
  command line, the assistant bridge), read through
  `fn_client_grants_of_tenant` by access id, and End app makes MGM refuse it
  at once (it can no longer refresh its sign-in; a token it already holds
  still works at the database API until it expires, up to an hour) and
  revokes its consent, so it can sign in
  as them again only after they approve it again. It goes through
  `fn_client_app_end_for_tenant_access` with the manager's own client,
  which names the person by their access row, never a user id, and
  reaches only a person whose rows are all tenant rows: a tenant who also
  holds a staff row is reached from the Users page instead, under its own
  rule, so giving someone a unit gives no manager a way to end a super
  admin's or another organization's apps. For such a person it ends
  nothing and answers as for a person with nothing connected, so the
  answer does not say who holds a staff row. The person's access and other
  apps are not changed, and it works while the tenant app is off.
- The Users page never touches tenant rows. Removing someone's staff access
  there leaves the units they rent. Inviting an address whose only rows
  are tenant rows is a role change, so only a super admin's invitation
  makes it staff, through `fn_change_user_role`, which keeps the tenant
  rows; an org manager gets the answer any account with other access gets
  and nothing is written, so no answer tells them that the address is a
  tenant's. The invite route never calls `fn_finalize_user_invitation` for
  an account that holds any role row. Once their staff role is removed,
  by the Users page or any other path, they are exactly a tenant who never
  had one: their tenant rows untouched, given further units like any
  tenant, off the Users page, and sent to tenant pages by the (gui)
  layout, which, like any layout, is navigation rather than an access
  check (`docs/cordis-runtime.md`). Their session
  is not ended; only `fn_tenant_access_revoke` ends sessions, when it
  removes a person's last row (`DELETE /api/users/[id]` ends none). The
  Users page lists current staff through their own rows, and an account
  left with no rows at all if it has ever been staff
  (`staff_access_accounts`, `20261118140000_tenant_app_plugin.sql`) or
  never held tenant access.
- A tenant role row is removed with its tenant: `user_roles.scope_tenant_id`
  references `tenants` with `ON DELETE CASCADE`.
- Tenants read no microgrid, edge, community or organization row. The few
  microgrid fields their pages need come from `fn_tenant_home`. Their use is
  their unit's primary consumption meter alone, on its link's days, as billing
  bills it: a secondary link, a grid meter or a battery never shows in it
  (`USAGE_METER_ROLE` in `src/lib/tenant-app/types.ts`). It is
  read by the server: after `composeTenantApp` has authorized the unit, the
  tenant app's usage source reads their meters' edges and the microgrid's
  OpenEMS connection on the service role
  (`src/lib/tenant-app/infrastructure/usage-source.ts`); the tenant's own
  client still reads no such row. A meter that is the primary of two units
  on the same day, on any microgrid, is shown to each, labelled "Shared
  with another unit, not only yours" on those days, never as either unit's
  own use; for that, the tenant's own client asks
  `fn_tenant_shared_meter_days` for the days, which reads the other units'
  primary links of the unit's meters in the database and returns dates
  only, never whose they are.
- A tenant revokes the apps that are not a browser they have approved
  (`mgm login`, the assistant bridge) at `/oauth/apps`, a host page outside
  any plugin that staff use too, so it works whatever the tenant app's
  state and however many units they rent (#273, ADR-008 decision 4). The
  tenant app's Connected apps view (`tenant.connected-apps`, `/my/apps`)
  lists the same apps, the person's and not the unit's, and links each to
  that page, since a tenant view offers no action.

## Audit rows and the client

Three audit tables record an actor: `billing_audit_log`,
`payment_events` and `mgm_plugin_audit_log`. Each names the person
(`actor_user_id`, with `actor_kind` on the first two) and, since
`20261126180000_audit_actor_client_id.sql`, the client the person acted
through (`actor_client_id`, RFC #259 § 2, ADR-008). Other columns that
name who acted, such as `billing_line_items.entered_by_user_id` or
`payment_attempts.resolved_by`, name only the person.

- `actor_client_id` is the OAuth client's id (`client_id`) when the person
  used a client: the CLI, or later the assistant bridge. It is NULL for a
  browser session, for the system, and for rows written before that
  migration. It has no foreign key, so a client that is removed keeps its
  rows.
- The database fills it. A trigger on each table reads the request's own
  token claims. When the request runs on any token but the service role's
  (a person's token, the anonymous key, the assistant's role `mgm_agent`, or
  a role added later), it sets the column from the token's `client_id` and
  ignores any value the statement gave, so nobody can record another
  client. This holds inside `SECURITY DEFINER`
  functions too, since the claims belong to the request, not to the role
  the function runs as. An update that names the column keeps the recorded
  value.
- The service role's value is kept as given. Code that writes an audit
  row on the service role for a person passes the client's id itself.
  Today that is `fn_payment_reconcile` (`_actor_client_id`), called by
  Payments' reconcile with `clientIdOf(mgmRequest.caller)`
  (`src/lib/runtime/caller.ts`). A new service-role write of an audit row
  for a person does the same, or its rows read as a browser session's.
