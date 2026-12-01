/**
 * The read commands (RFC #259 § 4; #298): `places`, `view`, `actions`,
 * `signals`, `search` and `open`. Each reads one of the GUI host's routes
 * (src/app/api/gui/) as the signed-in person, with the operator token from
 * the token file, and returns what it got; cli.ts and reads-text.ts print
 * it. They hold no domain logic: what an organization, view or action is
 * comes from the installation at run time, so a newly described action needs
 * no new mgm.
 *
 * Which organization: a bearer request carries no organization cookie, so
 * without `--org` the host answers for the person's first organization
 * (pickOrganization in src/lib/gui/host/server/organization.ts; if the host
 * comes to take another hint from a bearer request, revisit this). mgm
 * remembers no last-used organization: it would be a second, silent hint
 * beside the host's own choice, and a script would answer differently after
 * an unrelated command. Every command that takes an organization takes
 * `--org <id>`, and each says which organization its answer is for.
 */
import type {
  ActionCatalog,
  CatalogEntry,
  EntityHit,
  Manifest,
  OrgManifest,
  Signals,
  ViewModel,
} from "../../../src/lib/gui/contract.ts";
import { type Deps, installationFor, knownInstallation } from "./commands.ts";
import { CliError, Unreachable } from "./errors.ts";
import { send } from "./http.ts";
import { CLI_CONTRACT, contractNote } from "./identity.ts";
import { freshTokenFile, loginCommand } from "./session.ts";
import { type ClientKind, type TokenFile, assertSupportedPlatform } from "./store.ts";

const MANIFEST = "/api/gui/manifest";
const VIEW = "/api/gui/view";
export const CATALOG = "/api/gui/catalog";
const SIGNALS = "/api/gui/signals";
const SEARCH = "/api/gui/search";

/**
 * A refusal from one of the host's routes. `hostCode` is the route's `code`
 * when it gave one: the host's own refusals and middleware's carry one, but
 * a route may answer `{ error }` alone, and a path the installation's
 * release does not include is a plain-text 404, so nothing here depends on
 * a code being there.
 */
export class HostRefused extends CliError {
  readonly status: number;
  readonly hostCode: string | null;
  /** True when the answer was not JSON: the plain-text 404 of a path the installation's release does not include. */
  readonly plainText: boolean;

  constructor(status: number, hostCode: string | null, message: string, plainText = false) {
    super(hostCode ?? "refused", message);
    this.name = "HostRefused";
    this.status = status;
    this.hostCode = hostCode;
    this.plainText = plainText;
  }
}

/** What every read command answers besides its own data. */
export type ReadBase = {
  installation: string;
  /** The organization the answer is for, as the installation named it; null when it is about none. */
  org: { id: string; name: string | null } | null;
  /** This mgm's contract version and the installation's, when its answers carried one. */
  contract: { cli: string; installation: string | null };
  /**
   * Set when the two contracts differ (contractNote, the check whoami
   * makes), or when the installation's version could not be read, so that
   * silence always means the versions match.
   */
  contract_note: string | null;
};

export type Pair = [string, string];

function usage(message: string): CliError {
  return new CliError("usage", message, 2);
}

/**
 * The refusal `res` carries, in words a person can act on. A 5xx whose body
 * is a refusal in MGM's own words (`{ error, code }` with both strings, such
 * as the host's `gui_unavailable`) is a HostRefused too: the installation
 * answered, so the connection is not in question. Any other 5xx, such as a
 * proxy's page or a platform's JSON without a `code`, is Unreachable, as
 * send() would make it. MGM's 5xx refusals all carry a code (HOST_CODES in
 * src/lib/gui/host/server/error-codes.ts, apiRefusal in src/middleware.ts);
 * if one comes to answer without, it is shown as not answering.
 */
