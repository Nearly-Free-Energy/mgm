import "server-only";

/**
 * What the organization directory contributes to GUIs
 * (src/lib/gui/surface.ts): Today (`org.today`), the home page on "/", and
 * navigation to its other pages, which are served outside the GUI contract
 * (`legacy: true`), with the labels the current chrome uses. A page that
 * moves to a view keeps its nav id, as Today kept `org.today` from the
 * Dashboard it replaces.
 *
 * Today lists the organization's signals (./today-model.ts), which the host
 * collects for it (`takesSignals`), and other plugins attach tiles to it
 * (attach { to: { view: "org.today" }, hint: "tile" }). The catalog serves
 * "/" by this view (`servedBy: "view"`), so the host's catch-all renders it.
 *
 * Its write routes are described as actions (RFC #259 § 3), so the action
 * catalog lists them. Its pages are not views yet and keep calling the same
 * routes with their own forms and dialogs, so no view offers these actions
 * today: each is `targeted: false`, reached through the catalog and
 * prepare. Each route parses with the action's input (./schemas.ts),
 * refusing what it refused before it was described, with its own answers.
 * The organization directory is core, so the plugin gate never turns its
 * actions off.
 *
 * `org.user` is a person, by their account id, the id the user routes'
 * paths name; it resolves to the organization of their organization
 * manager row, through the Users page's own list (userOrganization in
 * ./surface/users.ts). For a super admin caller, a super admin and an
 * account with no role row are held by the installation scope instead
 * (userInInstallation), so the actions on people declare
 * `installation: "also"`. Creating an organization, which no organization
 * holds, declares `installation: "only"` (#324): the host offers both
 * there to super admins only, as the routes allow no one else.
 *
 * Where a refusal by role goes. An action with no confirmation step
 * (update-organization, update-profile) has nothing but available() to
 * refuse with before its write, so it refuses there, and the catalog
 * reports it under `state` (docs/cordis-runtime.md, "GUI surface"). An
 * action with a step (delete-organization, change-role, remove-user)
 * refuses in its prepare, with the route's own answer and before it reads
 * anyone, as billing's failed and refunded transitions do
 * (../billing/surface/period-review.ts); the catalog lists it available.
 * A new action here follows the same rule.
 *
 * Workers (#462; RFC #398 § 4.12, open question 5). The workers view
 * (`org.workers`, ./workers-model.ts) is the installation's (`scope:
 * "installation"`), for a super admin, and reached from system navigation
 * by super admins only. It lists every worker with its pause, its newest
 * run and its flags. Pausing and resuming a duty are installation actions
 * (`installation: "only"`), human-only and "safe", which the view offers
 * on each duty's row, prefilled with its job's name (the host lets an
 * installation view link its own plugin's installation actions,
 * src/lib/gui/host/shared/merge-actions.ts). They belong to this core
 * plugin, not to a job's plugin, because a duty may run while its plugin
 * is off and the host disables an off plugin's actions. `org.worker` is a
 * worker, by its id; the installation holds a duty, and an organization
 * worker resolves to its organization (./surface/workers.ts). No action
 * binds it yet: it is the actions' target, and the kind of each row.
 */
