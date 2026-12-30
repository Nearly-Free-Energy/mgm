/**
 * The route lists and route-file helpers the route tests share:
 * route-surface.test.ts and described-writes.test.ts (both here), and
 * gui-surface.test.ts (src/lib/gui/__tests__).
 *
 * - The gate exemptions (UNGATED_WRITES), which plugins may hold a
 *   PaymentExemption, and the Payments capability's gating as
 *   capability-gating.test.ts classifies it. gui-surface.test.ts reads the
 *   exemptions and the gating to decide which actions and views may declare
 *   `whilePluginOff` (src/lib/gui/surface.ts).
 * - The write routes no action describes (UNDESCRIBED_WRITES), and the
 *   issues that will describe them (DESCRIBING_ISSUES).
 * - How the route files under src/app/api are found (`apiRouteFiles`), and
 *   how a route file's handlers and their code are found.
 *
 * Kept here so no test imports another, which would run its tests twice.
 */
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import type { PaymentsCapabilityContract } from "@/lib/payments/repository";
import {
  PAYMENTS_PLUGIN_NAME,
  PESAPAL_PLUGIN_NAME,
  type MgmPluginName,
} from "@/lib/plugins/bundled";

/**
 * A handler's key in UNGATED_WRITES and UNDESCRIBED_WRITES: `METHOD /api/route`,
 * every bracket spelled `[id]`.
 */
export function exemptionKey(method: string, route: string): string {
  return `${method} ${route.replace(/\[[^\]]+\]/g, "[id]")}`;
}

/**
 * An exemption for a write route that reaches the Payments capability. Its
 * reason is not taken on trust: route-surface.test.ts's "holds each payment
 * exemption to the method it names" checks that the route file (all of it, not only the handler)
 * composes Payments, calls exactly `reaches` on the capability, hands
 * neither the capability nor its composition on, and consults no plugin gate
 * (the GUI host keeps an action declaring `whilePluginOff` enabled on the
 * exemption's word that the route accepts it while off). What `reaches` may write or
 * ask the provider is pinned by capability-gating.test.ts, and what the
 * route does besides (no write and no outbound call outside the capability,
 * apart from the exceptions listed there) by check 4 of
 * payments-route-boundary.test.ts, both in src/lib/payments/__tests__.
 * Check 4 also refuses any other module the route runs that loads the
 * composer, which is why the route file is the only place this looks for
 * capability calls; if check 4 stops doing that, follow the route's imports
 * here instead. Check 4 holds only routes Payments or Pesapal owns, so an
 * exempt route must be owned by one of them; if check 4's `COMPOSER_OWNERS`
 * changes, revisit that requirement here.
 */
export type PaymentExemption = {
  reason: string;
  /** The one capability method the route calls. It may not refuse a disabled plugin. */
  reaches: keyof PaymentsCapabilityContract;
};

/**
 * Write handlers that intentionally do not consult the gate. Each needs a
 * reason a reviewer can check; a handler that reaches the Payments
 * capability needs a `PaymentExemption`, which the test checks too.
 */
