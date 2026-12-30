/**
 * Route surface of the MGM runtime (docs/cordis-runtime.md § "The gate").
 *
 * For every API route — released or not, so an inherited route is ready
 * when its release opens it in src/lib/mgm/released-routes.ts:
 *   1. exactly one bundled plugin owns it (catalog `routes`), and
 *   2. every write handler of a non-core plugin enters the runtime — through
 *      a capability composer or the plugin gate, or, for a Payments or
 *      Pesapal route, through Payments capability methods that all refuse
 *      while the plugin is off — unless it is listed below with the reason
 *      it is allowed to run while its plugin is disabled; an exempt route
 *      that reaches the Payments capability is held to the one method its
 *      exemption names.
 *
 * This is what keeps Settings → Plugins honest: a new write route that
 * forgets the gate fails the build instead of staying writable.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import * as bundled from "@/lib/plugins/bundled";
import { getRouteOwner, type MgmPluginName } from "@/lib/plugins/bundled";
import {
  PAYMENT_EXEMPTION_OWNERS,
  UNGATED_WRITES,
  exemptionKey,
  handlerSources,
  paymentsGating,
  type PaymentExemption,
} from "./route-rules";

const API_ROOT = path.resolve(__dirname, "..", "..", "..", "app", "api");
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

/** Routes no plugin owns. */
const UNOWNED = new Set(["/api/mgm/health"]);

// GETs that call integrations are gated as writes, not historical data reads.
const EXTERNAL_GETS = new Set([
  "/api/openems/status",
  "/api/edges/[id]/discover-devices",
]);

/**
 * The GUI host's handlers (src/app/api/gui/), all reads. The write rule below
 * skips them, because organization-directory, a core plugin, owns them, so
 * this list is what holds them to reading: a handler that writes leaves it.
 * The writes a GUI sends go to each action's own route, which that rule covers.
 */
const HOST_READ_ROUTES: Record<string, string> = {
  "GET /api/gui/view": "Loads one contributed view for the caller's organization.",
  "POST /api/gui/prepare": "Builds an action's form and confirmation; writes nothing. If prepare ever writes, it leaves this list.",
  "GET /api/gui/signals": "Collects contributed watchers' signals for the caller's organization.",
  "GET /api/gui/agent/places": "Lists an agent client's organizations where the assistant is on, with their places and the views and watchers it may read.",
  "GET /api/gui/search": "Runs contributed searches for the caller's organization.",
  "GET /api/gui/manifest": "Serves the caller's manifest, as the (gui) layout renders it.",
  "GET /api/gui/catalog": "Describes contributed actions and asks their available(); writes nothing, and never prepares or sends one.",
};
/** What a GUI host route may import: the session, its client, and the host's server modules. */
const HOST_ROUTE_IMPORT = /^(?:next\/server|@\/lib\/supabase\/server|@\/lib\/auth\/access|@\/lib\/gui\/host\/server\/[a-z-]+)$/;