import type { ActionDef, Contribution } from "@/lib/gui/surface";
import { ORGANIZATION_DIRECTORY_PLUGIN_NAME } from "@/lib/plugins/bundled";
import {
  CHANGE_ROLE_BODY_VERSION,
  CREATE_ORGANIZATION_BODY_VERSION,
  ChangeRoleBody,
  CreateOrganizationBody,
  DELETE_ORGANIZATION_BODY_VERSION,
  DeleteOrganizationBody,
  END_USER_APP_BODY_VERSION,
  EndUserAppBody,
  PAUSE_WORKER_BODY_VERSION,
  PauseWorkerBody,
  RESUME_WORKER_BODY_VERSION,
  ResumeWorkerBody,
  INVITE_USER_BODY_VERSION,
  InviteUserBody,
  REMOVE_EMAIL_SENDER_BODY_VERSION,
  REMOVE_USER_BODY_VERSION,
  RESEND_INVITE_BODY_VERSION,
  RemoveEmailSenderBody,
  RemoveUserBody,
  ResendInviteBody,
  SAVE_EMAIL_SENDER_BODY_VERSION,
  SET_PLUGIN_BODY_VERSION,
  SaveEmailSenderBody,
  SetPluginBody,
  UPDATE_ORGANIZATION_BODY_VERSION,
  UPDATE_PROFILE_BODY_VERSION,
  UpdateOrganizationBody,
  UpdateProfileBody,
} from "./schemas";
import {
  prepareDeleteOrganization,
  prepareRemoveEmailSender,
  prepareSaveEmailSender,
  updateOrganizationAvailable,
} from "./surface/organizations";
import {
  prepareChangeRole,
  prepareEndUserApp,
  prepareInviteUser,
  prepareRemoveUser,
  prepareResendInvite,
  updateProfileAvailable,
  userInInstallation,
  userOrganization,
} from "./surface/users";
import { loadWorkers, workerInInstallation, workerOrganization } from "./surface/workers";
import { loadToday } from "./today";
import { TODAY_EXAMPLES } from "./today-examples";
import { TODAY_KEYS, TODAY_TITLE, TODAY_VIEW } from "./today-model";
import { WORKERS_EXAMPLES } from "./workers-examples";
import {
  PAUSE_WORKER_ACTION,
  RESUME_WORKER_ACTION,
  WORKER_KIND,
  WORKERS_KEYS,
  WORKERS_PATH,
  WORKERS_TITLE,
  WORKERS_VIEW,
} from "./workers-model";

/** A person, by account id: the id the user routes' paths name. */
export const USER_KIND = "org.user";

/**
 * What every organization directory action shares: human-only, and offered only where a
 * view links it. No view links one yet and none takes a starting value from
 * a view, so each may also be started from the catalog by id ("any"). An
 * action whose starting values come to be a view's own overrides it.
 */
const SHARED = { humanOnly: true, targeted: false, startsFrom: "any" } as const;

/**
 * The actions. All human-only: they change who may do what, or where an
 * organization's email goes, and their steps name people and addresses,
 * which no assistant is shown. If one comes to be proposable, that is a
 * decision of its own (RFC #259 § 3).
 *
 * What a repeat does: every "safe" action is sent twice to its route by
 * src/lib/gui/__tests__/repeat.db.test.ts (./repeat/organization-directory.ts
 * there). Three are "unsafe": a resent invitation is a second email, a
 * role change replaces the person's role row with a new one on every send
 * (fn_change_user_role), even with the role they hold, and each creation
 * adds an organization, since names are not unique; no route is changed to
 * make a second send a no-op. If the twice-sent test fails for an action,
 * it is not safe.
 */