export const UNGATED_WRITES: Record<string, string | PaymentExemption> = {
  "POST /api/edges":
    "Retired endpoint; always answers 410 without touching data.",
  "PUT /api/communities/[id]/payment":
    "Informational stub; always answers 409 without touching data.",
  "POST /api/communities/[id]/invoice-preview":
    "Renders a preview from submitted branding; billing reads stay available while disabled.",
  // The payment write routes below each reach one Payments capability method
  // that only reads, or keeps running while Payments or Pesapal is off by
  // design (docs/payments-rollout.md).
  "POST /api/payments/attempts/[id]/refresh": {
    reason:
      "Re-verifies an attempt already submitted to the provider; the rollout rule keeps verification available while Payments is off. Wrong once that rule changes or refresh submits anything new.",
    reaches: "refreshPaymentStatus",
  },
  "POST /api/payments/attempts/[id]/reconcile": {
    reason:
      "Records a manager's resolution of an attempt already flagged for reconciliation, which the payments_disabled message promises to preserve; calls no provider. Wrong once that promise is withdrawn.",
    reaches: "reconcile",
  },
  "POST /api/payments/ipn": {
    reason:
      "The provider's notification about money that already moved; verification stays available while Payments or Pesapal is off. Wrong once the rollout rule stops keeping verification available.",
    reaches: "handleNotification",
  },
  // A worker route (src/lib/runtime/worker-routes.ts; RFC #398 § 5, RFC #454
  // § 5.4): composeWorker asks the gate per organization for a `skip` job,
  // but it is not in COMPOSERS, since a `run` job would pass it.
  "POST /api/workers/notifying-deliver":
    "Notifying's delivery job (a duty, notifying-deliver) has no single organization to gate: a run takes deliveries only from organizations where Notifying is on, through composeWorker, which asks mgm_plugin_enabled_for_org for each, and fn_notifying_claim asks again. Its retention pass ignores the plugin on purpose, since it only removes or ends rows. Wrong once it takes a delivery without asking each organization's plugin.",
  "POST /api/payments/reconcile-worker": {
    reason:
      "Retries stored provider notifications through the same verification as the IPN route. Wrong once the rollout rule stops keeping verification available.",
    reaches: "handleNotification",
  },
  // An application job's route (RFC #398 § 5): composeWorker is not in
  // COMPOSERS, since it does not always ask the gate.
  "POST /api/workers/monitoring-evaluate":
    "Monitoring's scheduled check is an installation job with no single organization to gate: a run takes microgrids only from organizations with Monitoring on (fn_monitoring_due), composeWorker asks mgm_plugin_enabled_for_org again before each organization's scope, and fn_monitoring_apply asks once more; its retention step only deletes, across all organizations. Wrong once the job takes work from an organization without asking the plugin's state, or writes anything but incidents, their state and their notices.",
  // An application job's route (RFC #398 § 5): composeWorker is not in
  // COMPOSERS, since it does not always ask the gate.
  "POST /api/workers/erpnext-sync":
    "The ERPNext plugin's job is an installation job with no single organization to gate: a run takes only organizations with ERPNext, billing and community management on and a verified connection (fn_erpnext_sync_due), composeWorker asks mgm_plugin_enabled_for_org for ERPNext again before each organization's scope, and fn_erpnext_enqueue, fn_erpnext_claim and fn_erpnext_begin_create ask once more before anything is recorded or created. Wrong once the job takes work from an organization without asking the plugin's state, or writes anything but postings and the sync state.",
  // Payment configuration: docs/payments-rollout.md has a manager set up and
  // test a merchant account, and choose a community's account, before
  // Payments and Pesapal are turned on. Neither creates a checkout.
  "POST /api/organizations/[id]/payment-accounts": {
    reason:
      "Merchant setup comes before enabling Payments: the rollout tests a sandbox merchant first. It tests credentials and registers the notification URL with the provider, and creates no checkout. Wrong once merchant setup requires Payments to be enabled.",
    reaches: "saveMerchantAccount",
  },
  "PUT /api/communities/[id]/payment/override": {
    reason:
      "Choosing which merchant account a community uses is configuration, allowed while Payments is off; it contacts no provider. Wrong once configuration requires Payments to be enabled.",
    reaches: "setCommunityOverride",
  },
  "DELETE /api/communities/[id]/payment/override": {
    reason:
      "Clearing a community's choice of merchant account is configuration, allowed while Payments is off; it contacts no provider. Wrong once configuration requires Payments to be enabled.",
    reaches: "setCommunityOverride",
  },
};

/**
 * The issues that describe the write routes still in UNDESCRIBED_WRITES, each
 * with the plugins whose routes it describes. An issue leaves this map in the
 * pull request that removes its last entry; described-writes.test.ts fails
 * while an issue stays with no entry, so after that nothing can be listed
 * under it.
 */
export const DESCRIBING_ISSUES = {
} as const satisfies Record<`#${number}`, readonly MgmPluginName[]>;