/** Why a GUI host route file reaches past the host: imports outside HOST_ROUTE_IMPORT, a composer or the gate. */
function hostRouteProblems(text: string): string[] {
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!HOST_ROUTE_IMPORT.test(node.moduleSpecifier.text)) problems.push(`imports ${node.moduleSpecifier.text}`);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      problems.push("loads a module at run time");
    } else if (ts.isIdentifier(node) && (/^compose[A-Z]/.test(node.text) || node.text === "gateRoute" || node.text === "checkGate")) {
      problems.push(`names ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("route.ts", text, ts.ScriptTarget.Latest, true));
  return problems;
}

// The gate exemptions (UNGATED_WRITES) and handlerSources are in
// ./route-rules.ts, which gui-surface.test.ts reads too.

/** Composer → plugins whose disabled state it refuses before opening a scope. */
const COMPOSERS: Record<string, MgmPluginName[]> = {
  composeCommunityManagement: ["community-management"],
  composeMetering: ["metering"],
  composeBilling: ["billing"],
  composeTenantApp: ["tenant-app"],
  composeOperations: ["operations"],
  composeNotifying: ["notifying"],
  composeMonitoring: ["monitoring"],
  composeErpnext: ["erpnext"],
};
// `composeOperationsReader` (#133 A2-13) is left out on purpose: it asks no
// plugin gate, so that a stored investigation stays readable while the
// plugin is off (docs/investigation-evidence.md § 10), and it hands out no
// write step, only the capability's two reads (OperationsReaderContract), so
// a route holding it has nothing to write with. A write route must compose
// `composeOperations` (above) or gate itself. If the reader composer comes to
// hand out a write step, it must not stay out of this map's reach: revisit
// both. `composeNotifyingReader` (#470) is left out for the same reasons: it
// asks no gate, so a person still sees their subscriptions while Notifying is
// off, and hands out only the two reads that ask no plugin
// (NotifyingReaderContract).
// `composeMonitoringReader` (#471) is left out for the same reason:
// it asks no gate, so that stored incidents stay readable while Monitoring
// is off (RFC #454 § 4.9), and hands out only the reads of stored incidents
// and of when each microgrid was last checked, none of which asks a plugin
// (MonitoringReaderContract; #473).
// `composeErpnextReader` (RFC #494 § 6.3, ADR-012 D21) is left out for the
// same reason: it asks no gate, so the ERPNext pages still list what was
// recorded while the plugin is off, and hands out only the four stored-row
// reads of ErpnextReaderContract and the reads of billing's and community
// management's contracts a page makes (ErpnextPageContracts).
// `composeWorker` (src/lib/runtime/worker.ts, RFC #398 § 5) is left out on
// purpose too: it is generic, and for a job that declares `whileOff: "run"`
// it opens a scope without asking the plugin's state, so a call to it does
// not always gate. Each worker route is an UNGATED_WRITES entry with its
// reason instead (an installation job has no single organization to gate,
// and asks for each organization it takes work from). If composeWorker comes
// to refuse a disabled plugin for every job, revisit.
// Only composers that refuse a disabled plugin belong above, because a call
// to one counts as gating the route. This is the rule in
// docs/cordis-runtime.md. `composeBillingReview` opens a scope without
// checking plugin state, so its route must gate itself. If it ever starts
// checking, it can come back.
//
// `composePayments` and `composePaymentsPublic` are left out for another
// reason: the Payments capability decides per method and refuses only a new
// checkout (ensureCheckout). A Payments or Pesapal write route whose every
// capability call is such a method is gated by the capability itself
// (`refusesThroughCapability` below), as the payment link's Pay (`POST
// /api/billing-line-items/[id]/pay`, #219) is. The other payment write
// routes are exemptions, each naming the method it reaches. A payments
// write route that must refuse a disabled plugin outright calls
// `checkGate`/`gateRoute` itself.
//
// Every call to a composer above counts: none takes an option that skips its
// plugin check. If one ever does, a call passing it must not count here, and
// the route must gate itself (`checkGate`/`gateRoute`).

function collectRoutes(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectRoutes(full, out);
    else if (entry === "route.ts") out.push(full);
  }
  return out;
}

function routePath(file: string): string {
  const relative = path.relative(API_ROOT, path.dirname(file)).split(path.sep).join("/");
  return `/api/${relative}`;
}

/** `METERING_PLUGIN_NAME` → "metering", from the catalog's own constants. */
const PLUGIN_CONSTANTS = new Map(
  Object.entries(bundled)
    .filter(([name, value]) => name.endsWith("_PLUGIN_NAME") && typeof value === "string")
    .map(([name, value]) => [name, value as string])
);

function gatesPlugin(source: string, owner: MgmPluginName): boolean {
  const file = ts.createSourceFile("handler.ts", source, ts.ScriptTarget.Latest, true);
  let guarded = false;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        ts.isAwaitExpression(node.initializer) && ts.isCallExpression(node.initializer.expression)) {
      const call = node.initializer.expression;
      if (ts.isIdentifier(call.expression) && ["gateRoute", "checkGate"].includes(call.expression.text)) {
        const options = call.arguments[1];
        if (options && ts.isObjectLiteralExpression(options)) {
          const property = options.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(file) === "plugin") as ts.PropertyAssignment | undefined;
          const value = property?.initializer;
          const plugin = value && (ts.isStringLiteral(value) ? value.text : ts.isIdentifier(value) ? PLUGIN_CONSTANTS.get(value.text) : undefined);
          if (plugin === owner) {
            const name = node.name.text;
            const statement = node.parent.parent;
            const block = statement.parent;
            if (ts.isBlock(block)) {
              guarded ||= block.statements.some(s => {
                if (s.pos < statement.end || !ts.isIfStatement(s)) return false;
                const direct = ts.isIdentifier(s.expression) && s.expression.text === name;
                const decision = ts.isPrefixUnaryExpression(s.expression) && s.expression.operator === ts.SyntaxKind.ExclamationToken && ts.isPropertyAccessExpression(s.expression.operand) && ts.isIdentifier(s.expression.operand.expression) && s.expression.operand.expression.text === name && s.expression.operand.name.text === "ok";
                if (!direct && !decision) return false;
                const returned = ts.isBlock(s.thenStatement) ? s.thenStatement.statements[0] : s.thenStatement;
                if (!returned || !ts.isReturnStatement(returned) || !returned.expression) return false;
                if (direct) return ts.isIdentifier(returned.expression) && returned.expression.text === name;
                return ts.isCallExpression(returned.expression) && ts.isIdentifier(returned.expression.expression) && returned.expression.expression.text === "gateResponse" && returned.expression.arguments[0]?.getText(file) === name;
              });
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return guarded;
}

function entersRuntime(source: string, owner: MgmPluginName): boolean {
  const file = ts.createSourceFile("handler.ts", source, ts.ScriptTarget.Latest, true);
  let composed = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      COMPOSERS[node.expression.text]?.includes(owner)
    ) composed = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return gatesPlugin(source, owner) || composed;
}

const unique = (values: Iterable<string>) => [...new Set(values)].sort();

/** Each identifier and string literal in a file, in order. */
function identifiersAndStrings(file: ts.SourceFile, visit: (text: string, node: ts.Node) => void) {
  const walk = (node: ts.Node) => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) visit(node.text, node);
    ts.forEachChild(node, walk);
  };
  walk(file);
}

/** `node.name` or `node["name"]`: the member read off `node`, and its name if it is spelled out. */
function memberRead(node: ts.Node): { access: ts.Expression; name: string | null } | undefined {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return { access: parent, name: parent.name.text };
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) {
    const key = parent.argumentExpression;
    return { access: parent, name: ts.isStringLiteralLike(key) ? key.text : null };
  }
  return undefined;
}

/** The call `node` is the callee of, if any. */
function calledAt(node: ts.Node): ts.CallExpression | undefined {
  return ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;
}

const PAYMENT_COMPOSERS = new Set(["composePayments", "composePaymentsPublic"]);

/**
 * Where a route can get the Payments capability: the composers and
 * `PaymentsPlugin` in src/lib/payments/compose.ts, and the
 * `PaymentsCapability` class in src/lib/payments/capability.ts. If another
 * module starts handing it out, add it and its exports here.
 */