export async function refusalOf(res: Response, installation: string, route: string, kind: ClientKind): Promise<HostRefused | Unreachable> {
  const text = await res.text().catch(() => "");
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const fields = body as Record<string, unknown>;
    const said = [fields.error, fields.message].find((v): v is string => typeof v === "string" && v !== "");
    const code = typeof fields.code === "string" && fields.code !== "" ? fields.code : null;
    const mgmOwn = code !== null && typeof fields.error === "string" && fields.error !== "";
    if (res.status >= 500 && !mgmOwn) {
      const shown = said?.trim().slice(0, 300);
      return new Unreachable(`${installation} answered ${res.status}${shown ? `: ${shown}` : ""}`, res.status);
    }
    let message = said ?? `${installation} refused ${route} (${res.status}).`;
    if (res.status === 401) {
      const whose = kind === "agent" ? "the assistant bridge's" : "this terminal's";
      message = `${message.replace(/\.?$/, ".")} ${installation} did not accept ${whose} sign-in. If it has ended, run: ${loginCommand(installation, kind)}`;
    }
    return new HostRefused(res.status, code, message);
  }
  const said = text.trim().slice(0, 300);
  if (res.status >= 500) return new Unreachable(`${installation} answered ${res.status}${said ? `: ${said}` : ""}`, res.status);
  if (res.status === 404) {
    return new HostRefused(
      404,
      null,
      `${installation} does not answer ${route} (404${said ? `: ${said}` : ""}). Its MGM release may not include the command line yet; ask its operator to upgrade.`,
      true,
    );
  }
  return new HostRefused(res.status, null, `${installation} refused ${route} (${res.status}${said ? `: ${said}` : ""}).`);
}

/**
 * GETs one of the host's routes with the token file's access token. The
 * address is built on the file's own installation and checked to stay
 * there, so the token goes nowhere else. Anything but a 200 is a
 * HostRefused, or Unreachable when there was no answer or a 5xx that is
 * not MGM's own refusal (refusalOf).
 */
/** The longest answer mgm reads; the host's answers are far smaller. */
const MAX_ANSWER_CHARS = 5_000_000;

