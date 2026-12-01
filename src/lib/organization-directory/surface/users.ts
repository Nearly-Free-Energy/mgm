import "server-only";

/**
 * The organization directory's actions on people: how the host finds the
 * organization of one person (the `org.user` entity kind the user routes'
 * paths name), and the availability and confirmation steps of inviting,
 * resending an invitation, changing a role, editing a profile and removing
 * a person's staff access, and ending one of their connected apps.
 *
 * Who may learn about whom. Every read of a person is through the caller's
 * own client and fn_list_visible_users, the function the Users page lists
 * people with: it shows a person, with their address and organization role,
 * only to the person themselves, a super admin, or a manager of an
 * organization the person holds a role in (user_can_see_user_profile), and
 * never shows an account whose rows are all tenant rows (RFC mgm#197). So
 * nothing here tells anyone an address or a role the Users page would not
 * show them. No step reads user_roles or auth.users directly, and nothing
 * here uses the service role. The invitation's step never looks up the
 * address being invited: whether an address has an account is answered by
 * the route alone, after its own checks.
 *
 * A person resolves to an organization only through an organization manager
 * row, its organization (userOrganization). A super admin, whose row names
 * none, and an account with no row resolve to no organization; to a super
 * admin caller alone they are held by the installation scope instead
 * (userInInstallation, #324), so a super admin reaches them, themselves
 * included, through the host as on the Users page. Anyone else is not
 * offered them: the host answers 404.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, InstallationRequest, Loaded, SurfaceRequest } from "@/lib/gui/surface";
import { rolesIncludeSuperAdmin } from "@/lib/auth/access";
import { connectedAppName, listStaffConnectedApps, sessionsText, type StaffConnectedApp } from "@/lib/auth/connected-apps";
import { ORG_MANAGER, SCOPE_ORG, SUPER_ADMIN, TENANT } from "@/lib/roles";

type Refusal = Extract<Loaded<never>, { ok: false }>;
type Input = { params: Record<string, string>; body?: unknown };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNAVAILABLE: Refusal = { ok: false, status: 503, message: "Could not check this person right now. Try again shortly." };
const NOT_FOUND: Refusal = { ok: false, status: 404, message: "This person could not be found." };

/** A row of fn_list_visible_users, as its generated type gives it; only the columns read here. */
type Listed = {
  user_id: string;
  email: string | null;
  email_confirmed_at: string | null;
  first_name: string | null;
  last_name: string | null;
  role: string | null;
  scope_type: string | null;
  scope_id: string | null;
};

/**
 * Every row fn_list_visible_users lists the caller for the person, one per
 * role row they hold, or one with no role for an account with none; empty
 * when it lists none: not found or not visible. A tenant role, which the
 * function does not return, is left out, as the resend route reads it.
 * Throws when the list cannot be read.
 */
async function listedRows(req: Pick<ActionRequest, "supabase">, id: string): Promise<Listed[]> {
  if (!UUID_RE.test(id)) return [];
  const { data, error } = await req.supabase.rpc("fn_list_visible_users", { _target_user_ids: [id] });
  if (error) throw new Error(error.message);
  return ((data ?? []) as Listed[]).filter((r) => r.user_id === id && r.role !== TENANT);
}

/** The person's first listed row, as the user routes read them, or null when they are not listed. Throws as listedRows does. */
async function listedPerson(req: Pick<ActionRequest, "supabase">, id: string): Promise<Listed | null> {
  return (await listedRows(req, id))[0] ?? null;
}

const managerRow = (row: Listed) => row.role === ORG_MANAGER && row.scope_type === SCOPE_ORG && !!row.scope_id;

/** The person's listing, or a refusal: 503 when the list cannot be read, 404 when they are not on it. */
async function person(req: ActionRequest, id: string): Promise<Listed | Refusal> {
  try {
    return (await listedPerson(req, id)) ?? NOT_FOUND;
  } catch {
    return UNAVAILABLE;
  }
}
const refused = (x: Listed | Refusal): x is Refusal => "ok" in x;

/**
 * The organization of one person, for the `org.user` entity kind: the
 * organization of their organization manager row, as fn_list_visible_users
 * lists it to the caller, or null. The host then checks that the caller's
 * own roles reach that organization (resolveSegments in
 * src/lib/gui/host/server/entities.ts), so a manager reaches the people of
 * their own organization and a super admin every organization manager. A
 * person the caller cannot see, a super admin (whose row names no
 * organization), an account with no row and an account whose rows are all
 * tenant rows are all null, which the host answers with the same 404 as an
 * id that names no one, unless userInInstallation holds the person.
 *
 * The function lists at most one organization row per person, which
 * fn_change_user_role and fn_finalize_user_invitation keep true; if a person
 * can hold two, this resolves only the first it lists.
 */