const ACTIONS: ActionDef[] = [
  // ── Organizations ──
  // No organization holds it: the new one does not exist yet, so it binds
  // nothing and is offered in the installation scope, to super admins only,
  // as its route answers anyone else 403. Its target is the kind it makes.
  {
    id: "org.create-organization",
    title: "Create organization",
    target: "organization",
    input: CreateOrganizationBody,
    inputVersion: CREATE_ORGANIZATION_BODY_VERSION,
    method: "POST",
    path: "/api/organizations",
    bind: {},
    installation: "only",
    risk: "write",
    confirm: "none",
    repeat: "unsafe",
    ...SHARED,
  },
  // A super admin's only (its route answers anyone else 403), which
  // available() reports, so an org manager sees it disabled with why. The
  // same fields again change nothing: organizations has no updated_at.
  {
    id: "org.update-organization",
    title: "Edit organization",
    target: "organization",
    input: UpdateOrganizationBody,
    inputVersion: UPDATE_ORGANIZATION_BODY_VERSION,
    method: "PATCH",
    path: "/api/organizations/[id]",
    bind: { path: { id: "organization" } },
    risk: "write",
    confirm: "none",
    repeat: "safe",
    available: updateOrganizationAvailable,
    ...SHARED,
  },
  // Typed, the organization's name, which the route requires. Everything
  // under it goes with it, so destructive. Refused by its prepare, not by
  // available(), to anyone but a super admin.
  {
    id: "org.delete-organization",
    title: "Delete organization",
    target: "organization",
    input: DeleteOrganizationBody,
    inputVersion: DELETE_ORGANIZATION_BODY_VERSION,
    method: "DELETE",
    path: "/api/organizations/[id]",
    bind: { path: { id: "organization" } },
    risk: "destructive",
    confirm: "typed",
    repeat: "safe",
    prepare: prepareDeleteOrganization,
    ...SHARED,
  },
  // External: the route sends a test email through the server entered, to
  // the caller's own address. A second identical send answers 409
  // version_conflict before it sends anything, because the first save moved
  // the version it names. If the route stops checking the version first,
  // revisit "safe".
  {
    id: "org.save-email-sender",
    title: "Save email settings",
    target: "organization",
    input: SaveEmailSenderBody,
    inputVersion: SAVE_EMAIL_SENDER_BODY_VERSION,
    method: "PUT",
    path: "/api/organizations/[id]/email-sender",
    bind: { path: { id: "organization" } },
    risk: "external",
    confirm: "confirm",
    repeat: "safe",
    prepare: prepareSaveEmailSender,
    ...SHARED,
  },
  // Typed, the saved server's name, which the route requires. Destructive:
  // the saved password goes, and only its owner can enter it again.
  {
    id: "org.remove-email-sender",
    title: "Remove email settings",
    target: "organization",
    input: RemoveEmailSenderBody,
    inputVersion: REMOVE_EMAIL_SENDER_BODY_VERSION,
    method: "DELETE",
    path: "/api/organizations/[id]/email-sender",
    bind: { path: { id: "organization" } },
    risk: "destructive",
    confirm: "typed",
    repeat: "safe",
    prepare: prepareRemoveEmailSender,
    // The route answers 409 version_conflict when the settings were saved
    // again between its read and its delete. Preparing again shows the
    // server now saved and asks for its name afresh, so a second Confirm
    // cannot remove settings no one was shown (ADR-006, decision 10).
    prepareAgainOn: ["version_conflict"],
    ...SHARED,
  },
  // Confirm, as turning a plugin off hides its pages and refuses its
  // writes for the whole organization; nothing is deleted, so a write. The
  // same state again writes nothing (setOrganizationPluginEnabled).
  {
    id: "org.set-plugin",
    title: "Turn a plugin on or off",
    target: "organization",
    input: SetPluginBody,
    inputVersion: SET_PLUGIN_BODY_VERSION,
    method: "PATCH",
    path: "/api/organizations/[id]/plugins",
    bind: { path: { id: "organization" } },
    risk: "write",
    confirm: "confirm",
    repeat: "safe",
    ...SHARED,
  },

  // ── People ──
  // External: an account may be made, and a notice is emailed. The
  // organization is bound into scope_id, which the route reads for an
  // org_manager only. A second send for the same address answers 409
  // already_member before any notice, because the route reads the account's
  // rows first; two sends at once may both email. If the route stops
  // reading the rows first, revisit "safe".
  {
    id: "org.invite-user",
    title: "Invite user",
    target: "organization",
    input: InviteUserBody,
    inputVersion: INVITE_USER_BODY_VERSION,
    method: "POST",
    path: "/api/users/invite",
    bind: { body: { scope_id: "organization" } },
    risk: "external",
    confirm: "confirm",
    repeat: "safe",
    prepare: prepareInviteUser,
    ...SHARED,
  },
  // External and "unsafe": every send emails the invitation again (up to
  // the route's limit of 3 in 10 minutes) and writes no row.
  {
    id: "org.resend-invite",
    title: "Resend invitation",
    target: USER_KIND,
    input: ResendInviteBody,
    inputVersion: RESEND_INVITE_BODY_VERSION,
    method: "POST",
    path: "/api/users/[id]/resend-invite",
    bind: { path: { id: USER_KIND } },
    installation: "also",
    risk: "external",
    confirm: "confirm",
    repeat: "unsafe",
    prepare: prepareResendInvite,
    ...SHARED,
  },
  // A ceremony: a change of what someone may do. Write, not destructive: a
  // role can be changed back. "Unsafe": fn_change_user_role deletes the
  // person's organization row and inserts a new one on every send, so a
  // second send writes a new row; the route is not given a shortcut that
  // would change what the function decides.
  {
    id: "org.change-role",
    title: "Change role",
    target: USER_KIND,
    input: ChangeRoleBody,
    inputVersion: CHANGE_ROLE_BODY_VERSION,
    method: "PATCH",
    path: "/api/users/[id]/role",
    bind: { path: { id: USER_KIND } },
    installation: "also",
    risk: "write",
    confirm: "ceremony",
    repeat: "unsafe",
    prepare: prepareChangeRole,
    ...SHARED,
  },
  // One's own profile, or anyone's for a super admin (available()). The
  // same fields again write the same values; only updated_at moves.
  {
    id: "org.update-profile",
    title: "Edit profile",
    target: USER_KIND,
    input: UpdateProfileBody,
    inputVersion: UPDATE_PROFILE_BODY_VERSION,
    method: "PATCH",
    path: "/api/users/[id]/profile",
    bind: { path: { id: USER_KIND } },
    installation: "also",
    risk: "write",
    confirm: "none",
    repeat: "safe",
    available: updateProfileAvailable,
    ...SHARED,
  },
  // Typed, the person's address, which the route requires. Destructive: the
  // person loses their access at once. A second send finds no staff row:
  // 403. Prepared for a super admin only, as the route removes no one for
  // an org manager today (prepareRemoveUser says why).
  {
    id: "org.remove-user",
    title: "Revoke access",
    target: USER_KIND,
    input: RemoveUserBody,
    inputVersion: REMOVE_USER_BODY_VERSION,
    method: "DELETE",
    path: "/api/users/[id]",
    bind: { path: { id: USER_KIND } },
    installation: "also",
    risk: "destructive",
    confirm: "typed",
    repeat: "safe",
    prepare: prepareRemoveUser,
    ...SHARED,
  },
  // A ceremony (#273): the person and the app, with nothing to tick or type.
  // Destructive: MGM refuses the app at once and it can no longer refresh (a
  // token it holds works at the database API until it expires, ADR-008
  // decisions 4 and 6), and it cannot sign in as them again until they approve it again. Who may end whose is
  // fn_client_app_end_for_user's alone, the rule the Users page lists apps
  // by; the caller's own id is refused, as a person revokes their own apps
  // from Connected apps. A second send ends nothing: no session and no
  // unrevoked consent is left, so it answers 200 with 0 and false.
  {
    id: "org.end-user-app",
    title: "End app",
    target: USER_KIND,
    input: EndUserAppBody,
    inputVersion: END_USER_APP_BODY_VERSION,
    method: "POST",
    path: "/api/users/[id]/apps/end",
    bind: { path: { id: USER_KIND } },
    installation: "also",
    risk: "destructive",
    confirm: "ceremony",
    repeat: "safe",
    prepare: prepareEndUserApp,
    prepareWithValues: true,
    ...SHARED,
  },

  // ── Workers ──
  // A duty is no organization's (RFC #398 § 4.1), so both bind nothing and
  // name the duty by its job; a super admin alone is offered them, as
  // fn_worker_pause and fn_worker_resume allow no one else a duty. Confirm:
  // a paused duty stops keeping its bound until it resumes or its pause
  // ends; nothing is deleted, so a write. "Safe": pausing a duty already
  // paused, or resuming one that is not, changes nothing and writes no
  // event (20261209100000 header item 4), as repeat/organization-directory.ts
  // sends them to show. If either function comes to move an active
  // pause's end, revisit "safe".
  {
    id: PAUSE_WORKER_ACTION,
    title: "Pause worker",
    target: WORKER_KIND,
    input: PauseWorkerBody,
    inputVersion: PAUSE_WORKER_BODY_VERSION,
    method: "POST",
    path: "/api/mgm/workers/pause",
    bind: {},
    installation: "only",
    risk: "write",
    confirm: "confirm",
    repeat: "safe",
    ...SHARED,
  },
  {
    id: RESUME_WORKER_ACTION,
    title: "Resume worker",
    target: WORKER_KIND,
    input: ResumeWorkerBody,
    inputVersion: RESUME_WORKER_BODY_VERSION,
    method: "POST",
    path: "/api/mgm/workers/resume",
    bind: {},
    installation: "only",
    risk: "write",
    confirm: "confirm",
    repeat: "safe",
    ...SHARED,
  },
];

