/**
 * The twice-sent test's harness (../repeat.db.test.ts): what a case is, how
 * it is sent to its route, and the snapshot that shows whether a send wrote.
 *
 * Each plugin with "safe" actions has a case module beside this file
 * (./billing.ts, ./payments.ts, ./community-management.ts, ./metering.ts,
 * ./organization-directory.ts, ./erpnext.ts and the rest). A module seeds its own organization under
 * its own UUID prefix and lists one or more cases for each of its "safe"
 * actions. A case names no route: it is sent to the handler its action's own
 * method and path name (handlerFor). A plugin that contributes its first
 * "safe" action adds a module, and the test lists it.
 */
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { vi } from "vitest";
import type { MailTransport } from "@/lib/email/types";
import type { Id } from "@/lib/gui/contract";
import type { ActionDef } from "@/lib/gui/surface";
import type { MgmRuntime } from "@/lib/runtime/root";
import { serviceClient, type TestUser } from "@/lib/supabase/__tests__/rls.helpers";
import { MICROGRID_PUBLIC_COLUMNS } from "@/lib/types/microgrid-columns";
import { appRows } from "./connected-apps";
import { monitoringRows } from "./monitoring-rows";
import { notifyingRows } from "./notifying-rows";

/**
 * A route handler as Next.js calls it. Its params are typed `never` so that
 * every route's own params type fits; send() passes the case's params, which
 * the cases test checks against the action's bind.path.
 */
export type Handler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;

/**
 * The handler Next.js calls for the action: the export named by its method in
 * src/app<path>/route.ts, imported by that path, so no list kept by hand can
 * send a case to another route. That file is where App Router serves the
 * path from while no route group or rewrite sits under src/app/api, as
 * gui-surface.test.ts also assumes when it holds each action to its route
 * file; if one comes to, revisit both. Throws when there is no such file,
 * and answers null when it has no such export.
 */
export async function handlerFor(def: Pick<ActionDef, "method" | "path">): Promise<Handler | null> {
  const specifier = `@/app${def.path}/route`;
  const route = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
  const handler = route[def.method];
  return typeof handler === "function" ? (handler as Handler) : null;
}

/**
 * The send of every mail transport the runtime creates while the test runs:
 * stubMailTransports() makes runtime.mailTransports.create answer a
 * transport with this send, which accepts every message and contacts
 * nothing. The test clears its calls before each send of a case and
 * compares their number with the case's `emails`, so a send that emails
 * someone it should not fails its case even when the rows match. Every
 * route that mails goes through runtime.mailTransports (sendNotice, the
 * sender's test email); if one comes to build a transport another way,
 * revisit.
 */
export const mailSend = vi.fn<MailTransport["send"]>(async () => ({ ok: true as const, messageId: "<repeat@test.local>" }));

/**
 * Replaces runtime.mailTransports.create, for every module's routes alike,
 * with one that answers a transport sending through mailSend. Answers the
 * function that puts the registry's own create back.
 */
export function stubMailTransports(runtime: MgmRuntime): () => void {
  const spy = vi.spyOn(runtime.mailTransports, "create").mockReturnValue({ send: mailSend });
  return () => spy.mockRestore();
}

/** Who sends a case: the person the action is offered to. */
export type Caller = "manager" | "superAdmin";