/**
 * Why no action names a write route. `permanent`: the route cannot be an
 * action, for one of four reasons. No person sends it; or it writes nothing
 * (an action is a write a person confirms, and RFC #259 § 3 serves reads as
 * views); or it must refuse every caller but the person's own cookie session
 * on one of MGM's own pages, while an action is offered to any signed-in
 * caller, a client's bearer token included (ADR-008); or it must refuse
 * every caller but one kind of client acting on its own session, for the
 * same reason. Its reason says which, and what would make that wrong
 * ("Wrong once …", which described-writes.test.ts requires); for the last
 * two, that includes actions becoming limitable to that caller.
 * `deployment-tool`: a tool for the people who run the deployment, sent by
 * an account the deployment's own settings name, never by a role an
 * organization grants (#310). The catalog offers an organization's actions
 * to its people, so it does not offer this. Its reason says who may send it
 * and what would make that wrong ("Wrong once …", which
 * described-writes.test.ts requires), such as an organization's staff
 * coming to send it.
 * `not-yet-described`: the issue that will describe it.
 */
export type UndescribedWrite =
  | { kind: "permanent"; reason: string }
  | { kind: "deployment-tool"; reason: string }
  | { kind: "not-yet-described"; issue: keyof typeof DESCRIBING_ISSUES };

/**
 * Write handlers that no action names (RFC #259 § 3, "Coverage is a build
 * rule"). described-writes.test.ts holds every POST, PUT, PATCH and DELETE
 * handler under src/app/api on a released path to an action whose method and
 * path name it, or to an entry here, keyed as UNGATED_WRITES is. An entry may
 * name a handler that is not released yet.
 *
 * A `not-yet-described` entry's issue must list the route's owner in
 * DESCRIBING_ISSUES. The pull request that describes the route removes its
 * entry: the test fails while an action names a listed route. A new entry of
 * either kind is a change to a code-owned file, and that review is what keeps
 * a new route from being parked here under an open issue; the test checks the
 * issue's plugins, not when the route was written.
 *
 * One block per kind and per issue, each sorted by route, and a route's
 * methods in the order POST, PUT, PATCH, DELETE, so the pull requests for
 * each issue touch only their own lines.
 */