const CAPABILITY_NAMES = new Set([...PAYMENT_COMPOSERS, "PaymentsPlugin", "PaymentsCapability"]);
const CAPABILITY_MODULE = /(?:^|\/)payments\/(?:compose|capability)(?:\.[cm]?[jt]s)?$/i;
const COMPOSE_MODULE = "@/lib/payments/compose";

/**
 * A module specifier as the path it resolves to: `./` and `../` segments
 * and repeated slashes folded, and a query, fragment or trailing slash
 * dropped, so `@/lib/payments/./compose` and `@/lib/payments/compose?v=1`
 * both read as `@/lib/payments/compose`. `CAPABILITY_MODULE` ignores case,
 * as a case-insensitive file system does.
 */
function modulePath(specifier: string): string {
  return path.posix.normalize(specifier.replace(/[?#].*$/, "")).replace(/\/+$/, "");
}

/**
 * How a route file could reach the Payments capability: a mention of one of
 * `CAPABILITY_NAMES`, a module that hands it out named anywhere by any path
 * that resolves to it (imported under any binding, re-exported, loaded with
 * `import()`), or `import()`/`require` at all, since a module named at
 * runtime cannot be read. Type-only imports load nothing and are skipped.
 */
function capabilityReach(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return;
    if (ts.isExportDeclaration(node) && node.isTypeOnly) return;
    if (ts.isIdentifier(node) && (CAPABILITY_NAMES.has(node.text) || node.text === "require")) found.push(node.text);
    if (ts.isStringLiteralLike(node) && CAPABILITY_MODULE.test(modulePath(node.text))) found.push(node.text);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) found.push("import()");
    ts.forEachChild(node, visit);
  };
  visit(file);
  return unique(found);
}

/**
 * Where a route can ask whether a plugin is on: `gateRoute` and `checkGate`
 * in src/lib/runtime/gate.ts, the gate itself (`MgmGate`), the GUI host's
 * `pluginGate`, the plugin-state helpers in src/lib/plugins/state.ts, and the
 * database function they all end in. If another module starts answering that
 * question, add it and its exports here.
 */
const GATE_NAMES = new Set(["gateRoute", "checkGate", "MgmGate", "pluginGate", "unitPluginGate", "isPluginEnabledForOrg"]);
const GATE_MODULE = /(?:^|\/)(?:runtime\/gate|plugins\/state|gui\/host\/server\/gate-state)(?:\.[cm]?[jt]s)?$/i;
const GATE_FUNCTION = "mgm_plugin_enabled_for_org";

/**
 * How a route file could consult the plugin gate: one of `GATE_NAMES` or a
 * plugin-state helper (`is…Enabled`) named anywhere, a module that answers
 * it imported by any path that resolves to it, or the database function
 * named in a string. Type-only imports load nothing and are skipped. Only
 * the route file is read; a helper module it imports that asks the gate is
 * not followed, which holds while the exempt routes import only the session,
 * the composers, their schemas, body parsing and the line item's
 * organization lookup. If one starts importing a module that asks the gate,
 * follow its imports here.
 */
function gateReach(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return;
    if (ts.isExportDeclaration(node) && node.isTypeOnly) return;
    if (ts.isIdentifier(node) && (GATE_NAMES.has(node.text) || /^is[A-Z]\w*Enabled$/.test(node.text))) found.push(node.text);
    if (ts.isStringLiteralLike(node) && (GATE_MODULE.test(modulePath(node.text)) || node.text === GATE_FUNCTION)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return unique(found);
}

/**
 * The capability methods a route calls, as `<x>.payments.<method>(`, and
 * every other use of the name `payments` that could hold the capability or
 * read it (aliased, destructured, indexed or handed on), after which it
 * could call anything. A key of an object literal (`{ payments: rows }`)
 * and a string that is not an element-access key (a log label) are left
 * alone: the capability comes only from a composition, and any read of a
 * composition but `.data.payments.<method>(` is `compositionEscapes`'s to
 * refuse, assignment destructuring included.
 */
function capabilityCalls(file: ts.SourceFile): { methods: string[]; escapes: string[] } {
  const methods: string[] = [];
  const escapes: string[] = [];
  identifiersAndStrings(file, (text, node) => {
    if (text !== "payments") return;
    const access = node.parent;
    const method = access?.parent;
    if (ts.isPropertyAssignment(access) && access.name === node) return;
    if (ts.isStringLiteralLike(node) && !(ts.isElementAccessExpression(access) && access.argumentExpression === node)) return;
    if (
      ts.isIdentifier(node) &&
      ts.isPropertyAccessExpression(access) && access.name === node &&
      ts.isPropertyAccessExpression(method) && method.expression === access &&
      calledAt(method)
    ) {
      methods.push(method.name.text);
    } else {
      escapes.push(node.parent.getText(file));
    }
  });
  return { methods: unique(methods), escapes };
}

/**
 * What a route may read off a composer's result besides `data`: the members
 * of `PaymentsResult` (src/lib/payments/repository.ts) that describe its
 * outcome. If that type gains one a route needs, add it here.
 */
const COMPOSITION_OUTCOME = new Set(["ok", "status", "code", "message", "field", "reason"]);

/**
 * Uses of a Payments composer, and of the result it returns, other than the
 * ones that lead only to the capability method a route names. A composer may
 * only be imported under its own name and awaited straight into a `const`
 * (`const composed = await composePayments(…)`), and that result only read
 * for its outcome, used to call `data.payments.<method>(…)` and
 * `data.dispose()`. Anything else (the composer aliased; the result or its
 * `data` aliased, destructured, indexed or handed on) could reach the scope
 * or any capability method. Names are matched, not bindings, so a shadowing
 * variable of the same name is held to the same rule.
 */
function compositionEscapes(file: ts.SourceFile): { results: string[]; escapes: string[] } {
  const results = new Set<string>();
  const declared = new Set<ts.Node>();
  const escapes: string[] = [];
  const findComposers = (node: ts.Node) => {
    if (ts.isIdentifier(node) && PAYMENT_COMPOSERS.has(node.text)) {
      const call = calledAt(node);
      const awaited = call?.parent;
      const declaration = awaited?.parent;
      const list = declaration?.parent;
      const ownName = ts.isImportSpecifier(node.parent) && node.parent.name === node && !node.parent.propertyName;
      if (ownName) {
        // `import { composePayments }`: the binding the calls below use.
      } else if (
        awaited && ts.isAwaitExpression(awaited) &&
        declaration && ts.isVariableDeclaration(declaration) && declaration.initializer === awaited &&
        ts.isIdentifier(declaration.name) &&
        list && ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0
      ) {
        results.add(declaration.name.text);
        declared.add(declaration.name);
      } else {
        escapes.push(node.parent.getText(file));
      }
    }
    ts.forEachChild(node, findComposers);
  };
  findComposers(file);
  const allowed = (node: ts.Identifier): boolean => {
    const read = memberRead(node);
    if (!read?.name) return false;
    if (COMPOSITION_OUTCOME.has(read.name)) return true;
    if (read.name !== "data") return false;
    const next = memberRead(read.access);
    if (next?.name === "dispose") return Boolean(calledAt(next.access));
    const method = next?.name === "payments" ? memberRead(next.access) : undefined;
    return Boolean(method?.name && calledAt(method.access));
  };
  // The whole expression a use belongs to (`composed.data.scope`, `run(composed)`).
  const expressionOf = (node: ts.Node): ts.Node => {
    let whole = node;
    while (
      (ts.isPropertyAccessExpression(whole.parent) || ts.isElementAccessExpression(whole.parent) ||
        ts.isCallExpression(whole.parent)) && whole.parent.expression === whole
    ) whole = whole.parent;
    return whole === node ? node.parent : whole;
  };
  const checkUses = (node: ts.Node) => {
    if (ts.isIdentifier(node) && results.has(node.text) && !declared.has(node) && !allowed(node)) {
      escapes.push(expressionOf(node).getText(file));
    }
    ts.forEachChild(node, checkUses);
  };
  checkUses(file);
  return { results: [...results], escapes };
}

/**
 * What is wrong with a handler's exemption, given its route and its route
 * file's text. All of the file is checked, not only the handler: a helper
 * can be declared in any form, code at the top of the module runs when it
 * loads, and the handlers of one file share its module state, so any code in
 * the file can end up running for the exempt handler. A plain-string
 * exemption may not reach the Payments capability at all
 * (`capabilityReach`); a `PaymentExemption` holds the file to the one method
 * it names.
 */
function paymentExemptionProblems(exemption: string | PaymentExemption, text: string, route: string): string[] {
  const file = ts.createSourceFile("route.ts", text, ts.ScriptTarget.Latest, true);
  const reach = capabilityReach(file);
  if (typeof exemption === "string") {
    return reach.length
      ? [`reaches the Payments capability (${reach.join(", ")}); give it a PaymentExemption naming the method it calls`]
      : [];
  }
  const problems: string[] = [];
  const { reaches } = exemption;
  const owner = getRouteOwner(route)?.name;
  if (!owner || !PAYMENT_EXEMPTION_OWNERS.has(owner)) {
    problems.push(
      `is owned by ${owner ?? "no plugin"}, so payments-route-boundary.test.ts does not check what it writes or calls; gate it instead`
    );
  }
  const gate = paymentsGating().get(reaches);
  if (gate !== "available-while-disabled") {
    problems.push(
      gate === undefined
        ? `${reaches} is not classified in capability-gating.test.ts`
        : `${reaches} refuses a disabled plugin; an exemption is for a method that runs while it is off`
    );
  }
  const composition = compositionEscapes(file);
  if (!composition.results.length) problems.push("does not compose Payments, so it reaches no capability method");
  const calls = capabilityCalls(file);
  const escapes = [...calls.escapes, ...composition.escapes];
  if (escapes.length) problems.push(`hands the capability on: ${escapes.join("; ")}`);
  if (calls.methods.join() !== reaches) {
    problems.push(`calls ${calls.methods.join(", ") || "nothing"} on the capability, not just ${reaches}`);
  }
  const other = reach.filter((found) => !PAYMENT_COMPOSERS.has(found) && modulePath(found) !== COMPOSE_MODULE);
  if (other.length) problems.push(`reaches the capability other than through a composer (${other.join(", ")})`);
  // A PaymentExemption says the route accepts the write while its plugin is
  // off, and the GUI host keeps an action declaring `whilePluginOff` enabled
  // on that word (gui-surface.test.ts). A route that asks the gate would
  // refuse what the host offers: gate it and remove the exemption instead.
  const asksGate = gateReach(file);
  if (asksGate.length) {
    problems.push(
      `consults the plugin gate (${asksGate.join(", ")}); a PaymentExemption is for a route that accepts the write while its plugin is off, so remove the exemption`
    );
  }
  return problems;
}

/**
 * The problems with each exemption a route file's handlers carry, keyed
 * `METHOD /api/route` as in UNGATED_WRITES. Handlers without one are left out.
 */
function exemptionProblems(
  text: string,
  route: string,
  exemptions: Record<string, string | PaymentExemption> = UNGATED_WRITES
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const method of handlerSources(text).keys()) {
    const key = exemptionKey(method, route);
    if (Object.hasOwn(exemptions, key)) result.set(key, paymentExemptionProblems(exemptions[key], text, route));
  }
  return result;
}

/**
 * Whether a write handler of a Payments or Pesapal route is gated by the
 * Payments capability itself (#219): the handler composes Payments, and the
 * route file (all of it, as for an exemption, since any code in the file can
 * run for the handler) reaches the capability only through a composer,
 * hands neither the capability nor its composition on, and calls only
 * methods capability-gating.test.ts classifies as refusing while Payments or
 * Pesapal is off. Such a method writes nothing and asks no provider before
 * it refuses (capability-gating.test.ts), and check 4 of
 * payments-route-boundary.test.ts keeps the code a route of these owners
 * runs from writing anything or calling out except through the capability,
 * so while the plugin is off the handler can only refuse. Check 4 holds only
 * routes these owners own, hence the owner check; if its `COMPOSER_OWNERS`
 * changes, revisit PAYMENT_EXEMPTION_OWNERS and this.
 */
function refusesThroughCapability(text: string, handlerSource: string, owner: string): boolean {
  if (!PAYMENT_EXEMPTION_OWNERS.has(owner)) return false;
  if (![...PAYMENT_COMPOSERS].some((name) => new RegExp(`\\b${name}\\(`).test(handlerSource))) return false;
  const file = ts.createSourceFile("route.ts", text, ts.ScriptTarget.Latest, true);
  const other = capabilityReach(file).filter((found) => !PAYMENT_COMPOSERS.has(found) && modulePath(found) !== COMPOSE_MODULE);
  if (other.length) return false;
  const composition = compositionEscapes(file);
  if (!composition.results.length || composition.escapes.length) return false;
  const calls = capabilityCalls(file);
  if (calls.escapes.length || !calls.methods.length) return false;
  const gating = paymentsGating();
  return calls.methods.every((method) => gating.get(method) === "refuses-when-disabled");
}

const routes = collectRoutes(API_ROOT).map((file) => ({ file, route: routePath(file) }));

describe("MGM runtime route surface", () => {
  it("rejects a gate whose blocked response is ignored, including commented calls", () => {
    expect(gatesPlugin('export async function POST() { const gate = await gateRoute(db, { plugin: "billing" }); mutate(); }', "billing")).toBe(false);
    expect(gatesPlugin('export async function POST() { /* gateRoute(db, { plugin: "billing" }) */ mutate(); }', "billing")).toBe(false);
    expect(gatesPlugin('export async function POST() { const gate = await gateRoute(db, { plugin: "billing" }); if (gate) return gate; mutate(); }', "billing")).toBe(true);
    expect(entersRuntime('export async function POST() { /* composeBilling({}) */ mutate(); }', "billing")).toBe(false);
    expect(gatesPlugin('export async function POST() { const gate = await checkGate(db, { plugin: "billing" }); if (!gate.ok) return gateResponse(gate); mutate(); }', "billing")).toBe(true);
  });

  it("counts a call to a composer that refuses a disabled plugin, and no other", () => {
    expect(entersRuntime('export async function POST() { const c = await composeBilling({ supabase, organizationId }); }', "billing")).toBe(true);
    // Only for the plugin the composer refuses.
    expect(entersRuntime('export async function POST() { const c = await composeBilling({ supabase, organizationId }); }', "payments")).toBe(false);
    expect(entersRuntime('export async function POST() { const c = await composeBillingReview({ supabase, organizationId }); }', "billing")).toBe(false);
    expect(entersRuntime('export async function POST() { const c = await composePayments({ supabase, organizationId }); }', "payments")).toBe(false);
    expect(entersRuntime('export async function POST() { const c = await composePaymentsPublic({ supabase, organizationId }); }', "pesapal")).toBe(false);
    expect(entersRuntime('export async function POST() { const gate = await checkGate(db, { plugin: "payments" }); if (!gate.ok) return gateResponse(gate); const c = await composePayments({ supabase, organizationId }); }', "payments")).toBe(true);
  });

  // Inline route files for the payment exemption checks, run the way the
  // real check runs them (`exemptionProblems`).
  const exemption: PaymentExemption = { reason: "test", reaches: "refreshPaymentStatus" };
  const IMPORTS = 'import { NextResponse } from "next/server";\nimport { composePayments } from "@/lib/payments/compose";\n';
  const handler = (body: string) =>
    `export async function POST() { const composed = await composePayments({ supabase, organizationId }); ${body} }`;
  const CALL = "await composed.data.payments.refreshPaymentStatus(id);";
  const check = (file: string, entry: string | PaymentExemption = exemption, route = "/api/payments/test") =>
    (exemptionProblems(file, route, { [`POST ${route}`]: entry }).get(`POST ${route}`) ?? ["no POST handler"]).join("\n");
  const problems = (body: string, entry: string | PaymentExemption = exemption, imports = "") =>
    check(IMPORTS + imports + handler(body), entry);

  it("holds a payment exemption to the method it names", () => {
    expect(problems(CALL)).toBe("");
    expect(problems(`if (!composed.ok) return NextResponse.json({ error: composed.message, reason: composed.code }, { status: composed.status }); ${CALL} await composed.data.dispose().catch(() => {});`))
      .toBe("");
    // Another capability method, instead or as well.
    expect(problems("await composed.data.payments.ensureCheckout(id);")).toMatch(/calls ensureCheckout on the capability, not just refreshPaymentStatus/);
    expect(problems(`${CALL} await composed.data.payments.reconcile(id, {});`)).toMatch(/calls reconcile, refreshPaymentStatus/);
    // The capability handed on, so it could call anything.
    expect(problems("const { payments } = composed.data; await payments.refreshPaymentStatus(id);")).toMatch(/hands the capability on/);
    expect(problems('await composed.data["payments"].refreshPaymentStatus(id);')).toMatch(/hands the capability on/);
    expect(problems("const p = composed.data.payments; await p.refreshPaymentStatus(id);")).toMatch(/hands the capability on/);
    expect(problems("let p; ({ payments: p } = composed.data); await p.refreshPaymentStatus(id);"))
      .toMatch(/hands the capability on: composed\.data$/m);
    // The name `payments` where it cannot hold the capability: a new object's key, a label.
    expect(problems(`${CALL} console.info("payments", { payments: [] }); return NextResponse.json({ "payments": [] });`)).toBe("");
    // The composition used other than for its outcome, the method and dispose.
    expect(problems("const { data } = composed; await data.payments.refreshPaymentStatus(id);")).toMatch(/hands the capability on: \{ data \} = composed/);
    expect(problems(`${CALL} void composed.data.scope;`)).toMatch(/hands the capability on: composed\.data\.scope/);
    expect(problems(`${CALL} await settle(composed);`)).toMatch(/hands the capability on: settle\(composed\)/);
    expect(problems("const compose = composePayments; const c = await compose({ supabase, organizationId }); await c.data.payments.refreshPaymentStatus(id);"))
      .toMatch(/hands the capability on: compose = composePayments/);
    expect(problems(`${CALL} let other = await composePayments({ supabase, organizationId }); void other;`)).toMatch(/hands the capability on/);
    // A composer imported under another name, which the checks above would not follow.
    expect(check('import { composePayments as open } from "@/lib/payments/compose";\nexport async function POST() { const c = await open({ supabase, organizationId }); await c.data.payments.refreshPaymentStatus(id); void c.data.scope; }'))
      .toMatch(/hands the capability on: composePayments as open/);
    // A way to the capability other than a composer.
    expect(problems(CALL, exemption, 'import { PaymentsPlugin } from "@/lib/payments/compose";\n')).toMatch(/other than through a composer \(PaymentsPlugin\)/);
    expect(problems(`${CALL} await new PaymentsCapability(repository, scope, providers).ensureCheckout(id);`))
      .toMatch(/other than through a composer \(PaymentsCapability\)/);
    expect(problems(`${CALL} const m = await import("@/lib/payments/compose");`)).toMatch(/other than through a composer \(.*import\(\)/);
    // A gated method is not an exemption, and an exemption must reach its method.
    expect(problems("await composed.data.payments.ensureCheckout(id);", { ...exemption, reaches: "ensureCheckout" }))
      .toMatch(/ensureCheckout refuses a disabled plugin/);
    expect(check(`${IMPORTS}export async function POST() { mutate(); }`)).toMatch(/does not compose Payments/);
    // A route payments-route-boundary.test.ts does not hold.
    expect(check(IMPORTS + handler(CALL), exemption, "/api/billing-line-items/[id]/test")).toMatch(/is owned by billing/);
    expect(check(IMPORTS + handler("await composed.data.payments.handleNotification(raw);"), { ...exemption, reaches: "handleNotification" }, "/api/payments/ipn"))
      .toBe("");
  });

  it("refuses a payment exemption on a route that consults the plugin gate", () => {
    const consults = /consults the plugin gate \(([^)]*)\); a PaymentExemption is for a route that accepts the write while its plugin is off/;
    const GATE_IMPORT = 'import { gateRoute } from "@/lib/runtime/gate";\n';
    const gated = (gate: string, imports = GATE_IMPORT) => problems(`${gate} ${CALL}`, exemption, imports);
    // The gate asked before or after the composition, in either form.
    expect(gated('const blocked = await gateRoute(supabase, { plugin: "payments", method: "POST", target: { kind: "organization", id: organizationId } }); if (blocked) return blocked;'))
      .toMatch(consults);
    expect(problems(`${CALL} const blocked = await gateRoute(supabase, request); if (blocked) return blocked;`, exemption, GATE_IMPORT))
      .toMatch(consults);
    expect(gated("const decision = await checkGate(supabase, request); if (!decision.ok) return gateResponse(decision);", 'import { checkGate, gateResponse } from "@/lib/runtime/gate";\n'))
      .toMatch(/consults the plugin gate \(@\/lib\/runtime\/gate, checkGate\)/);
    // The gate module under any binding or path, the plugin-state helpers, the database function.
    expect(gated("const blocked = await g.gateRoute(supabase, request);", 'import * as g from "@/lib/runtime/./gate";\n')).toMatch(consults);
    expect(gated("const blocked = await open(supabase, request);", 'import { gateRoute as open } from "@/lib/runtime/gate";\n')).toMatch(consults);
    expect(gated("if (!(await isPaymentsEnabled(supabase, organizationId))) return off();", 'import { isPaymentsEnabled } from "@/lib/plugins/state";\n'))
      .toMatch(/consults the plugin gate \(@\/lib\/plugins\/state, isPaymentsEnabled\)/);
    expect(gated('const { data } = await supabase.rpc("mgm_plugin_enabled_for_org", { _org_id: organizationId }); if (!data) return off();', ""))
      .toMatch(/consults the plugin gate \(mgm_plugin_enabled_for_org\)/);
    // A sibling handler or a helper in the file shares the module, so it counts too.
    expect(check(`${IMPORTS}${GATE_IMPORT}export async function GET() { return gateRoute(supabase, request); }\n${handler(CALL)}`)).toMatch(consults);
    // A type-only import loads nothing, and the word "gate" alone is not the gate.
    expect(problems(`${CALL} const gateway = "investigate";`, exemption, 'import type { GateDecision } from "@/lib/runtime/gate";\n')).toBe("");
  });

  it("checks all of an exempt route's file, whatever form its code takes", () => {
    const OTHER = "await composed.data.payments.ensureCheckout(id);";
    const COMPOSED = "const composed = await composePayments({ supabase, organizationId });";
    // A helper the handler uses, declared before it in each form a declaration can take.
    const helpers: [declaration: string, use: string][] = [
      [`const helper: () => Promise<void> = async () => { ${COMPOSED} ${OTHER} };`, "await helper();"],
      [`let helper = async () => { ${COMPOSED} ${OTHER} };`, "await helper();"],
      [`class Helper { static async run() { ${COMPOSED} ${OTHER} } }`, "await Helper.run();"],
      [`const helpers: Record<string, () => Promise<void>> = { run: async () => { ${COMPOSED} ${OTHER} } };`, "await helpers.run();"],
    ];
    for (const [declaration, use] of helpers) {
      expect(check(`${IMPORTS}${declaration}\n${handler(`${CALL} ${use}`)}`), declaration).toMatch(/calls ensureCheckout, refreshPaymentStatus/);
    }
    // Code that runs when the module loads, and a sibling handler sharing the module's state.
    expect(check(`${IMPORTS}${COMPOSED}\n${OTHER}\n${handler(CALL)}`)).toMatch(/calls ensureCheckout, refreshPaymentStatus/);
    expect(check(`${IMPORTS}export async function GET() { const composed = await composePayments({ supabase, organizationId }); return composed.data.payments.listHistory(id); }\n${handler(CALL)}`))
      .toMatch(/calls listHistory, refreshPaymentStatus/);
    // The webhook's shape: a named handler exported as POST.
    expect(check(`${IMPORTS}export async function processNotification() { ${COMPOSED} ${CALL} }\nexport const POST = processNotification;`))
      .toBe("");
  });

  it("keeps a plain-string exemption away from the capability under any name", () => {
    const allowed = "Allowed while disabled.";
    const reaches = /reaches the Payments capability .*give it a PaymentExemption/;
    expect(problems(CALL, allowed)).toMatch(reaches);
    expect(check('import { composePayments as open } from "@/lib/payments/compose";\nexport async function POST() { const c = await open({ supabase, organizationId }); await c.data.payments.ensureCheckout(id); }', allowed))
      .toMatch(reaches);
    expect(check('import { composePayments } from "@/lib/payments/compose";\nconst open: typeof composePayments = composePayments;\nexport async function POST() { const c = await open({ supabase, organizationId }); }', allowed))
      .toMatch(reaches);
    expect(check('import { PaymentsCapability } from "@/lib/payments/capability";\nexport async function POST() { await new PaymentsCapability(repository, providers).ensureCheckout(id); }', allowed))
      .toMatch(reaches);
    expect(check('export * from "@/lib/payments/compose";\nexport async function POST() { return gone(); }', allowed)).toMatch(reaches);
    expect(check('export async function POST() { const m = await import("@/lib/payments/" + "compose"); }', allowed))
      .toMatch(/reaches the Payments capability \(import\(\)\)/);
    expect(check("export async function POST() { const m = require(name); }", allowed)).toMatch(/reaches the Payments capability \(require\)/);
    // A module named by any path that resolves to it.
    expect(check('import * as m from "@/lib/payments/./compose";\nexport async function POST() { const open = m["compose" + "Payments"]; const c = await open({ supabase, organizationId }); await c.data.payments.ensureCheckout(id); }', allowed))
      .toMatch(reaches);
    expect(check('import * as m from "@/lib/payments/compose/../compose";\nexport async function POST() { const { ["compose" + "Payments"]: open } = m; void open; }', allowed))
      .toMatch(reaches);
    expect(check('import * as m from "@/lib//payments/Capability.ts?v=1";\nexport async function POST() { void m; }', allowed)).toMatch(reaches);
    // A type-only import loads nothing.
    expect(check('import type { PaymentsResult } from "@/lib/payments/compose";\nexport async function POST() { return gone(); }', allowed)).toBe("");
    expect(check("export async function POST() { return gone(); }", "Retired.")).toBe("");
  });

  it("counts a payments write as gated when every capability method its file calls refuses while off", () => {
    const COMPOSE = 'import { composePaymentsPublic } from "@/lib/payments/compose";\n';
    const post = (body: string) =>
      `export async function POST() { const composed = await composePaymentsPublic({ supabase, organizationId }); if (!composed.ok) return off(); ${body} await composed.data.dispose(); }`;
    const gated = (text: string, owner = "payments") =>
      refusesThroughCapability(text, handlerSources(text).get("POST") ?? "", owner);
    const CHECKOUT = "await composed.data.payments.ensureCheckout(id);";
    expect(gated(COMPOSE + post(CHECKOUT))).toBe(true);
    expect(gated(COMPOSE + post(CHECKOUT), "pesapal")).toBe(true);
    // A sibling GET that reads without the capability changes nothing.
    expect(gated(`${COMPOSE}export async function GET() { return page(await loadBill(db, id)); }\n${post(CHECKOUT)}`)).toBe(true);
    // A method that runs while off, instead or as well, anywhere in the file.
    expect(gated(COMPOSE + post("await composed.data.payments.refreshPaymentStatus(id);"))).toBe(false);
    expect(gated(COMPOSE + post(`${CHECKOUT} await composed.data.payments.listHistory(id);`))).toBe(false);
    expect(gated(`${COMPOSE}export async function GET() { const composed = await composePaymentsPublic({ supabase, organizationId }); return composed.data.payments.listHistory(id); }\n${post(CHECKOUT)}`))
      .toBe(false);
    // The capability or its composition handed on, so it could call anything.
    expect(gated(COMPOSE + post(`const p = composed.data.payments; await p.ensureCheckout(id);`))).toBe(false);
    expect(gated(COMPOSE + post(`${CHECKOUT} await settle(composed);`))).toBe(false);
    // The capability reached other than through a composer.
    expect(gated(`${COMPOSE}import { PaymentsCapability } from "@/lib/payments/capability";\n${post(CHECKOUT)}`)).toBe(false);
    // A handler that does not compose, though its file does.
    expect(gated(`${COMPOSE}export async function GET() { const composed = await composePaymentsPublic({ supabase, organizationId }); return composed.data.payments.ensureCheckout(id); }\nexport async function POST() { mutate(); }`))
      .toBe(false);
    // A route check 4 of payments-route-boundary.test.ts does not hold.
    expect(gated(COMPOSE + post(CHECKOUT), "billing")).toBe(false);
  });

  it("does not count composeWorker as gating a route", () => {
    expect(Object.keys(COMPOSERS)).not.toContain("composeWorker");
  });

  it("finds the API routes", () => {
    expect(routes.length).toBeGreaterThan(55);
  });

  it("assigns every API route to one bundled plugin", () => {
    const unowned = routes
      .filter(({ route }) => !UNOWNED.has(route) && !getRouteOwner(route))
      .map(({ route }) => route);
    expect(unowned, "Add the route to a plugin's `routes` in src/lib/plugins/bundled.ts").toEqual([]);
  });

  it("keeps the GUI host's routes to the reads it lists", () => {
    const handlers: string[] = [];
    const problems: string[] = [];
    for (const { file, route } of routes.filter(({ route }) => route === "/api/gui" || route.startsWith("/api/gui/"))) {
      const text = readFileSync(file, "utf8");
      for (const method of handlerSources(text).keys()) handlers.push(`${method} ${route}`);
      if (getRouteOwner(route)?.name !== "organization-directory") problems.push(`${route}: not organization-directory's`);
      problems.push(...hostRouteProblems(text).map((problem) => `${route}: ${problem}`));
    }
    expect(problems).toEqual([]);
    expect(handlers.sort()).toEqual(Object.keys(HOST_READ_ROUTES).sort());
  });

  it("refuses a GUI host route that reaches past the host", () => {
    expect(hostRouteProblems('import { dispatchView } from "@/lib/gui/host/server/view";')).toEqual([]);
    expect(hostRouteProblems('import { composeMetering } from "@/lib/metering/compose";')).toEqual([
      "imports @/lib/metering/compose",
      "names composeMetering",
    ]);
    expect(hostRouteProblems('import { x } from "@/lib/gui/host/server/../../surface";')).toHaveLength(1);
    expect(hostRouteProblems("export async function GET() { await gateRoute(s, r); }")).toEqual(["names gateRoute"]);
    expect(hostRouteProblems('export async function GET() { await import("@/lib/gui/host/server/view"); }')).toEqual([
      "loads a module at run time",
    ]);
  });

  it("enters the runtime from every write handler of a non-core plugin", () => {
    const offenders: string[] = [];
    for (const { file, route } of routes) {
      const owner = getRouteOwner(route);
      if (!owner || owner.core) continue;
      const sources = handlerSources(readFileSync(file, "utf8"));
      for (const [method, source] of sources) {
        const externalGet = method === "GET" && EXTERNAL_GETS.has(route);
        if (!(WRITE_METHODS as readonly string[]).includes(method) && !externalGet) continue;
        if (externalGet && !/access:\s*"write"/.test(source)) {
          offenders.push(`GET ${route} must classify integration access as write`);
        }
        const key = exemptionKey(method, route);
        if (UNGATED_WRITES[key]) continue;
        if (entersRuntime(source, owner.name)) continue;
        if (refusesThroughCapability(readFileSync(file, "utf8"), source, owner.name)) continue;
        offenders.push(`${key} (${owner.name})`);
      }
    }
    expect(
      offenders,
      "Call gateRoute(...) with the owning plugin, compose its capability, or document an exemption"
    ).toEqual([]);
  });

  it("inventories every GET that constructs a vendor client", () => {
    const external = routes.filter(({ file }) => {
      const source = handlerSources(readFileSync(file, "utf8")).get("GET") ?? "";
      return /\bcreateOpenEmsClient\(/.test(source);
    }).map(({ route }) => route).sort();
    expect(external).toEqual([...EXTERNAL_GETS].sort());
  });

  it("reads the capability's classification from capability-gating.test.ts", () => {
    const gating = paymentsGating();
    expect(gating.get("ensureCheckout")).toBe("refuses-when-disabled");
    expect(gating.get("refreshPaymentStatus")).toBe("available-while-disabled");
  });

  it("holds each payment exemption to the method it names", () => {
    const offenders: string[] = [];
    const checked = new Set<string>();
    for (const { file, route } of routes) {
      for (const [key, found] of exemptionProblems(readFileSync(file, "utf8"), route)) {
        checked.add(key);
        offenders.push(...found.map((problem) => `${key}: ${problem}`));
      }
    }
    expect(offenders, "Fix the route, or its exemption").toEqual([]);
    expect(Object.keys(UNGATED_WRITES).filter((key) => !checked.has(key))).toEqual([]);
  });

  it("keeps every exemption pointed at a real write handler", () => {
    const known = new Set<string>();
    for (const { file, route } of routes) {
      for (const method of handlerSources(readFileSync(file, "utf8")).keys()) {
        known.add(exemptionKey(method, route));
      }
    }
    expect(Object.keys(UNGATED_WRITES).filter((key) => !known.has(key))).toEqual([]);
  });
});