export interface Case {
  /** Names the case when an action has several. */
  label?: string;
  as: Caller;
  /** The action's path segments, named as its bind.path names them. */
  params: Readonly<Record<string, string>>;
  /** The body, built once just before the first send and sent unchanged both times. */
  body: (caller: TestUser) => unknown;
  /**
   * For an action that declares a file (ADR-006 decision 12): the file,
   * built once and sent both times as multipart/form-data in the declared
   * field, alone, as the host's invoke sends it; the body is then only
   * checked against the action's input, not sent.
   */
  file?: () => File;
  /** The status the first send answers; it must also change the snapshot, beyond the columns in `ignore`. */
  first: number;
  /** Fields the first send's JSON answer must hold, for a case whose first answer says more than its status. */
  firstAnswer?: Readonly<Record<string, unknown>>;
  /** The status the second, identical send answers; it must leave the snapshot as the first left it. */
  second: number;
  /**
   * How many emails each send causes, the first's and then the second's,
   * counted as calls of mailSend. A case that gives none expects no email
   * from either send.
   */
  emails?: readonly [first: number, second: number];
  /**
   * Columns of single rows that this case's second send may rewrite with a
   * new value of the same meaning, each with why that is not a change.
   * Removed from that row alone in each snapshot before they are compared,
   * so the same column of every other row is still compared. Each must name
   * a column of a row the snapshot reads, or the case fails.
   */
  ignore?: readonly Ignored[];
}

/** One column of one row that a case's second send may move. */
export interface Ignored {
  /** As "table.column". */
  column: string;
  /** The row, by every column of its table's primary key (KEYS below), as strings. */
  row: Readonly<Record<string, string>>;
  /** Why a new value there is not a change. */
  reason: string;
}

export interface Fixture {
  /** The organization whose rows the snapshot reads. */
  orgId: string;
  /**
   * Other organizations whose rows the snapshot also reads, for a case that
   * acts on a whole organization other than `orgId`, such as deleting one.
   */
  otherOrgIds?: readonly string[];
  /** The people the module's cases are sent as. */
  users: Readonly<Partial<Record<Caller, TestUser>>>;
  /**
   * People whose connected apps the snapshot also reads (their consents,
   * sessions and approval records, ./connected-apps.ts), for a case that
   * ends one. Read as the database owner, so only for the people named.
   */
  appUsers?: readonly string[];
  /**
   * The address of every person the module seeds and of every address its
   * cases invite or give access to, whose account (only what a route can
   * change), profile and staff history the snapshot reads, whatever role
   * rows they hold or have lost. A module that seeds another person, or a
   * case that names another address, adds it here.
   */
  people: readonly string[];
  /**
   * Workers whose rows and events the snapshot also reads (mgm_workers,
   * mgm_worker_events), for a case that pauses or resumes one, by id.
   */
  workers?: readonly string[];
}

export interface CaseModule {
  /** The cases of each "safe" action of the module's plugin. */
  cases: Readonly<Partial<Record<Id, readonly Case[]>>>;
  /** Removes what seed wrote, and what an earlier run left; safe to call twice. */
  cleanup(runtime: MgmRuntime): Promise<void>;
  seed(runtime: MgmRuntime): Promise<Fixture>;
}

/** The action's path with its segments filled. */
export function fillPath(path: string, params: Readonly<Record<string, string>>): string {
  return path.replace(/\[([^\]]+)\]/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`[repeat] no value for [${name}] in ${path}`);
    return encodeURIComponent(value);
  });
}

/**
 * Sends `body` to the action's route as Next.js would route it, and reads the
 * answer. An action that declares a file is sent `file` alone, as
 * multipart/form-data in its declared field.
 */
export async function send(
  handler: Handler,
  def: Pick<ActionDef, "method" | "path" | "file">,
  params: Readonly<Record<string, string>>,
  body: unknown,
  file?: File,
): Promise<{ status: number; text: string }> {
  const url = `http://localhost${fillPath(def.path, params)}`;
  let request: NextRequest;
  if (def.file) {
    if (!file) throw new Error(`[repeat] ${def.path} takes a file, and the case gives none`);
    const form = new FormData();
    form.append(def.file.field, file);
    request = new NextRequest(url, { method: def.method, headers: { "accept-language": "en" }, body: form });
  } else {
    request = new NextRequest(url, {
      method: def.method,
      headers: { "content-type": "application/json", "accept-language": "en" },
      body: JSON.stringify(body),
    });
  }
  const res = await handler(request, { params: Promise.resolve({ ...params }) as Promise<never> });
  return { status: res.status, text: await res.text() };
}