export const UNDESCRIBED_WRITES: Readonly<Record<string, UndescribedWrite>> = {
  // ── Permanent: cannot be an action ──
  // No person sends it, it writes nothing, or it answers only the person's
  // own cookie session on one of MGM's pages or one kind of client's own
  // session (UndescribedWrite above). A POST
  // that writes nothing is here rather than an action: what it answers is a
  // read, and the twice-sent test (repeat.db.test.ts) can show no action
  // "safe" whose first send writes nothing.
  "DELETE /api/auth/connected-apps/[id]": {
    kind: "permanent",
    reason:
      "Revokes the person's own grant to a client through Supabase Auth's `DELETE /user/oauth/grants` with their browser session (ADR-008 decision 4), which Supabase Auth refuses for a client's token, and refuses every bearer caller and every request not from MGM's own pages, while an action is offered to any signed-in caller, a client included. Wrong once an action can be limited to the person's own cookie session on MGM's pages, refusing every bearer caller, or once the route revokes anything but the caller's own grant.",
  },
  "POST /api/auth/logout": {
    kind: "permanent",
    reason:
      "Ends the calling operator client's own session (ADR-008 decision 5), only for an operator client's bearer token, never a cookie session or an agent client, while an action is offered to any signed-in caller. A second send finds no session to end, and `mgm logout` is its one caller. Wrong once an action can be limited to an operator client's bearer token, or once the route ends anything but the caller's own session.",
  },
  "POST /api/auth/oauth/approvals": {
    kind: "permanent",
    reason:
      "Records the approval MGM's consent page gives a client sign-in (ADR-008 decision 2), only from the person's cookie session and never for a bearer token, while an action is offered to any signed-in caller, a client included. Wrong once an action can be limited to the person's own cookie session on MGM's page, refusing every bearer caller, or once it records anything but the caller's own approval of a sign-in on that page.",
  },
  "POST /api/auth/sign-in-link": {
    kind: "permanent",
    reason:
      "Emails a sign-in link to someone who has no session yet (RFC #186), while an action is offered to a signed-in person. Wrong once it reads the caller's session.",
  },
  "POST /api/billing-line-items/[id]/pay": {
    kind: "permanent",
    reason:
      "The Pay button on a bill's payment link page (#219), pressed by whoever holds the link, usually a tenant with no MGM account and no session; the line-item id is its only credential. An action is offered to a signed-in person in an organization's catalog. Wrong once it reads the caller's session, or once paying through the link requires signing in.",
  },
  "POST /api/communities/[id]/invoice-preview": {
    kind: "permanent",
    reason:
      "A preview that writes nothing: it renders the invoice settings form's unsaved state to a PDF for the person to look at, stores nothing and is answered while billing is off (its UNGATED_WRITES reason). Wrong once it stores anything.",
  },
  "PUT /api/communities/[id]/payment": {
    kind: "permanent",
    reason:
      "A stub that refuses every request (400 for a malformed id, 404 for a community the caller cannot see, else 409 use_organization_payment_settings) and writes nothing; no page calls it. Wrong once it does anything but refuse.",
  },
  "POST /api/edges": {
    kind: "permanent",
    reason:
      "Retired (#101): always answers 410 pointing at Discover and edge registration, which are metering.check-connection and metering.register-edges, and touches no data. Wrong once it does anything but refuse.",
  },
  "POST /api/gui/prepare": {
    kind: "permanent",
    reason:
      "The GUI host's own step: builds an action's form and confirmation and writes nothing, and the action's write goes to the action's own route. Wrong once prepare writes.",
  },
  "POST /api/metering/readings": {
    kind: "permanent",
    reason:
      "A read: each meter's consumption over a date range, from the microgrid's metering source through the metering capability, sent as a POST for its body of ids. It writes nothing and no page calls it. Wrong once it writes a row.",
  },
  "POST /api/mgm/bootstrap": {
    kind: "permanent",
    reason:
      "First-run setup: creates the first organization for the holder of the deployment's bootstrap token, before any organization exists to offer an action in, and answers 409 after. Wrong once it acts after the first organization exists.",
  },
  "POST /api/microgrids/[id]/openems-backend/test": {
    kind: "permanent",
    reason:
      "A read: tests a candidate connection against the vendor system and answers what it found, persisting nothing, sent as a POST so the credentials typed travel in its body. Saving (metering.save-connection) runs the same test before it writes. Wrong once it writes a row.",
  },
  "POST /api/openems/channels": {
    kind: "permanent",
    reason:
      "A read: live channel values from the vendor system for the microgrid's saved connection. It writes nothing, no page calls it, and /api/openems/* is not released, so no action could name it (gui-surface.test.ts, check 4). Wrong once it writes a row.",
  },
  "POST /api/payments/ipn": {
    kind: "permanent",
    reason:
      "The payment provider's server-to-server notification, sent with no session; no person sends it. Wrong once it reads the caller's session or acts for a signed-in person.",
  },
  "POST /api/workers/notifying-deliver": {
    kind: "permanent",
    reason:
      "Notifying's scheduled delivery job, called by pg_cron with the scheduler's header secret and no session; no person sends it. Wrong once a signed-in person can run it.",
  },
  "POST /api/payments/reconcile-worker": {
    kind: "permanent",
    reason:
      "The scheduled worker that retries stored provider notifications, authenticated by its header secret with no session. Wrong once a signed-in person can run it.",
  },
  "POST /api/workers/monitoring-evaluate": {
    kind: "permanent",
    reason:
      "Monitoring's scheduled check: no person sends it; pg_cron calls it with the scheduler's header secret and no session, and it acts for a leased run of its worker, not for a person. Wrong once a signed-in person or a client token can run it, or it takes an id from its request.",
  },

  "POST /api/workers/erpnext-sync": {
    kind: "permanent",
    reason:
      "The ERPNext plugin's job: no person sends it; pg_cron calls it with the scheduler's header secret and no session, and it acts for a leased run of its worker, not for a person. Wrong once a signed-in person or a client token can run it, or it takes an id from its request.",
  },

  // ── Deployment tools: for the people who run the deployment ──
  // Sent by an account the deployment's settings name, not by anyone an
  // organization gives a role (UndescribedWrite above). The catalog does
  // not offer them.
  "POST /api/billing-review/preview": {
    kind: "deployment-tool",
    reason:
      "Compares MGM's bills for a period with the meters' figures, for the one account the deployment's MGM_REVIEW_ALLOWED_USER_ID or MGM_REVIEW_ALLOWED_EMAIL names (isMgmReviewer); everyone else gets 403, organization managers and super admins included, and no page calls it. It may pin a tariff to an empty draft period (fn_pin_billing_period_rate_schedule through runGenerationFor), so it is not write-free. Wrong once anyone an organization's roles admit may send it, or once a page of MGM's offers it.",
  },

};