export async function userOrganization(req: InstallationRequest, userId: string): Promise<string | null> {
  const row = (await listedRows(req, userId)).find(managerRow);
  return row?.scope_id ?? null;
}

/**
 * Whether the installation scope holds one person, for the `org.user`
 * kind's heldByInstallation (#324): a person with no organization manager
 * row whom fn_list_visible_users lists to a super admin caller as a super
 * admin or as an account with no role row. The host asks only for a super
 * admin; anyone else is refused here too, before the list is read. A
 * person with an organization manager row resolves to that organization
 * (userOrganization) instead; a person whose rows are all tenant rows,
 * whom the function never lists, and one listed with any other role are
 * held by neither, so the host answers 404. Reads only through the
 * caller's own client and the list the Users page shows, so it tells no
 * one an address or role the Users page would not show them.
 */
export async function userInInstallation(req: InstallationRequest, userId: string): Promise<boolean> {
  if (!rolesIncludeSuperAdmin(req.roles)) return false;
  const rows = await listedRows(req, userId);
  return rows.length > 0 && rows.every((r) => r.role === SUPER_ADMIN || r.role === null);
}

const roleLabel = (role: string | null) =>
  role === SUPER_ADMIN ? "Super admin" : role === ORG_MANAGER ? "Org manager" : "No role";
const nameOf = (row: Listed) => [row.first_name, row.last_name].filter((part) => part?.trim()).join(" ");

async function organizationName(req: Pick<ActionRequest, "supabase">, id: string): Promise<string | null | "unavailable"> {
  const { data, error } = await req.supabase
    .from("organizations")
    .select("id, name")
    .eq("id", id)
    .maybeSingle<{ id: string; name: string | null }>();
  if (error) return "unavailable";
  return data ? data.name?.trim() || "This organization" : null;
}

/** Facts naming a person: their name when they have one, and their address. */
function personFacts(req: ActionRequest, row: Listed): Ceremony["facts"] {
  const name = nameOf(row);
  return [
    ...(name ? [{ label: "Name", value: req.fmt.text(name) }] : []),
    { label: "Email address", value: req.fmt.text(row.email ?? "") },
  ];
}

// ── Inviting ──

/**
 * org.invite-user's step, an external action's: the route may create an
 * account for the address and emails it a notice. It runs before the
 * address is typed and never reads it, so it names the organization the
 * action is offered in and says what is sent, in words. Whether the address
 * already has an account is the route's to answer.
 */
export async function prepareInviteUser(req: SurfaceRequest): Promise<Loaded<Ceremony>> {
  const name = await organizationName(req, req.organizationId);
  if (name === "unavailable") return { ok: false, status: 503, message: "Could not check the organization right now. Try again shortly." };
  if (name === null) return { ok: false, status: 404, message: "This organization could not be found." };
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement:
        "MGM gives the address you enter the role you choose and emails it an invitation. The email carries no sign-in link: they sign in from the sign-in page.",
      facts: [{ label: "Organization", value: req.fmt.text(name) }],
      warnings: [
        "An address with no MGM account gets one, with no password.",
        "An organization manager is invited to this organization. A super admin, whom only a super admin can invite, reaches every organization.",
      ],
      acknowledgements: [],
    },
  };
}

// ── Resending an invitation ──

/** POST /api/users/[id]/resend-invite's copy for an accepted invitation; if the route's changes, change this. */
const ACCEPTED: Refusal = { ok: false, status: 409, message: "User has already accepted their invitation." };

/**
 * org.resend-invite's step: the address the invitation goes to again, which
 * the caller already sees on the Users page. Refused once the person has
 * signed in, as the route refuses it. In the installation scope too (a
 * super admin or an account with no role row, for a super admin caller).
 */
export async function prepareResendInvite(req: ActionRequest, input: Input): Promise<Loaded<Ceremony>> {
  const row = await person(req, input.params.id);
  if (refused(row)) return row;
  if (!row.email) return NOT_FOUND;
  if (row.email_confirmed_at !== null) return ACCEPTED;
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: `MGM emails ${row.email} the invitation again. It carries no sign-in link: they sign in from the sign-in page.`,
      facts: personFacts(req, row),
      warnings: [],
      acknowledgements: [],
    },
  };
}

// ── Changing a role ──