export async function hostGet(deps: Deps, file: TokenFile, route: string, params: Pair[]): Promise<unknown> {
  const url = new URL(route, file.installation);
  for (const [key, value] of params) url.searchParams.append(key, value);
  if (url.origin !== file.installation) throw new CliError("bad_token_file", `mgm will not send this terminal's token to ${url.origin}.`);
  const res = await send(
    deps.fetch,
    url.toString(),
    { headers: { authorization: `Bearer ${file.access_token}`, accept: "application/json" } },
    { serverErrors: "return" },
  );
  if (res.status !== 200) throw await refusalOf(res, file.installation, route, file.kind);
  const text = await res.text();
  if (text.length > MAX_ANSWER_CHARS) {
    throw new CliError("bad_answer", `${file.installation} answered ${route} with more than mgm reads (${MAX_ANSWER_CHARS} characters).`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError("bad_answer", `${file.installation} answered ${route} with something mgm cannot read.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An answer mgm cannot read, with the contract note when the installation's version is known to differ. */
function badAnswer(installation: string, route: string, contract: unknown): CliError {
  const note = typeof contract === "string" ? contractNote(contract) : null;
  return new CliError("bad_answer", `${installation} answered ${route} with something mgm cannot read.${note ? ` ${note}` : ""}`);
}

/**
 * `body` when it is an object whose `type` is `type` and whose fields this
 * file reads have the shape `fits` checks; else bad_answer, with the note
 * for `contract` (the answer's own `contract` when not given). The text
 * formatters in reads-text.ts read further fields, and cli.ts guards them.
 */
function typed<T>(
  body: unknown,
  type: string,
  installation: string,
  route: string,
  fits: (body: Record<string, unknown>) => boolean,
  contract?: string | null,
): T {
  const version = contract === undefined && isRecord(body) ? body.contract : contract;
  if (isRecord(body) && body.type === type && fits(body)) return body as T;
  throw badAnswer(installation, route, version);
}

const stringOrNull = (value: unknown) => value === null || typeof value === "string";

/** A manifest's `org.id` and `orgs[].id`, which orgNamed, places and search read. */
function manifestFits(body: Record<string, unknown>): boolean {
  return (
    isRecord(body.org) &&
    typeof body.org.id === "string" &&
    Array.isArray(body.orgs) &&
    body.orgs.every((o) => isRecord(o) && typeof o.id === "string")
  );
}

function readManifest(body: unknown, installation: string): Manifest {
  return typed<Manifest>(body, "manifest", installation, MANIFEST, manifestFits);
}

/**
 * The token file for the installation `url` names (or the current one),
 * with an access token good for a minute, refreshed under the file's lock
 * when it is not (freshTokenFile). A file that names another installation
 * is refused before any refresh, so its tokens are sent nowhere, as logout
 * refuses it; it is checked again after a refresh, which reads the file
 * anew under the lock. With `discover: false` (installationFor) it sends
 * nothing to find the file.
 */
export async function signedInFile(
  deps: Deps,
  url: string | undefined,
  kind: ClientKind = "operator",
  options: { discover?: boolean } = {},
): Promise<TokenFile> {
  assertSupportedPlatform(deps.platform);
  const { installation, path } = await installationFor(deps, url, kind, options);
  const refuse = (other: string) =>
    new CliError(
      "bad_token_file",
      `${path} holds a sign-in to ${other}, not ${installation}, so mgm will not send its token. Delete the file and run: ${loginCommand(installation, kind)}`,
    );
  const stored = await deps.store.readToken(path);
  if (stored && stored.installation !== installation) throw refuse(stored.installation);
  const file = await freshTokenFile(deps, path, installation, kind);
  if (file.installation !== installation) throw refuse(file.installation);
  return file;
}

/**
 * The person's manifest, read first by the commands whose own answer does
 * not carry the contract version or the organization's name, or null when
 * the installation's release does not answer it (a 404). Any other refusal
 * is the command's: the next request would get it too.
 */
async function orientation(deps: Deps, file: TokenFile): Promise<Manifest | null> {
  try {
    return readManifest(await hostGet(deps, file, MANIFEST, []), file.installation);
  } catch (error) {
    // Only the plain-text 404 of a path the release does not include means
    // "no manifest here"; a JSON 404 is the host's own refusal and is shown.
    if (error instanceof HostRefused && error.status === 404 && error.plainText) return null;
    throw error;
  }
}

/** The organization `id`, named from the manifest's switcher when it lists it. */
function orgNamed(manifest: Manifest | null, id: string | null): ReadBase["org"] {
  if (id === null) return null;
  const name = manifest?.org.id === id ? manifest.org.name : (manifest?.orgs.find((o) => o.id === id)?.name ?? null);
  return { id, name };
}

function contractOf(installation: string | null): Pick<ReadBase, "contract" | "contract_note"> {
  return { contract: { cli: CLI_CONTRACT, installation }, contract_note: contractNote(installation) };
}

/**
 * The contract of a command that takes the version from the manifest
 * (`view`, `signals`). Without a manifest (a release before the CLI's,
 * #300) the version is unknown, and the note says so rather than say
 * nothing, which would read as the versions matching.
 */
function contractFromManifest(manifest: Manifest | null, installation: string): Pick<ReadBase, "contract" | "contract_note"> {
  if (manifest !== null) return contractOf(manifest.contract);
  return {
    contract: { cli: CLI_CONTRACT, installation: null },
    contract_note: `mgm could not check the installation's GUI contract version: ${installation} does not answer ${MANIFEST}. This mgm speaks ${CLI_CONTRACT}; if the installation answers oddly, install the mgm from its release.`,
  };
}

export function orgLabel(org: ReadBase["org"]): string {
  if (org === null) return "no organization";
  return org.name ? `${org.name} (${org.id})` : org.id;
}

/**
 * The host answers for another organization than the one `--org` asked for
 * when the person cannot see it: the manifest, signals, search and a view
 * whose path names no organization fall back to the person's first, and a
 * view's own records outrank `?org=` (readManifestQuery and dispatchView in
 * src/lib/gui/host/server/). The answer is then refused rather than shown
 * as the one asked for. If those routes come to refuse an unseen `org`, as
 * the catalog does, this check only stops being reached.
 */
function orgMismatch(asked: string, answered: ReadBase["org"], what: string): CliError {
  return new CliError(
    "org_mismatch",
    `You asked for organization ${asked}, but ${orgLabel(answered)} answered, so its ${what} not shown. You may not see ${asked}, or it does not exist; mgm places lists the organizations you can see.`,
  );
}

/**
 * A tenant-only person's manifest: they see no organization, only their own
 * units, and its switcher is empty (buildTenantManifestModel in
 * src/lib/gui/host/shared/manifest-model.ts; a staff manifest always lists
 * at least its own organization). If a staff manifest can ever come with an
 * empty switcher, or the tenant manifest gains one, revisit this.
 */
export function isTenantManifest(manifest: Manifest): boolean {
  return manifest.orgs.length === 0;
}

/** Refuses --org (or --entity) for a tenant-only person, before anything is asked with it. */
function refuseOrgForTenant(asked: string | undefined, manifest: Manifest | null, option = "--org"): void {
  if (asked !== undefined && manifest !== null && isTenantManifest(manifest)) throw noOrganization(option);
}

function noOrganization(option = "--org"): CliError {
  return new CliError(
    "org_mismatch",
    `Your account reaches no organization, only your own units, so ${option} does not apply. Run the command without ${option}.`,
  );
}

/** `--org` as the host compares it (lowercased), or undefined when not given. */
function askedOrg(org: string | undefined): string | undefined {
  if (org === undefined) return undefined;
  if (org.trim() === "") throw usage("--org needs an organization id. mgm places lists the organizations you can see.");
  return org.trim().toLowerCase();
}

// ── places ──────────────────────────────────────────────────────────────────

export type PlacesAnswer = ReadBase & {
  /** True for a person whose rows are all tenant rows: `places` are then their own units. */
  tenant_only: boolean;
  /** Every organization the person can see. */
  orgs: Manifest["orgs"];
  /** The organization's communities and microgrids, or a tenant's units. */
  places: OrgManifest["places"];
};

/** `mgm places`: the person's organizations and the current one's communities and microgrids (GET /api/gui/manifest). */
export async function places(deps: Deps, o: { url?: string; org?: string }): Promise<PlacesAnswer> {
  const asked = askedOrg(o.org);
  const file = await signedInFile(deps, o.url);
  const manifest = readManifest(await hostGet(deps, file, MANIFEST, asked ? [["org", asked]] : []), file.installation);
  const tenantOnly = isTenantManifest(manifest);
  if (asked !== undefined) {
    if (tenantOnly) throw noOrganization();
    if (manifest.org.id.toLowerCase() !== asked) throw orgMismatch(asked, orgNamed(manifest, manifest.org.id), "places are");
  }
  return {
    installation: file.installation,
    org: tenantOnly ? null : orgNamed(manifest, manifest.org.id),
    ...contractOf(manifest.contract),
    tenant_only: tenantOnly,
    orgs: manifest.orgs,
    places: manifest.org.places,
  };
}

// ── view ────────────────────────────────────────────────────────────────────

export type ViewAnswer = ReadBase & { href: string; model: ViewModel };

/** True for a path on the installation: one leading "/", never "//" or "/\", which leave the site. */
export function isSitePath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}

function sitePath(value: string | undefined, command: string): string {
  if (value === undefined || value === "") throw usage(`mgm ${command} needs a link that starts with "/", such as one mgm view, search or signals printed.`);
  if (!isSitePath(value)) throw usage(`${value} is not a link on the installation: it must start with a single "/".`);
  return value;
}

/** `href` with `?org=<asked>`, refusing a link that already names another organization. */
function withOrg(href: string, asked: string): string {
  const url = new URL(href, "https://mgm.invalid");
  const own = url.searchParams.get("org");
  if (own !== null && own.toLowerCase() !== asked) throw usage(`The link names organization ${own}, and --org names ${asked}. Give one of them.`);
  url.searchParams.set("org", asked);
  return `${url.pathname}${url.search}`;
}

/**
 * `mgm view <href>`: one contributed view (GET /api/gui/view?href=). Its
 * values come formatted (`text`) and typed (`t`, `v`), so --json carries
 * both. With --org the link is given `?org=`, which only chooses among the
 * organizations the person sees and is outranked by the link's own records,
 * so the model's `org` is checked against it. A view about no organization
 * (a tenant's unit, or a staff view of none) is refused with --org, since
 * the answer could not reflect it.
 */
export async function view(deps: Deps, o: { url?: string; org?: string; href?: string }): Promise<ViewAnswer> {
  const asked = askedOrg(o.org);
  const href = asked ? withOrg(sitePath(o.href, "view"), asked) : sitePath(o.href, "view");
  const file = await signedInFile(deps, o.url);
  const manifest = await orientation(deps, file);
  refuseOrgForTenant(asked, manifest);
  const model = typed<ViewModel>(
    await hostGet(deps, file, VIEW, [["href", href]]),
    "view",
    file.installation,
    VIEW,
    (b) => stringOrNull(b.org),
    manifest?.contract ?? null,
  );
  const org = orgNamed(manifest, model.org);
  if (asked !== undefined) {
    if (model.org === null) {
      throw new CliError("org_mismatch", "This view is about no organization, so --org does not apply. Run mgm view without --org.");
    }
    if (model.org.toLowerCase() !== asked) throw orgMismatch(asked, org, "view is");
  }
  return { installation: file.installation, org, ...contractFromManifest(manifest, file.installation), href, model };
}

// ── actions ─────────────────────────────────────────────────────────────────

export type ActionsAnswer = ReadBase & { tenant_only: boolean; entities: ActionCatalog["entities"]; actions: CatalogEntry[] };

/**
 * `mgm actions`: the contributed actions in an organization, or on up to
 * four entities (GET /api/gui/catalog). It lists each, available or not,
 * and never prepares or sends one; that is `mgm do` (#299). A tenant-only
 * person gets an empty list: the views of their units offer no actions;
 * --org and --entity are refused for them, as `places` refuses --org.
 */
export async function actions(deps: Deps, o: { url?: string; org?: string; entity?: string[] }): Promise<ActionsAnswer> {
  const asked = askedOrg(o.org);
  const entities = o.entity ?? [];
  if (asked !== undefined && entities.length > 0) throw usage("Give --org or --entity, not both: the entities decide their organization.");
  for (const entity of entities) {
    if (!/^[^:]+:.+$/.test(entity)) throw usage(`--entity takes <kind>:<id>, such as microgrid:<id>; ${entity} is not one.`);
  }
  // The catalog's own bounds (buildActionCatalog): up to four, each of a different kind.
  if (entities.length > 4) throw usage("Give --entity at most four times.");
  const kinds = entities.map((e) => e.slice(0, e.indexOf(":")));
  if (new Set(kinds).size !== kinds.length) throw usage("Give each --entity a different kind.");
  const file = await signedInFile(deps, o.url);
  const manifest = await orientation(deps, file);
  refuseOrgForTenant(asked, manifest);
  refuseOrgForTenant(entities[0], manifest, "--entity");
  const params: Pair[] = asked ? [["org", asked]] : entities.map((e): Pair => ["entity", e]);
  let catalog: ActionCatalog;
  try {
    catalog = typed<ActionCatalog>(await hostGet(deps, file, CATALOG, params), "catalog", file.installation, CATALOG, (b) => stringOrNull(b.org));
  } catch (error) {
    // The catalog answers 404 for an organization or entity the person
    // cannot see, as for one that does not exist (buildActionCatalog in
    // src/lib/gui/host/server/catalog.ts); if it comes to say which, drop this.
    if (error instanceof HostRefused && error.hostCode === "gui_not_found" && params.length > 0) {
      throw new HostRefused(
        error.status,
        error.hostCode,
        `${error.message} MGM answers this for ${asked ? "an organization" : "a record"} you cannot see, as for one that does not exist.`,
      );
    }
    throw error;
  }
  const org = orgNamed(manifest, catalog.org);
  if (asked !== undefined && catalog.org?.toLowerCase() !== asked) throw orgMismatch(asked, org, "actions are");
  return {
    installation: file.installation,
    org,
    ...(typeof catalog.contract === "string" ? contractOf(catalog.contract) : contractFromManifest(manifest, file.installation)),
    tenant_only: manifest !== null && isTenantManifest(manifest),
    entities: catalog.entities,
    actions: catalog.actions,
  };
}

// ── signals ─────────────────────────────────────────────────────────────────

export type SignalsAnswer = ReadBase & { signals: Signals };

/**
 * `mgm signals`: what the organization's watchers report (GET
 * /api/gui/signals). The sources that did not answer are kept, so "nothing
 * checked" never reads as "nothing needs you". --org is refused for a
 * tenant-only person, as `places` refuses it.
 */
export async function signals(deps: Deps, o: { url?: string; org?: string }): Promise<SignalsAnswer> {
  const asked = askedOrg(o.org);
  const file = await signedInFile(deps, o.url);
  const manifest = await orientation(deps, file);
  refuseOrgForTenant(asked, manifest);
  const answer = typed<Signals>(
    await hostGet(deps, file, SIGNALS, asked ? [["org", asked]] : []),
    "signals",
    file.installation,
    SIGNALS,
    (b) => typeof b.org === "string",
    manifest?.contract ?? null,
  );
  const org = orgNamed(manifest, answer.org);
  if (asked !== undefined && answer.org.toLowerCase() !== asked) throw orgMismatch(asked, org, "signals are");
  return { installation: file.installation, org, ...contractFromManifest(manifest, file.installation), signals: answer };
}

// ── search ──────────────────────────────────────────────────────────────────

export type SearchAnswer = ReadBase & { query: string; prefix: "@" | "#"; hits: EntityHit[] };

/**
 * `mgm search @<text>` or `mgm search '#<text>'` (GET /api/gui/search): "@"
 * finds places and people, "#" records, as on the page. A search answer
 * does not name its organization, so the manifest is read first: it says
 * which organization the search runs in (checked against --org as `places`
 * checks it), and the search is sent with that organization. A tenant-only
 * person's search goes without one, and the host's refusal is shown.
 *
 * The search route takes `org` only as a hint and falls back to the
 * person's first organization when they cannot see it (runSearch in
 * src/lib/gui/host/server/search.ts), and its answer names no
 * organization. So if the person's access changes between the two
 * requests, the first organization's hits are labelled with the one the
 * manifest named, and mgm cannot tell. If the search answer comes to name
 * its organization, or the route to refuse an unseen `org`, check that here.
 */
export async function search(deps: Deps, o: { url?: string; org?: string; query?: string }): Promise<SearchAnswer> {
  const asked = askedOrg(o.org);
  const query = (o.query ?? "").trim();
  const prefix = query[0];
  if (prefix !== "@" && prefix !== "#") {
    throw usage('Start the search with @ for places and people, or # for records, such as mgm search @kampala or mgm search "#INV-12".');
  }
  const text = query.slice(1);
  const file = await signedInFile(deps, o.url);
  let manifest: Manifest;
  try {
    manifest = readManifest(await hostGet(deps, file, MANIFEST, asked ? [["org", asked]] : []), file.installation);
  } catch (error) {
    if (error instanceof HostRefused) {
      throw new HostRefused(error.status, error.hostCode, `${error.message} mgm search reads the manifest first, to know which organization it searches.`);
    }
    throw error;
  }
  const tenantOnly = isTenantManifest(manifest);
  if (asked !== undefined) {
    if (tenantOnly) throw noOrganization();
    if (manifest.org.id.toLowerCase() !== asked) throw orgMismatch(asked, orgNamed(manifest, manifest.org.id), "search results are");
  }
  const params: Pair[] = [
    ["q", text],
    ["prefix", prefix],
  ];
  if (!tenantOnly) params.push(["org", manifest.org.id]);
  const body = await hostGet(deps, file, SEARCH, params);
  if (!Array.isArray(body)) throw new CliError("bad_answer", `${file.installation} answered ${SEARCH} with something mgm cannot read.`);
  return {
    installation: file.installation,
    org: tenantOnly ? null : orgNamed(manifest, manifest.org.id),
    ...contractOf(manifest.contract),
    query: text,
    prefix,
    hits: body as EntityHit[],
  };
}

// ── open ────────────────────────────────────────────────────────────────────

export type Opened = { installation: string; href: string; url: string; opened: boolean };

/**
 * `mgm open <href>`: the installation's full address for a link mgm printed
 * (a view's, a search hit's or a signal's href: anything that starts with
 * "/"), opened in the browser where there is one, as login opens its
 * address (browser.ts), and printed either way. `--print` only prints. It
 * sends no request at all (knownInstallation, not installationFor): the
 * browser signs in on its own.
 */
export async function open(deps: Deps, o: { url?: string; href?: string; print?: boolean }): Promise<Opened> {
  const href = sitePath(o.href, "open");
  assertSupportedPlatform(deps.platform);
  const installation = await knownInstallation(deps, o.url);
  const url = new URL(href, installation);
  if (url.origin !== installation) throw usage(`${href} is not a link on ${installation}.`);
  const opened = o.print ? false : await deps.openBrowser(url.toString());
  return { installation, href, url: url.toString(), opened };
}