/**
 * The name a property key spells (`gate`, `"gate"`, `["gate"]` all →
 * `gate`); null when it cannot be known statically.
 */
export function propertyKey(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return null;
}

const CAPABILITY_GATING = path.resolve(__dirname, "..", "..", "payments", "__tests__", "capability-gating.test.ts");

let gatingCache: Map<string, string> | null = null;

/**
 * Each Payments capability method's `gate` in the `GATING` table of
 * src/lib/payments/__tests__/capability-gating.test.ts
 * ("refuses-when-disabled" or "available-while-disabled"), which that test
 * checks against the capability itself. It is read from the source because
 * importing a test file runs its tests. If the table is renamed or stops
 * being an object literal of `{ gate: "…" }` entries, this throws; follow it.
 */
export function paymentsGating(): Map<string, string> {
  if (gatingCache) return gatingCache;
  const file = ts.createSourceFile("capability-gating.test.ts", readFileSync(CAPABILITY_GATING, "utf8"), ts.ScriptTarget.Latest, true);
  let table: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "GATING") table = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(file);
  while (table && (ts.isAsExpression(table) || ts.isSatisfiesExpression(table) || ts.isParenthesizedExpression(table))) {
    table = table.expression;
  }
  if (!table || !ts.isObjectLiteralExpression(table)) {
    throw new Error(`${CAPABILITY_GATING}: no \`GATING\` object literal to read the capability's classification from`);
  }
  const gating = new Map<string, string>();
  for (const entry of table.properties) {
    const method = entry.name ? propertyKey(entry.name) : null;
    const gate = ts.isPropertyAssignment(entry) && ts.isObjectLiteralExpression(entry.initializer)
      ? entry.initializer.properties.find((field) => field.name && propertyKey(field.name) === "gate")
      : undefined;
    if (!method || !gate || !ts.isPropertyAssignment(gate) || !ts.isStringLiteralLike(gate.initializer)) {
      throw new Error(`${CAPABILITY_GATING}: cannot read the \`gate\` of GATING entry \`${entry.getText(file).split("\n")[0]}\``);
    }
    gating.set(method, gate.initializer.text);
  }
  gatingCache = gating;
  return gating;
}

/**
 * The plugins whose routes check 4 of payments-route-boundary.test.ts holds,
 * and so the only owners of a route with a PaymentExemption (see
 * `PaymentExemption`; route-surface.test.ts refuses any other). If that
 * check's `COMPOSER_OWNERS` changes, revisit.
 */
export const PAYMENT_EXEMPTION_OWNERS: ReadonlySet<string> = new Set<string>([PAYMENTS_PLUGIN_NAME, PESAPAL_PLUGIN_NAME]);