/** fn_change_user_role's copy for each refusal its step repeats; if the function's changes, change these. */
const NOT_SUPER_ADMIN: Refusal = { ok: false, status: 403, message: "Only super admins can change roles." };
const SELF: Refusal = { ok: false, status: 403, message: "Cannot revoke your own access. Ask another administrator." };

/**
 * org.change-role's step, a ceremony with nothing to tick or type, as the
 * Users page asks only to save: the person, their role now and, when the
 * form starts from one, the role asked for. Refused to anyone but a super
 * admin before the person is read, as fn_change_user_role refuses them, so
 * no one else learns anything from it; and refused for the caller
 * themselves, which the function also refuses: a super admin's own id is
 * held by the installation scope (userInInstallation), so it reaches this.
 * Everything the change does is the function's: this step changes no rule
 * (CLAUDE.md, "Role constants").
 */
export async function prepareChangeRole(req: ActionRequest, input: Input): Promise<Loaded<Ceremony>> {
  if (!rolesIncludeSuperAdmin(req.roles)) return NOT_SUPER_ADMIN;
  const id = input.params.id;
  if (id.toLowerCase() === req.user.id.toLowerCase()) return SELF;
  const row = await person(req, id);
  if (refused(row)) return row;
  const current = row.scope_id ? await organizationName(req, row.scope_id) : null;
  if (current === "unavailable") return UNAVAILABLE;
  const facts: Ceremony["facts"] = [
    ...personFacts(req, row),
    { label: "Role now", value: req.fmt.text(current ? `${roleLabel(row.role)}, ${current}` : roleLabel(row.role)) },
  ];
  const body = (input.body ?? {}) as Record<string, unknown>;
  if (body.role === SUPER_ADMIN) facts.push({ label: "New role", value: req.fmt.text(roleLabel(SUPER_ADMIN)) });
  else if (body.role === ORG_MANAGER && typeof body.scope_id === "string" && UUID_RE.test(body.scope_id)) {
    const next = await organizationName(req, body.scope_id);
    if (next === "unavailable") return UNAVAILABLE;
    facts.push({ label: "New role", value: req.fmt.text(next ? `${roleLabel(ORG_MANAGER)}, ${next}` : roleLabel(ORG_MANAGER)) });
  }
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: `Change ${row.email ?? "this person"}'s role. Their organization role now is replaced by the one you choose.`,
      facts,
      warnings: [
        "A super admin can see and change every organization. An org manager reaches only their own.",
        "Access they have to a unit they rent is not changed.",
      ],
      acknowledgements: [],
    },
  };
}

// ── Editing a profile ──

/**
 * PATCH /api/users/[id]/profile's copy for a caller who may not edit the
 * profile: it answers 403 with it when the update policy raises 42501, or
 * when the update changed no row and the caller is neither the person nor
 * a super admin. If the route's changes, change this.
 */
export const PROFILE_NOT_YOURS = "Not authorized to update this profile.";

/**
 * org.update-profile's availability: a person edits their own profile, and
 * a super admin anyone's, as the user_profiles update policy allows
 * (00012_user_profiles.sql). Anyone else would get a refusal from the
 * route, so the action shows disabled with the route's reason. Read from the
 * caller's id and the roles the host checked with getUser() for this
 * request; nothing about the person is read.
 */
export async function updateProfileAvailable(req: ActionRequest, ids: string[]): Promise<Record<string, true | string>> {
  const superAdmin = rolesIncludeSuperAdmin(req.roles);
  const self = req.user.id.toLowerCase();
  return Object.fromEntries(ids.map((id) => [id, superAdmin || id.toLowerCase() === self ? true : PROFILE_NOT_YOURS]));
}

// ── Removing staff access ──

/** DELETE /api/users/[id]'s single refusal (notRevoked); if the route's changes, change this. */
const NOT_REVOKED: Refusal = { ok: false, status: 403, message: "No roles revoked (not authorized, or user has no roles)." };

/**
 * org.remove-user's step: the person losing their staff access, and their
 * address to type, which the route checks again (RemoveUserBody). The
 * caller already sees that address on the Users page.
 *
 * Refused to anyone but a super admin before the person is read, with the
 * route's own 403. The route deletes with the caller's own client, and a
 * DELETE reaches only rows a SELECT policy shows: the user_roles SELECT
 * policies show an org manager only their own rows ("Users can view their
 * own roles", 00002_rls.sql), so the org-manager DELETE policy (00013)
 * matches no colleague's row and the route answers every manager 403. If an
 * org manager is ever given a SELECT policy on colleagues' rows, revisit
 * this refusal. Then refused for the caller themselves, as the delete guard
 * refuses it: a super admin's own id is held by the installation scope
 * (userInInstallation), so it reaches this. The last super admin, which
 * the guard also refuses, is never another person than the caller, so that
 * check covers it. An account with no role row, which the installation
 * scope also holds, has no staff row to remove, so it gets the route's 403
 * before its address is asked for.
 */