type Row = Record<string, unknown>;
/** Full rows of each table, sorted by primary key. */
export type Snapshot = Record<string, Row[]>;

/** Each table the snapshot reads, with its primary key. */
const KEYS: Readonly<Record<string, readonly string[]>> = {
  organizations: ["id"],
  mgm_plugins: ["id"],
  mgm_plugin_audit_log: ["id"],
  organization_email_senders: ["org_id"],
  user_profiles: ["user_id"],
  staff_access_accounts: ["user_id"],
  // Not served by the database API: the accounts of a fixture's people,
  // read through Supabase Auth's admin API (accounts below).
  "auth.users": ["id"],
  communities: ["id"],
  microgrids: ["id"],
  tenants: ["id"],
  tenant_devices: ["id"],
  user_roles: ["id"],
  billing_periods: ["id"],
  rate_schedules: ["id"],
  grid_tariffs: ["id"],
  microgrid_savings_settings: ["microgrid_id"],
  billing_line_items: ["id"],
  billing_audit_log: ["id"],
  payment_events: ["id"],
  payment_attempts: ["id"],
  payment_receipts: ["id"],
  payment_notifications: ["id"],
  payment_merchant_accounts: ["id"],
  payment_merchant_versions: ["account_id", "version"],
  community_payment_overrides: ["id"],
  edges: ["id"],
  devices: ["id"],
  meter_readings: ["id"],
  operations: ["id"],
  operation_evidence: ["id"],
  operation_agent_runs: ["id"],
  // Not served to the service role: read as the database owner for the
  // snapshot's organizations (notifyingRows in ./notifying-rows.ts).
  notifying_subscriptions: ["id"],
  // Not served to the service role: read as the database owner for the
  // snapshot's microgrids (monitoringRows in ./monitoring-rows.ts).
  monitoring_rules: ["id"],
  mgm_workers: ["id"],
  mgm_worker_events: ["id"],
  // ERPNext's connection (never its secret, which no API role reads), its
  // account mapping and the mapping's history: the plugin's routes write
  // them, only through database functions (20261214100000, 20261214120000).
  erpnext_connections: ["org_id"],
  erpnext_mappings: ["org_id"],
  erpnext_mapping_cost_centers: ["org_id", "microgrid_id"],
  erpnext_mapping_tier_items: ["org_id", "tier"],
  erpnext_mapping_history: ["id"],
  // Its postings: no API role writes them; the retry moves one back to the job (20261215110000).
  erpnext_postings: ["id"],
  // Site checks' checklists, runs, results, their changes and photos: the
  // plugin's routes write them, only through database functions
  // (20261221100000, 20261221110000).
  check_lists: ["id"],
  check_list_versions: ["id"],
  check_lines: ["id"],
  check_runs: ["id"],
  check_results: ["id"],
  check_result_changes: ["id"],
  check_photos: ["id"],
  // Not served by the database API: read as the database owner for a
  // fixture's appUsers (appRows in ./connected-apps.ts).
  "auth.oauth_consents": ["id"],
  "auth.sessions": ["id"],
  mgm_client_approvals: ["id"],
  // Not a table: the objects of the invoice-logos bucket under each
  // community's folder, read through the Storage API (logoObjects).
  "storage.invoice-logos": ["name"],
};

/**
 * The columns read of each table: every column, but for microgrids only
 * MICROGRID_PUBLIC_COLUMNS, which leaves out the stored credentials. No
 * action's route writes a credential column (they are service-role writes,
 * fn_microgrids_guard_ems_config); if one comes to, read those too.
 */
const COLUMNS: Readonly<Record<string, string>> = { microgrids: MICROGRID_PUBLIC_COLUMNS };

/**
 * Stored secrets in tables read whole, each value replaced by a fingerprint
 * (the start of its SHA-256), so a send that rewrites one still changes the
 * snapshot and a failing case's diff prints no secret. Today those are
 * communities.payment_provider_secret_encrypted, the retired community-level
 * Pesapal secret, organization_email_senders.password_encrypted, the
 * organization's mail server password, payment_merchant_accounts.secret_encrypted,
 * a merchant account's Pesapal secret, and payment_merchant_versions.configuration,
 * each saved version of an account, secret included (fn_payment_snapshot_account
 * stores the whole row); no other table read here stores one. If a table
 * read here gains a secret column, add it.
 */