const HANDLER_RE =
  /^export\s+(?:(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b|(?:const|let)\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\s*=\s*([A-Za-z_$][\w$]*)\s*;)/gm;

/** The HTTP methods of a write handler. */
export const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const APP = path.resolve(__dirname, "..", "..", "..", "app");

/** A route file under src/app/api: its route as spelled there (`/api/tenants/[id]`) and its source. */
export type RouteFile = { route: string; text: string };

/** Every `route.ts` under src/app/api, outside `__tests__` folders. */
export function apiRouteFiles(dir = path.join(APP, "api")): RouteFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : apiRouteFiles(path.join(dir, entry.name));
    if (!entry.isFile() || entry.name !== "route.ts") return [];
    return [{ route: `/${path.relative(APP, dir).split(path.sep).join("/")}`, text: readFileSync(path.join(dir, entry.name), "utf8") }];
  });
}

/**
 * The value names a route file exports, read with the TypeScript AST so
 * that every export form counts: `export [async] function M`,
 * `export const M =` with any initializer (a named function, an arrow
 * function, a factory call), a destructured `export const { M } =`, and
 * `export { h as M }` with or without `from`. `handlerSources` below finds
 * only the first form and `export const M = name;` (HANDLER_RE);
 * described-writes.test.ts checks that it finds every method
 * exportedWriteMethods does. Type-only exports are left out. Throws on
 * `export * from`, which hides what the file exports.
 */
export function exportedNames(text: string): Set<string> {
  const file = ts.createSourceFile("route.ts", text, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.push(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name);
  };
  for (const statement of file.statements) {
    const exported = ts.canHaveModifiers(statement) &&
      (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(statement) && exported && statement.name) names.push(statement.name.text);
    else if (ts.isVariableStatement(statement) && exported) statement.declarationList.declarations.forEach((d) => bind(d.name));
    else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      if (!statement.exportClause) {
        throw new Error(`\`${statement.getText(file)}\` hides which handlers the route exports; export them by name`);
      }
      // `export * as ns from` exports one namespace object, never a handler.
      if (ts.isNamedExports(statement.exportClause)) {
        for (const specifier of statement.exportClause.elements) if (!specifier.isTypeOnly) names.push(specifier.name.text);
      }
    }
  }
  return new Set(names);
}

/** The write methods a route file exports, in any form exportedNames reads. */
export function exportedWriteMethods(text: string): Set<string> {
  return new Set([...exportedNames(text)].filter((name) => WRITE_METHODS.has(name)));
}

/** Top-level declarations: `name → source text` (functions and arrow consts). */
function topLevelBlocks(source: string): Map<string, string> {
  const starts = [
    ...source.matchAll(
      /^(?:export\s+)?(?:(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)\s*=)/gm
    ),
  ];
  const blocks = new Map<string, string>();
  starts.forEach((match, index) => {
    const end = index + 1 < starts.length ? starts[index + 1].index : source.length;
    blocks.set(match[1] ?? match[2], source.slice(match.index, end));
  });
  return blocks;
}

/**
 * The source a handler runs: its own body plus the bodies of local
 * functions it calls (transitively), so a gate inside a shared helper counts
 * but a gate in a sibling handler does not. Payment exemptions are checked
 * against the whole route file instead (`paymentExemptionProblems`
 * in route-surface.test.ts).
 */
export function handlerSources(source: string): Map<string, string> {
  const blocks = topLevelBlocks(source);
  const reach = (name: string): string => {
    const seen = new Set<string>();
    const queue = [name];
    let text = "";
    while (queue.length) {
      const next = queue.shift() as string;
      if (seen.has(next) || !blocks.has(next)) continue;
      seen.add(next);
      const block = blocks.get(next) as string;
      text += block;
      for (const candidate of blocks.keys()) {
        if (!seen.has(candidate) && new RegExp(`\\b${candidate}\\(`).test(block)) {
          queue.push(candidate);
        }
      }
    }
    return text;
  };
  const result = new Map<string, string>();
  for (const match of source.matchAll(HANDLER_RE)) {
    const method = match[1] ?? match[2];
    result.set(method, reach(match[3] ?? method));
  }
  return result;
}