export async function prepareRemoveUser(req: ActionRequest, input: Input): Promise<Loaded<Ceremony>> {
  if (!rolesIncludeSuperAdmin(req.roles)) return NOT_REVOKED;
  const id = input.params.id;
  if (id.toLowerCase() === req.user.id.toLowerCase()) return SELF;
  const row = await person(req, id);
  if (refused(row)) return row;
  if (!row.email) return NOT_FOUND;
  if (row.role === null) return NOT_REVOKED;
  const organization = row.scope_id ? await organizationName(req, row.scope_id) : null;
  if (organization === "unavailable") return UNAVAILABLE;
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: `Remove ${row.email}'s access to MGM. They can be invited again later.`,
      facts: [
        ...personFacts(req, row),
        { label: "Role", value: req.fmt.text(organization ? `${roleLabel(row.role)}, ${organization}` : roleLabel(row.role)) },
      ],
      warnings: ["Their account and profile are kept. Access they have to a unit they rent is not changed."],
      acknowledgements: [],
      typed: row.email,
    },
  };
}

// ── Ending a connected app ──

/** POST /api/users/[id]/apps/end's copy for the caller's own id (own_app); if the route's changes, change this. */
const OWN_APP: Refusal = { ok: false, status: 409, message: "Revoke your own apps from Connected apps." };
/**
 * Said alike for a person the caller may not reach and one with nothing
 * connected: fn_client_grants_visible lists neither, so the step tells no one
 * whether someone they cannot reach has an app.
 */
const NO_APPS: Refusal = { ok: false, status: 404, message: "This person has no connected app you can end." };
const NO_SUCH_APP: Refusal = { ok: false, status: 404, message: "This app is not connected to this person's account." };

/**
 * org.end-user-app's step (#273): the person, and the app ending, with how
 * many of its sessions are signed in. Refused for the caller themselves
 * before anything is read, as fn_client_app_end_for_user refuses them: a
 * person revokes their own apps from Connected apps. The apps are read with
 * the caller's own client through fn_client_grants_visible, the rule the
 * function ends by, so a person the step names is one the route may reach.
 * Prepared again with the form's values (`prepareWithValues`): before an app
 * is chosen, the step lists the person's apps; once one is, it names that
 * app, or refuses one the person does not have.
 */
export async function prepareEndUserApp(req: ActionRequest, input: Input): Promise<Loaded<Ceremony>> {
  const id = input.params.id;
  if (id.toLowerCase() === req.user.id.toLowerCase()) return OWN_APP;
  let apps: StaffConnectedApp[];
  try {
    apps = (await listStaffConnectedApps(req.supabase)).get(id.toLowerCase()) ?? [];
  } catch {
    return UNAVAILABLE;
  }
  if (apps.length === 0) return NO_APPS;
  const row = await person(req, id);
  if (refused(row)) return row;

  const body = (input.body ?? {}) as Record<string, unknown>;
  const chosen = typeof body.client_id === "string" ? body.client_id.toLowerCase() : null;
  const app = chosen === null ? null : apps.find((a) => a.clientId.toLowerCase() === chosen);
  if (chosen !== null && !app) return NO_SUCH_APP;
  const who = row.email ?? "this person";
  const appFacts: Ceremony["facts"] = (app ? [app] : apps).map((a) => ({
    label: a.label ? `${connectedAppName(a)}, ${a.label}` : connectedAppName(a),
    value: req.fmt.text(sessionsText(a.sessions)),
  }));
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: app
        ? `End ${connectedAppName(app)} for ${who}. MGM refuses it at once and it can no longer refresh its sign-in; a token it already holds still works at the database API until it expires (up to an hour). It can sign in as them again only after they approve it again.`
        : `End one of ${who}'s connected apps. MGM refuses it at once and it can no longer refresh its sign-in; a token it already holds still works at the database API until it expires (up to an hour). It can sign in as them again only after they approve it again.`,
      facts: [...personFacts(req, row), ...appFacts],
      warnings: ["Their MGM access is not changed, and their other apps stay connected."],
      acknowledgements: [],
    },
  };
}