const SECRETS: Readonly<Record<string, readonly string[]>> = {
  communities: ["payment_provider_secret_encrypted"],
  organization_email_senders: ["password_encrypted"],
  payment_merchant_accounts: ["secret_encrypted"],
  payment_merchant_versions: ["configuration"],
};

/** A JSON value (a version's configuration) is fingerprinted whole, as its JSON text. */
const fingerprint = (value: unknown) =>
  value === null || value === undefined
    ? value
    : `sha256:${createHash("sha256").update(typeof value === "object" ? JSON.stringify(value) : String(value)).digest("hex").slice(0, 16)}`;

async function rows(
  svc: SupabaseClient,
  table: string,
  where: [column: string, values: readonly string[]][],
): Promise<Row[]> {
  const found = new Map<string, Row>();
  for (const [column, values] of where) {
    if (values.length === 0) continue;
    const columns: string = COLUMNS[table] ?? "*";
    const { data, error } = await svc.from(table).select(columns).in(column, [...values]);
    if (error) throw new Error(`[repeat] ${table}: ${error.message}`);
    for (const read of (data ?? []) as unknown as Row[]) {
      const row = { ...read };
      for (const column of SECRETS[table] ?? []) if (Object.hasOwn(row, column)) row[column] = fingerprint(row[column]);
      found.set(JSON.stringify(KEYS[table].map((k) => row[k])), row);
    }
  }
  return [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
}

/**
 * Every row of the organizations' in each table an organization directory,
 * community management, billing, payments, metering or operations write route reaches,
 * read with the service role: the organizations themselves, their plugin
 * states and plugin audit log, their mail senders, their communities,
 * microgrids, tenants, edges and devices, the meter links of their tenants
 * and of their devices, the role rows scoped to them or to their tenants, the
 * profiles of the people holding those rows, their devices' readings,
 * their billing and payments rows, merchant accounts, their saved versions
 * and the communities' choices of account included, their communities'
 * stored invoice logos, and their microgrids' investigations and the
 * evidence they hold, their notice subscriptions and their microgrids'
 * monitoring rules, their ERPNext connection, account mapping and postings; the
 * accounts, profiles and staff history of the fixture's `people`, whatever
 * rows they hold; and the connected apps of
 * the fixture's `appUsers` (their consents, sessions and approval
 * records); and the fixture's `workers` and their events. A new "safe" action
 * whose route writes another table adds that table here, or the test cannot
 * see its writes.
 */
export async function snapshot(
  orgIds: readonly string[],
  appUsers: readonly string[] = [],
  people: readonly string[] = [],
  workers: readonly string[] = [],
): Promise<Snapshot> {
  const svc = await serviceClient();
  const ids = (list: Row[], column = "id") => list.map((r) => String(r[column]));
  const out: Snapshot = {};
  out.organizations = await rows(svc, "organizations", [["id", orgIds]]);
  for (const table of ["mgm_plugins", "mgm_plugin_audit_log", "organization_email_senders"]) {
    out[table] = await rows(svc, table, [["org_id", orgIds]]);
  }
  out.communities = await rows(svc, "communities", [["org_id", orgIds]]);
  out.microgrids = await rows(svc, "microgrids", [["community_id", ids(out.communities)]]);
  const mg = ids(out.microgrids);
  out.tenants = await rows(svc, "tenants", [["microgrid_id", mg]]);
  out.edges = await rows(svc, "edges", [["microgrid_id", mg]]);
  out.devices = await rows(svc, "devices", [["edge_id", ids(out.edges)]]);
  // One read of the meter links, by tenant (community management writes
  // them from a tenant) and by device (metering's writes reach them from a
  // device), each link once: a second read would replace the first.
  out.tenant_devices = await rows(svc, "tenant_devices", [
    ["tenant_id", ids(out.tenants)],
    ["device_id", ids(out.devices)],
  ]);
  out.user_roles = await rows(svc, "user_roles", [["scope_id", [...orgIds, ...ids(out.tenants)]]]);
  out["auth.users"] = await accounts(svc, people);
  const persons = ids(out["auth.users"]);
  // The profiles of the people and of whoever holds those role rows.
  out.user_profiles = await rows(svc, "user_profiles", [["user_id", [...new Set([...ids(out.user_roles, "user_id"), ...persons])]]]);
  out.staff_access_accounts = await rows(svc, "staff_access_accounts", [["user_id", persons]]);
  for (const table of ["billing_periods", "rate_schedules", "grid_tariffs", "microgrid_savings_settings"]) {
    out[table] = await rows(svc, table, [["microgrid_id", mg]]);
  }
  const periods = ids(out.billing_periods);
  out.billing_line_items = await rows(svc, "billing_line_items", [["billing_period_id", periods]]);
  out.billing_audit_log = await rows(svc, "billing_audit_log", [["billing_period_id", periods], ["org_id", orgIds]]);
  out.payment_events = await rows(svc, "payment_events", [["line_item_id", ids(out.billing_line_items)]]);
  for (const table of [
    "payment_attempts",
    "payment_receipts",
    "payment_notifications",
    "payment_merchant_accounts",
    "payment_merchant_versions",
    "community_payment_overrides",
  ]) {
    out[table] = await rows(svc, table, [["org_id", orgIds]]);
  }
  out.meter_readings = await rows(svc, "meter_readings", [["device_id", ids(out.devices)]]);
  // The investigations of the microgrids, what they captured and their assisted runs: the
  // operations plugin's routes write them, and only through database
  // functions (the service role holds no write on any of the three tables).
  out.operations = await rows(svc, "operations", [["microgrid_id", mg]]);
  out.operation_evidence = await rows(svc, "operation_evidence", [["operation_id", ids(out.operations)]]);
  out.operation_agent_runs = await rows(svc, "operation_agent_runs", [["operation_id", ids(out.operations)]]);
  out["storage.invoice-logos"] = await logoObjects(svc, ids(out.communities));
  // The microgrids' monitoring rules: Monitoring's route writes them, only through a database function.
  Object.assign(out, monitoringRows(mg));
  // The workers a case pauses or resumes, and their events: the routes write
  // both through definer functions (the service role reads them).
  out.mgm_workers = await rows(svc, "mgm_workers", [["id", workers]]);
  out.mgm_worker_events = await rows(svc, "mgm_worker_events", [["worker_id", workers]]);
  // The organizations' notice subscriptions: Notifying's routes write them, only through database functions.
  Object.assign(out, notifyingRows(orgIds));
  // ERPNext's connection, mapping, the mapping's history and the postings:
  // its routes write them, only through database functions (the service role
  // reads all six).
  for (const table of [
    "erpnext_connections",
    "erpnext_mappings",
    "erpnext_mapping_cost_centers",
    "erpnext_mapping_tier_items",
    "erpnext_mapping_history",
    "erpnext_postings",
  ]) {
    out[table] = await rows(svc, table, [["org_id", orgIds]]);
  }
  // Site checks' rows: its routes write them, only through database functions (the service role reads all seven).
  for (const table of ["check_lists", "check_list_versions", "check_lines", "check_runs", "check_results", "check_result_changes", "check_photos"]) {
    out[table] = await rows(svc, table, [["org_id", orgIds]]);
  }
  Object.assign(out, appRows(appUsers));
  return out;
}

/** listUsers' largest page. */
const USERS_PER_PAGE = 1000;

/**
 * The accounts whose address is one of `emails` (compared lowercased),
 * read through Supabase Auth's admin API as the routes find them
 * (src/lib/auth/find-account.ts). Of each, only what a route can change
 * through that API: its address, confirmation, invitation, ban, deletion
 * and metadata, and the time Auth stamps on a change to any of them; the
 * address and the metadata are fingerprinted as SECRETS are, so a failing
 * case's diff prints neither. An account whose address a send changed
 * drops out, which changes the snapshot too. If a route comes to change
 * another of an account's fields, add it.
 */
async function accounts(svc: SupabaseClient, emails: readonly string[]): Promise<Row[]> {
  if (emails.length === 0) return [];
  const wanted = new Set(emails.map((e) => e.toLowerCase()));
  const found: User[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error) throw new Error(`[repeat] auth.users: ${error.message}`);
    found.push(...data.users.filter((u) => u.email && wanted.has(u.email.toLowerCase())));
    if (data.users.length < USERS_PER_PAGE) break;
  }
  return found
    .map((u) => ({
      id: u.id,
      email: fingerprint(u.email),
      email_confirmed_at: u.email_confirmed_at ?? null,
      confirmation_sent_at: u.confirmation_sent_at ?? null,
      invited_at: u.invited_at ?? null,
      banned_until: u.banned_until ?? null,
      deleted_at: u.deleted_at ?? null,
      updated_at: u.updated_at ?? null,
      user_metadata: fingerprint(u.user_metadata),
      app_metadata: fingerprint(u.app_metadata),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The invoice-logos bucket's objects in each community's folder, where the
 * invoice logo upload stores them (POST /api/communities/[id]/invoice-logo):
 * each object's full name, id, times, size and ETag, so a second upload that
 * stored or rewrote an object changes the snapshot. last_accessed_at is left
 * out, since reading an object moves it. If the route comes to store
 * anywhere else, read that too.
 */
async function logoObjects(svc: SupabaseClient, communityIds: readonly string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (const community of communityIds) {
    const { data, error } = await svc.storage.from("invoice-logos").list(community, { limit: 1000 });
    if (error) throw new Error(`[repeat] invoice-logos ${community}: ${error.message}`);
    for (const o of data ?? []) {
      const meta = (o.metadata ?? {}) as Record<string, unknown>;
      out.push({ name: `${community}/${o.name}`, id: o.id, created_at: o.created_at, updated_at: o.updated_at, size: meta.size, eTag: meta.eTag });
    }
  }
  return out.sort((a, b) => (String(a.name) < String(b.name) ? -1 : 1));
}

/** Whether `row` of `table` is the one `key` names by its table's whole primary key. */
function isRow(table: string, row: Row, key: Readonly<Record<string, string>>): boolean {
  const primary = KEYS[table] ?? [];
  return (
    primary.length > 0 &&
    primary.length === Object.keys(key).length &&
    primary.every((k) => Object.hasOwn(key, k) && String(row[k]) === key[k])
  );
}

const split = (column: string) => column.split(".") as [table: string, column: string];

/** The snapshot without each listed column, in its own row only. */
export function without(s: Snapshot, ignore: readonly Ignored[] = []): Snapshot {
  return Object.fromEntries(
    Object.entries(s).map(([table, list]) => {
      const mine = ignore.filter((i) => split(i.column)[0] === table);
      if (mine.length === 0) return [table, list];
      return [
        table,
        list.map((row) => {
          const columns = mine.filter((i) => isRow(table, row, i.row)).map((i) => split(i.column)[1]);
          return columns.length ? Object.fromEntries(Object.entries(row).filter(([c]) => !columns.includes(c))) : row;
        }),
      ];
    }),
  );
}

/** The listed columns that no row of the snapshot has, in the row named. */
export function absentIgnores(s: Snapshot, ignore: readonly Ignored[] = []): string[] {
  return ignore
    .filter((i) => {
      const [table, column] = split(i.column);
      return !(s[table] ?? []).some((row) => isRow(table, row, i.row) && Object.hasOwn(row, column));
    })
    .map((i) => `${i.column} of ${JSON.stringify(i.row)}`);
}