export const ORGANIZATION_DIRECTORY_SURFACE: Contribution = {
  plugin: ORGANIZATION_DIRECTORY_PLUGIN_NAME,
  nav: [
    { id: "org.today", title: TODAY_TITLE, icon: "today", group: "operate", order: 10, view: TODAY_VIEW },
    { id: "org.plugins", title: "Plugins", icon: "plugins", group: "system", order: 10, href: "/settings/plugins", needs: [], legacy: true },
    { id: "org.users", title: "Users", icon: "users", group: "system", order: 20, href: "/settings/users", needs: [], legacy: true },
    { id: "org.profile", title: "Profile", icon: "profile", group: "system", order: 30, href: "/settings/profile", needs: [], legacy: true },
    { id: "org.connected-apps", title: "Connected apps", icon: "share", group: "system", order: 35, href: "/settings/connected-apps", needs: [], legacy: true },
    {
      id: "org.organizations",
      title: "Organizations",
      icon: "organizations",
      group: "system",
      order: 40,
      audience: "super-admin",
      href: "/organizations",
      needs: [],
      legacy: true,
    },
    { id: "org.workers", title: WORKERS_TITLE, icon: "live", group: "system", order: 50, audience: "super-admin", view: WORKERS_VIEW },
  ],
  views: [
    {
      id: TODAY_VIEW,
      kind: "collection",
      path: "/",
      params: {},
      // No `agent`: an assistant reads signals through their own route
      // when it comes (#133), not through the home page.
      // Reads nothing itself; the host collects the signals with the
      // person's own session, running each watcher only while its plugin is
      // on. The organization directory is core, so Today itself is never off.
      cost: "db",
      takesSignals: true,
      declares: { keys: TODAY_KEYS },
      examples: TODAY_EXAMPLES,
      load: loadToday,
    },
    {
      id: WORKERS_VIEW,
      kind: "collection",
      path: WORKERS_PATH,
      params: {},
      // The installation's, for a super admin: its loader refuses anyone
      // else (./surface/workers.ts). No `agent`: an installation view has no
      // organization whose assistant gate could be asked.
      scope: "installation",
      cost: "db",
      declares: { keys: WORKERS_KEYS },
      examples: WORKERS_EXAMPLES,
      load: loadWorkers,
    },
  ],
  actions: ACTIONS,
  entities: [
    { kind: USER_KIND, organizationOf: userOrganization, heldByInstallation: userInInstallation },
    { kind: WORKER_KIND, organizationOf: workerOrganization, heldByInstallation: workerInInstallation },
  ],
};
