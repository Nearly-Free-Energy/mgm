/**
 * The read commands (#298) against a stand-in installation
 * (fake-installation.ts): for each, an answer, a refusal with a code
 * (including the 401 middleware answers on /api, `{ error, code:
 * "unauthenticated" }` from apiRefusal in src/middleware.ts; if that body
 * changes, change the case here), a refusal without one (a route that
 * answers `{ error }` alone, and a release's plain-text 404), a 5xx, and
 * --json; then a tenant-only person, --org asking for an organization the
 * host does not answer for, where the token goes, and what reaches the
 * terminal.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import { login } from "../commands.ts";
import { type Store, tokenFilePath } from "../store.ts";
import {
  MICROGRID_A,
  MICROGRID_B,
  ORG_A,
  ORG_B,
  ORG_UNSEEN,
  ORIGIN,
  UNIT,
  depsFor,
  fakeInstallation,
  hostRefusal,
  json,
  temporaryStore,
} from "./fake-installation.ts";

/** `text` as a literal inside a RegExp. */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let store: Store;
let cleanup: () => Promise<void>;
let site: ReturnType<typeof fakeInstallation>;

beforeEach(async () => {
  ({ store, cleanup } = await temporaryStore());
  site = fakeInstallation();
  await login(depsFor(site, store), { url: ORIGIN });
  // login asks the manifest who it signed in as; the tests count only the commands' own requests.
  site.state.guiCalls.length = 0;
});
afterEach(async () => {
  await cleanup();
});

async function mgm(argv: string[], deps = depsFor(site, store)) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, deps, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code, out: out.join(""), err: err.join("") };
}

/** Runs `mgm … --json` and checks stdout is one JSON value and nothing else. */
async function mgmJson(argv: string[]) {
  const result = await mgm([...argv, "--json"]);
  expect(result.err).toBe("");
  return { code: result.code, body: JSON.parse(result.out) };
}

const UNCHECKED_NOTE = `mgm could not check the installation's GUI contract version: ${ORIGIN} does not answer /api/gui/manifest. This mgm speaks 0.2.3; if the installation answers oddly, install the mgm from its release.`;

/** Each read command, its arguments, and the host route that answers it. */
const COMMANDS: { name: string; argv: string[]; route: string }[] = [
  { name: "places", argv: ["places"], route: "/api/gui/manifest" },
  { name: "view", argv: ["view", "/"], route: "/api/gui/view" },
  { name: "actions", argv: ["actions"], route: "/api/gui/catalog" },
  { name: "signals", argv: ["signals"], route: "/api/gui/signals" },
  { name: "search", argv: ["search", "@sez"], route: "/api/gui/search" },
];

describe("mgm places", () => {
  it("lists the organizations and the first one's communities and microgrids, and says which organization it shows", async () => {
    const result = await mgm(["places"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_A.name} (${ORG_A.id})`);
    expect(result.out).toMatch(new RegExp(`\\*\\s+${ORG_A.name}\\s+${ORG_A.id}`));
    expect(result.out).toContain(ORG_B.name);
    expect(result.out).toMatch(/community\s+Sezibwa/);
    expect(result.out).toMatch(new RegExp(`microgrid\\s+Sezibwa Rentals\\s+${MICROGRID_A}`));
  });

  it("prints the manifest's organizations and places as JSON", async () => {
    const { code, body } = await mgmJson(["places"]);
    expect(code).toBe(0);
    expect(body).toMatchObject({
      installation: ORIGIN,
      org: { id: ORG_A.id, name: ORG_A.name },
      tenant_only: false,
      contract: { cli: "0.2.3", installation: "0.2.3" },
      contract_note: null,
      orgs: [{ id: ORG_A.id, name: ORG_A.name }, { id: ORG_B.id, name: ORG_B.name }],
    });
    expect(body.places).toHaveLength(2);
  });

  it("asks for the organization --org names, and shows it when the host answers for it", async () => {
    const result = await mgm(["places", "--org", ORG_B.id.toUpperCase()]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_B.name} (${ORG_B.id})`);
    expect(site.state.guiCalls.at(-1)?.params.get("org")).toBe(ORG_B.id);
  });

  it("refuses to show another organization's places as the one --org asked for", async () => {
    const result = await mgm(["places", "--org", ORG_UNSEEN]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain(`You asked for organization ${ORG_UNSEEN}, but ${ORG_A.name} (${ORG_A.id}) answered`);
    expect(result.err).not.toContain("Sezibwa");
    const { body } = await mgmJson(["places", "--org", ORG_UNSEEN]);
    expect(body).toMatchObject({ code: "org_mismatch" });
  });
});

describe("mgm view", () => {
  it("prints the view's display text and the organization it is for", async () => {
    const result = await mgm(["view", "/"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Today");
    expect(result.out).toContain(`Organization: ${ORG_A.name} (${ORG_A.id})`);
    expect(result.out).toMatch(/Load today:\s+12\.3 kWh/);
    expect(result.out).toMatch(/Owed:\s+UGX 4,216,800/);
  });

  it("prints typed values beside their text with --json", async () => {
    const { code, body } = await mgmJson(["view", "/"]);
    expect(code).toBe(0);
    expect(body.href).toBe("/");
    expect(body.org).toEqual({ id: ORG_A.id, name: ORG_A.name });
    expect(body.model.body.tiles[1].value).toEqual({ t: "money", v: 4216800, currency: "UGX", text: "UGX 4,216,800" });
    expect(body.model.body.tiles[0].value).toMatchObject({ t: "energy", v: 12.25, unit: "kWh", text: "12.3 kWh" });
  });

  it("prints a collection as rows, and an export as its link", async () => {
    const result = await mgm(["view", "/billing"]);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/Period\s+Total \(UGX\)/);
    expect(result.out).toMatch(/October 2026\s+4,216,800\s+\/billing\/p1/);
    expect(result.out).toMatch(new RegExp(`Export \\(october\\.csv\\)\\s+${escapeRegExp(ORIGIN)}/api/billing/export\\.csv`));
  });

  it("adds --org to the link, and refuses a view the link's own records put in another organization", async () => {
    const asked = await mgm(["view", "/", "--org", ORG_B.id]);
    expect(asked.code).toBe(0);
    expect(asked.out).toContain(`Organization: ${ORG_B.name}`);
    expect(site.state.guiCalls.at(-1)?.params.get("href")).toBe(`/?org=${ORG_B.id}`);

    const result = await mgm(["view", `/microgrids/${MICROGRID_B}`, "--org", ORG_A.id]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`You asked for organization ${ORG_A.id}, but ${ORG_B.name} (${ORG_B.id}) answered, so its view is not shown`);
    expect(result.out).toBe("");

    const unseen = await mgm(["view", "/", "--org", ORG_UNSEEN]);
    expect(unseen.code).toBe(1);
    expect(unseen.err).toContain(`You asked for organization ${ORG_UNSEEN}, but ${ORG_A.name} (${ORG_A.id}) answered`);
  });

  it("refuses a link that already names another organization than --org, and one that is not a path on the site", async () => {
    expect((await mgm(["view", `/?org=${ORG_A.id}`, "--org", ORG_B.id])).code).toBe(2);
    for (const bad of ["https://evil.example/", "//evil.example/x", "billing"]) {
      const result = await mgm(["view", bad]);
      expect(result.code).toBe(2);
    }
    expect(site.state.guiCalls).toEqual([]);
  });

  it("refuses --org for a view about no organization, rather than ignore it", async () => {
    expect((await mgm(["view", "/account"])).out).toContain("Organization: none");
    const result = await mgm(["view", "/account", "--org", ORG_A.id]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toBe("mgm: This view is about no organization, so --org does not apply. Run mgm view without --org.\n");
    expect((await mgmJson(["view", "/account", "--org", ORG_A.id])).body).toMatchObject({ code: "org_mismatch" });
  });

  it("goes on without the manifest when the release does not answer it, and says the version could not be checked", async () => {
    site.state.manifest = "unreleased";
    const { code, body } = await mgmJson(["view", "/"]);
    expect(code).toBe(0);
    expect(body).toMatchObject({ org: { id: ORG_A.id, name: null }, contract: { cli: "0.2.3", installation: null }, contract_note: UNCHECKED_NOTE });
    const result = await mgm(["view", "/"]);
    expect(result.code).toBe(0);
    expect(result.err).toBe(`mgm: ${UNCHECKED_NOTE}\n`);
  });
});

describe("the manifest that view, actions and signals read first", () => {
  const READS_MANIFEST_FIRST = [
    { name: "view", argv: ["view", "/"] },
    { name: "actions", argv: ["actions"] },
    { name: "signals", argv: ["signals"] },
  ];

  it.each(READS_MANIFEST_FIRST)("$name stops at a refusal of it other than a 404, before its own route", async ({ argv }) => {
    site.state.refusals["/api/gui/manifest"] = () => hostRefusal(429, "gui_rate_limited", "Slow down a little.");
    const refused = await mgm(argv);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err).toBe("mgm: Slow down a little.\n");
    expect(site.state.guiCalls.map((c) => c.path)).toEqual(["/api/gui/manifest"]);
  });

  it.each(READS_MANIFEST_FIRST)("$name refuses a manifest without the org fields it reads as bad_answer, with the contract note", async ({ argv }) => {
    site.state.contract = "0.3.0";
    const message = `${ORIGIN} answered /api/gui/manifest with something mgm cannot read. This mgm speaks GUI contract 0.2.3, and the installation 0.3.0. Install the mgm from the installation's release.`;
    for (const shape of [{ orgs: [] }, { org: { id: ORG_A.id } }, { org: { id: ORG_A.id }, orgs: [null] }]) {
      site.state.refusals["/api/gui/manifest"] = () => json({ type: "manifest", contract: "0.3.0", ...shape });
      const result = await mgm(argv);
      expect(result.code).toBe(1);
      expect(result.err).toBe(`mgm: ${message}\n`);
      expect((await mgmJson(argv)).body).toEqual({ error: message, code: "bad_answer" });
    }
  });

  it("checks --org against the answer when the release has no manifest", async () => {
    site.state.manifest = "unreleased";
    for (const argv of [["view", "/"], ["actions"], ["signals"]]) {
      const { code, body } = await mgmJson([...argv, "--org", ORG_B.id]);
      expect(code).toBe(0);
      expect(body.org).toEqual({ id: ORG_B.id, name: null });
    }
    for (const argv of [["view", "/"], ["signals"]]) {
      const result = await mgm([...argv, "--org", ORG_UNSEEN]);
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toContain(`You asked for organization ${ORG_UNSEEN}, but ${ORG_A.id} answered`);
      expect((await mgmJson([...argv, "--org", ORG_UNSEEN])).body).toMatchObject({ code: "org_mismatch" });
    }
    // The catalog refuses an organization the person cannot see itself.
    expect((await mgmJson(["actions", "--org", ORG_UNSEEN])).body).toMatchObject({ code: "gui_not_found", status: 404 });
  });
});

describe("mgm actions", () => {
  it("lists every action, unavailable ones with the gate's code and copy, and the undecided checks", async () => {
    const result = await mgm(["actions"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_A.name} (${ORG_A.id})`);
    expect(result.out).toContain("billing.create-period  Start a billing period");
    expect(result.out).toContain("risk money · confirm confirm · only a person may start it · repeat safe");
    expect(result.out).toContain("risk write · confirm none · a client may start it too · repeat unsafe");
    expect(result.out).toContain("available: no check refused it");
    expect(result.out).toContain("billing.import  Import readings");
    expect(result.out).toContain("enabled (gui_plugin_off): Billing is turned off for this organization.");
    expect(result.out).toContain("not decided: configured, authorized");
  });

  it("prints the catalog's entries as JSON, and asks about the entities given", async () => {
    const { code, body } = await mgmJson(["actions", "--entity", `microgrid:${MICROGRID_A}`]);
    expect(code).toBe(0);
    expect(body.entities).toEqual([{ kind: "microgrid", id: MICROGRID_A }]);
    expect(body.actions.map((a: { id: string }) => a.id)).toEqual(["billing.create-period", "billing.import"]);
    expect(body.actions[1].availability).toMatchObject({ available: false, unchecked: ["configured", "authorized"] });
    expect(site.state.guiCalls.at(-1)?.params.getAll("entity")).toEqual([`microgrid:${MICROGRID_A}`]);
  });

  it("says plainly that an organization it cannot see could not be found", async () => {
    const result = await mgm(["actions", "--org", ORG_UNSEEN]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/This could not be found\. MGM answers this for an organization you cannot see/);
    expect((await mgmJson(["actions", "--org", ORG_UNSEEN])).body).toMatchObject({ code: "gui_not_found", status: 404 });
  });

  it("asks the catalog for the organization --org names, and says which it is", async () => {
    const result = await mgm(["actions", "--org", ORG_B.id]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_B.name} (${ORG_B.id})`);
    expect(site.state.guiCalls.at(-1)?.params.get("org")).toBe(ORG_B.id);
  });

  it("refuses a catalog that answers for another organization than --org", async () => {
    site.state.refusals["/api/gui/catalog"] = () => json({ type: "catalog", contract: "0.2.3", org: ORG_A.id, entities: [], actions: [] });
    const result = await mgm(["actions", "--org", ORG_B.id]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain(`You asked for organization ${ORG_B.id}, but ${ORG_A.name} (${ORG_A.id}) answered, so its actions are not shown`);
    expect((await mgmJson(["actions", "--org", ORG_B.id])).body).toMatchObject({ code: "org_mismatch" });
  });

  it("says plainly that a record it cannot see could not be found", async () => {
    const result = await mgm(["actions", "--entity", `microgrid:${ORG_UNSEEN}`]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/This could not be found\. MGM answers this for a record you cannot see, as for one that does not exist\./);
    expect((await mgmJson(["actions", "--entity", `microgrid:${ORG_UNSEEN}`])).body).toMatchObject({ code: "gui_not_found", status: 404 });
  });

  it("goes on without the manifest when the release does not answer it", async () => {
    site.state.manifest = "unreleased";
    const { code, body } = await mgmJson(["actions"]);
    expect(code).toBe(0);
    expect(body).toMatchObject({ org: { id: ORG_A.id, name: null }, contract: { cli: "0.2.3", installation: "0.2.3" } });
  });

  it("refuses --org with --entity, and an entity that is not <kind>:<id>", async () => {
    expect((await mgm(["actions", "--org", ORG_A.id, "--entity", `microgrid:${MICROGRID_A}`])).code).toBe(2);
    expect((await mgm(["actions", "--entity", "microgrid"])).code).toBe(2);
  });
});

describe("mgm signals", () => {
  it("shows the signals, says when there are more than shown, and names the sources that did not answer", async () => {
    site.state.signalCount = 25;
    const result = await mgm(["signals"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_A.name} (${ORG_A.id})`);
    expect(result.out).toContain("Signals: 25, 2 warn or critical");
    expect(result.out).toContain("[critical] Meter M-12 has not reported for 6 hours");
    expect(result.out).toContain(`mgm open /microgrids/${MICROGRID_A}`);
    expect(result.out).toContain("Showing 2 of 25.");
    expect(result.out).toContain("Not checked (did not answer in time), so this is not everything: billing.overdue");
  });

  it("prints the signals as JSON, with the sources unchecked", async () => {
    const { code, body } = await mgmJson(["signals", "--org", ORG_B.id]);
    expect(code).toBe(0);
    expect(body.org).toEqual({ id: ORG_B.id, name: ORG_B.name });
    expect(body.signals).toMatchObject({ type: "signals", org: ORG_B.id, unchecked: ["billing.overdue"] });
  });

  it("refuses to show another organization's signals as the one --org asked for", async () => {
    const result = await mgm(["signals", "--org", ORG_UNSEEN]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`but ${ORG_A.name} (${ORG_A.id}) answered, so its signals are not shown`);
    expect((await mgmJson(["signals", "--org", ORG_UNSEEN])).body).toMatchObject({ code: "org_mismatch" });
  });

  it("goes on without the manifest when the release does not answer it, and says the version could not be checked", async () => {
    site.state.manifest = "unreleased";
    const { code, body } = await mgmJson(["signals"]);
    expect(code).toBe(0);
    expect(body).toMatchObject({ org: { id: ORG_A.id, name: null }, contract: { cli: "0.2.3", installation: null }, contract_note: UNCHECKED_NOTE });
    expect((await mgm(["signals"])).err).toBe(`mgm: ${UNCHECKED_NOTE}\n`);
  });

  const noSignals = (checked: string[], unchecked: string[]) => () =>
    json({ type: "signals", org: ORG_A.id, count: 0, top: [], checked, unchecked });

  it("says nothing needs you only when a source answered and none was left unchecked", async () => {
    site.state.refusals["/api/gui/signals"] = noSignals(["metering.offline"], []);
    expect((await mgm(["signals"])).out).toContain("Nothing needs you: every source answered.");

    site.state.refusals["/api/gui/signals"] = noSignals(["metering.offline"], ["billing.overdue"]);
    const partial = (await mgm(["signals"])).out;
    expect(partial).toContain("No signals from the sources that answered.");
    expect(partial).not.toContain("Nothing needs you");
  });

  it("says no source was checked when MGM lists none, rather than that nothing needs you", async () => {
    site.state.refusals["/api/gui/signals"] = noSignals([], []);
    const result = await mgm(["signals"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("No source was checked, so mgm cannot say whether anything needs you.");
    expect(result.out).not.toContain("Nothing needs you");
  });

  it("refuses an answer whose org is not a string as bad_answer", async () => {
    site.state.refusals["/api/gui/signals"] = () => json({ type: "signals", org: null, count: 0, top: [], checked: [], unchecked: [] });
    const message = `${ORIGIN} answered /api/gui/signals with something mgm cannot read.`;
    const result = await mgm(["signals", "--org", ORG_A.id]);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: ${message}\n`);
    expect((await mgmJson(["signals"])).body).toEqual({ error: message, code: "bad_answer" });
  });
});

describe("mgm search", () => {
  it("reads the manifest first, searches in its organization and says which", async () => {
    const result = await mgm(["search", "@sez"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Search @sez in ${ORG_A.name} (${ORG_A.id}):`);
    expect(result.out).toMatch(new RegExp(`microgrid\\s+Sezibwa Rentals\\s+/microgrids/${MICROGRID_A}`));
    const paths = site.state.guiCalls.map((c) => c.path);
    expect(paths).toEqual(["/api/gui/manifest", "/api/gui/search"]);
    expect(Object.fromEntries(site.state.guiCalls[1].params)).toEqual({ q: "sez", prefix: "@", org: ORG_A.id });
  });

  it("prints the hits as JSON", async () => {
    const { code, body } = await mgmJson(["search", "@lake", "--org", ORG_B.id]);
    expect(code).toBe(0);
    expect(body).toMatchObject({ org: { id: ORG_B.id }, prefix: "@", query: "lake", hits: [{ kind: "microgrid", id: MICROGRID_B }] });
  });

  it("shows the route's 400 for a query outside its bounds, and asks for a prefix", async () => {
    const result = await mgm(["search", "@a"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe("mgm: Search for 2 to 64 characters after @ or #.\n");
    expect((await mgm(["search", "kampala"])).code).toBe(2);
  });

  it("does not search when the manifest answers for another organization than --org", async () => {
    const result = await mgm(["search", "@sez", "--org", ORG_UNSEEN]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`so its search results are not shown`);
    expect((await mgmJson(["search", "@sez", "--org", ORG_UNSEEN])).body).toMatchObject({ code: "org_mismatch" });
    expect(site.state.guiCalls.map((c) => c.path)).not.toContain("/api/gui/search");
  });

  it("keeps the host's code and status when it refuses the manifest, and does not search", async () => {
    site.state.refusals["/api/gui/manifest"] = () => hostRefusal(429, "gui_rate_limited", "Slow down a little.");
    const suffix = "mgm search reads the manifest first, to know which organization it searches.";
    const result = await mgm(["search", "@sez"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: Slow down a little. ${suffix}\n`);
    expect((await mgmJson(["search", "@sez"])).body).toEqual({ error: `Slow down a little. ${suffix}`, code: "gui_rate_limited", status: 429 });
    expect(site.state.guiCalls.map((c) => c.path)).not.toContain("/api/gui/search");
  });

  it("refuses a manifest without the org fields it reads as bad_answer, for places too", async () => {
    site.state.refusals["/api/gui/manifest"] = () => json({ type: "manifest", contract: "0.2.3" });
    const message = `${ORIGIN} answered /api/gui/manifest with something mgm cannot read.`;
    for (const argv of [["search", "@sez"], ["places"]]) {
      expect((await mgmJson(argv)).body).toEqual({ error: message, code: "bad_answer" });
    }
  });

  it("says why it cannot search when the installation's release has no manifest", async () => {
    site.state.manifest = "unreleased";
    const result = await mgm(["search", "@sez"]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/does not answer \/api\/gui\/manifest .*mgm search reads the manifest first/);
  });
});

describe("refusals, for every read command", () => {
  it.each(COMMANDS)("$name shows a refusal with a code by its text, and --json prints only { error, code, status }", async ({ argv, route }) => {
    site.state.refusals[route] = () => hostRefusal(429, "gui_rate_limited", "Slow down a little.");
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toBe("mgm: Slow down a little.\n");
    const { code, body } = await mgmJson(argv);
    expect(code).toBe(1);
    expect(body).toEqual({ error: "Slow down a little.", code: "gui_rate_limited", status: 429 });
  });

  it.each(COMMANDS)("$name shows middleware's 401 with the login hint and its code", async ({ argv, route }) => {
    site.state.refusals[route] = () => json({ error: "Authentication required", code: "unauthenticated" }, 401);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: Authentication required. ${ORIGIN} did not accept this terminal's sign-in. If it has ended, run: mgm login --url ${ORIGIN}\n`);
    const { body } = await mgmJson(argv);
    expect(body).toMatchObject({ code: "unauthenticated", status: 401 });
  });

  it.each(COMMANDS)("$name shows a 401 without a code with the same hint", async ({ argv, route }) => {
    site.state.refusals[route] = () => json({ error: "Authentication required" }, 401);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: Authentication required. ${ORIGIN} did not accept this terminal's sign-in. If it has ended, run: mgm login --url ${ORIGIN}\n`);
    const { body } = await mgmJson(argv);
    expect(body).toMatchObject({ code: null, status: 401 });
  });

  it.each(COMMANDS)("$name shows a route's { error } without a code as it is", async ({ argv, route }) => {
    site.state.refusals[route] = () => json({ error: "X" }, 403);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toBe("mgm: X\n");
    expect((await mgmJson(argv)).body).toEqual({ error: "X", code: null, status: 403 });
  });

  it.each(COMMANDS)("$name shows a plain-text refusal that is not a 404 with its status", async ({ argv, route }) => {
    site.state.refusals[route] = () => new Response("nope", { status: 409 });
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: ${ORIGIN} refused ${route} (409: nope).\n`);
    expect((await mgmJson(argv)).body).toEqual({ error: `${ORIGIN} refused ${route} (409: nope).`, code: null, status: 409 });
  });

  it.each(COMMANDS)("$name shows a release's plain-text 404 plainly, without a stack trace", async ({ argv, route }) => {
    site.state.unreleased.add(route);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      `${ORIGIN} does not answer ${route} (404: Not available in this MGM release). Its MGM release may not include the command line yet; ask its operator to upgrade.`,
    );
    expect(result.err).not.toMatch(/\n\s+at /);
    const { body } = await mgmJson(argv);
    expect(body).toMatchObject({ code: null, status: 404 });
  });

  it.each(COMMANDS)("$name shows the host's own 5xx refusal by its words and code, without connection advice", async ({ argv, route }) => {
    site.state.refusals[route] = () => hostRefusal(503, "gui_unavailable", "This could not be checked right now.");
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toBe("mgm: This could not be checked right now.\n");
    expect((await mgmJson(argv)).body).toEqual({ error: "This could not be checked right now.", code: "gui_unavailable", status: 503 });
  });

  it.each(COMMANDS)("$name refuses a 200 it cannot read as bad_answer", async ({ argv, route }) => {
    const message = `${ORIGIN} answered ${route} with something mgm cannot read.`;
    // Not JSON (hostGet), then JSON that is not the answer the command reads
    // (typed(), or for search a body that is not an array).
    for (const answer of [() => new Response("x", { status: 200 }), () => json({ type: "other" })]) {
      site.state.refusals[route] = answer;
      const result = await mgm(argv);
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toBe(`mgm: ${message}\n`);
      const { code, body } = await mgmJson(argv);
      expect(code).toBe(1);
      expect(body).toEqual({ error: message, code: "bad_answer" });
    }
  });

  it("shows a 5xx whose JSON says nothing as the installation not answering", async () => {
    site.state.refusals["/api/gui/signals"] = () => json({}, 500);
    const result = await mgm(["signals"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: ${ORIGIN} answered 500. Check the address and your connection, then try again.\n`);
    expect((await mgmJson(["signals"])).body).toEqual({
      error: `${ORIGIN} answered 500. Check the address and your connection, then try again.`,
      code: "unreachable",
    });
  });

  it("shows a 5xx whose JSON has no code, as a proxy's or platform's, as the installation not answering", async () => {
    for (const body of [{ error: "Bad gateway" }, { message: "Gateway timeout" }]) {
      site.state.refusals["/api/gui/signals"] = () => json(body, 502);
      const said = "error" in body ? body.error : body.message;
      const message = `${ORIGIN} answered 502: ${said}. Check the address and your connection, then try again.`;
      expect((await mgm(["signals"])).err).toBe(`mgm: ${message}\n`);
      expect((await mgmJson(["signals"])).body).toEqual({ error: message, code: "unreachable" });
    }
  });

  it("shows any other 5xx as the installation not answering", async () => {
    site.state.refusals["/api/gui/signals"] = () => new Response("<html>Bad gateway</html>", { status: 502 });
    const result = await mgm(["signals"]);
    expect(result.code).toBe(1);
    expect(result.err).toBe(`mgm: ${ORIGIN} answered 502: <html>Bad gateway</html>. Check the address and your connection, then try again.\n`);
    expect((await mgmJson(["signals"])).body).toEqual({
      error: `${ORIGIN} answered 502: <html>Bad gateway</html>. Check the address and your connection, then try again.`,
      code: "unreachable",
    });
  });
});

describe("a person whose rows are all tenant rows", () => {
  beforeEach(() => {
    site.state.person = "tenant";
  });

  it("places lists their own units, and refuses --org", async () => {
    const result = await mgm(["places"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Your account reaches no organization. Your own units:");
    expect(result.out).toContain(UNIT.label);
    const { body } = await mgmJson(["places"]);
    expect(body).toMatchObject({ tenant_only: true, org: null, orgs: [], places: [{ kind: "tenant", id: UNIT.id }] });
    const refused = await mgm(["places", "--org", ORG_A.id]);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err).toBe("mgm: Your account reaches no organization, only your own units, so --org does not apply. Run the command without --org.\n");
    expect((await mgmJson(["places", "--org", ORG_A.id])).body).toMatchObject({ code: "org_mismatch" });
  });

  it.each([
    { name: "view", argv: ["view", "/my"] },
    { name: "actions", argv: ["actions"] },
    { name: "signals", argv: ["signals"] },
    { name: "search", argv: ["search", "@sez"] },
  ])("$name refuses --org as places does, after reading only the manifest", async ({ argv }) => {
    const result = await mgm([...argv, "--org", ORG_A.id]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toBe("mgm: Your account reaches no organization, only your own units, so --org does not apply. Run the command without --org.\n");
    expect((await mgmJson([...argv, "--org", ORG_A.id])).body).toMatchObject({ code: "org_mismatch" });
    expect(site.state.guiCalls.map((c) => c.path)).toEqual(["/api/gui/manifest", "/api/gui/manifest"]);
  });

  it("view shows their own unit's views, about no organization", async () => {
    const result = await mgm(["view", "/my"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Your home");
    expect(result.out).toContain("Organization: none");
    expect(result.out).toMatch(/Used this month:\s+41\.5 kWh/);
    const { body } = await mgmJson(["view", "/my"]);
    expect(body).toMatchObject({ org: null, model: { org: null, view: "tenant.home" } });
    expect((await mgm(["view", "/"])).err).toBe("mgm: This page could not be found.\n");
  });

  it("actions refuses --entity as it refuses --org, after reading only the manifest", async () => {
    const result = await mgm(["actions", "--entity", `microgrid:${MICROGRID_A}`]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toBe("mgm: Your account reaches no organization, only your own units, so --entity does not apply. Run the command without --entity.\n");
    expect((await mgmJson(["actions", "--entity", `microgrid:${MICROGRID_A}`])).body).toMatchObject({ code: "org_mismatch" });
    expect(site.state.guiCalls.map((c) => c.path)).toEqual(["/api/gui/manifest", "/api/gui/manifest"]);
  });

  it("actions shows an empty list", async () => {
    const result = await mgm(["actions"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("No actions. Your account reaches no organization");
    expect((await mgmJson(["actions"])).body).toMatchObject({ org: null, actions: [] });
  });

  it("signals and search show the host's gui_no_access in plain words", async () => {
    for (const argv of [["signals"], ["search", "@sez"]]) {
      const result = await mgm(argv);
      expect(result.code).toBe(1);
      expect(result.err).toBe("mgm: Your account has no organization yet.\n");
      expect((await mgmJson(argv)).body).toEqual({ error: "Your account has no organization yet.", code: "gui_no_access", status: 403 });
    }
    // A tenant's search goes without an organization: the manifest's `org` is their unit.
    expect(site.state.guiCalls.filter((c) => c.path === "/api/gui/search").every((c) => !c.params.has("org"))).toBe(true);
  });
});

describe("the read commands' token and contract", () => {
  it("send the operator token, and only to the installation its file names", async () => {
    for (const { argv } of COMMANDS) expect((await mgm(argv)).code).toBe(0);
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    const stored = await store.readToken(path);
    expect(site.state.guiCalls.length).toBeGreaterThan(0);
    for (const call of site.state.guiCalls) expect(call.authorization).toBe(`Bearer ${stored?.access_token}`);

    await store.writeToken(path, { ...stored!, installation: "https://elsewhere.example.net" });
    const calls = site.state.guiCalls.length;
    const result = await mgm(["places"]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/holds a sign-in to https:\/\/elsewhere\.example\.net/);
    expect(site.state.guiCalls.length).toBe(calls);

    // Refused before a stale token is refreshed, so the refresh token is sent nowhere either.
    const stale = await mgm(["places"], depsFor(site, store, { now: () => Date.now() + 3_590_000 }));
    expect(stale.code).toBe(1);
    expect(stale.err).toMatch(/holds a sign-in to https:\/\/elsewhere\.example\.net/);
    expect(site.state.refreshCalls).toBe(0);
  });

  it("refresh an expiring token under the file's lock first", async () => {
    const result = await mgm(["signals"], depsFor(site, store, { now: () => Date.now() + 3_590_000 }));
    expect(result.code).toBe(0);
    expect(site.state.refreshCalls).toBe(1);
  });

  it("say so when the installation's contract differs, on stderr, and in the JSON", async () => {
    site.state.contract = "0.3.0";
    for (const { argv } of COMMANDS) {
      const result = await mgm(argv);
      expect(result.code).toBe(0);
      expect(result.err).toBe("mgm: This mgm speaks GUI contract 0.2.3, and the installation 0.3.0. Install the mgm from the installation's release.\n");
      const { body } = await mgmJson(argv);
      expect(body).toMatchObject({ contract: { cli: "0.2.3", installation: "0.3.0" }, contract_note: expect.stringContaining("0.3.0") });
    }
  });

  it("refuse an answer they cannot show as text with the contract note, and print it as it came with --json", async () => {
    site.state.contract = "0.3.0";
    // A view from another contract version, without the trail and links this mgm reads.
    const model = { type: "view", view: "x", kind: "record", title: "T", org: ORG_A.id, body: { sections: [] } };
    site.state.refusals["/api/gui/view"] = () => json(model);
    const result = await mgm(["view", "/"]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toMatch(new RegExp(`^mgm: ${escapeRegExp(ORIGIN)} answered mgm view with something mgm cannot show as text \\(.+\\)\\. `));
    expect(result.err).toContain("This mgm speaks GUI contract 0.2.3, and the installation 0.3.0. Install the mgm from the installation's release.");
    expect(result.err).toContain("mgm view --json prints the answer as it came.");
    const { code, body } = await mgmJson(["view", "/"]);
    expect(code).toBe(0);
    expect(body).toMatchObject({ model, contract_note: expect.stringContaining("0.3.0") });
    expect((await mgmJson(["view", "/", "--org", ORG_A.id])).body).toMatchObject({ org: { id: ORG_A.id } });
  });

  it("say they are not signed in when there is no token file", async () => {
    const result = await mgm(["signals", "--url", "https://other.example.org"]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/not signed in to https:\/\/other\.example\.org/);
  });
});

describe("mgm open", () => {
  it("prints the installation's full address for a link and opens it in the browser", async () => {
    const opened: string[] = [];
    const notes: string[] = [];
    const deps = { ...depsFor(site, store, { notes }), openBrowser: async (url: string) => (opened.push(url), true) };
    const result = await mgm(["open", `/microgrids/${MICROGRID_A}?tab=live`], deps);
    expect(result.code).toBe(0);
    expect(result.out).toBe(`${ORIGIN}/microgrids/${MICROGRID_A}?tab=live\n`);
    expect(opened).toEqual([`${ORIGIN}/microgrids/${MICROGRID_A}?tab=live`]);
    expect(notes).toContain("Your browser should be showing it now.");
    // It reads nothing: no request carried the token.
    expect(site.state.guiCalls).toEqual([]);
  });

  it("only prints with --print, and says so when there is no browser", async () => {
    const opened: string[] = [];
    const printed = await mgm(["open", "/", "--print"], { ...depsFor(site, store), openBrowser: async (url) => (opened.push(url), true) });
    expect(printed.out).toBe(`${ORIGIN}/\n`);
    expect(opened).toEqual([]);

    const notes: string[] = [];
    const none = await mgm(["open", "/"], { ...depsFor(site, store, { notes }), openBrowser: async () => false });
    expect(none.code).toBe(0);
    expect(notes.join("\n")).toMatch(/No browser to open here/);
  });

  it("sends no request, even for an address it has no sign-in or alias for", async () => {
    const requests: string[] = [];
    const deps = { ...depsFor(site, store), fetch: async (input: string) => (requests.push(input), new Response(null, { status: 500 })) };
    const result = await mgm(["open", "/my", "--url", "https://other.example.org", "--print"], deps);
    expect(result.code).toBe(0);
    expect(result.out).toBe("https://other.example.org/my\n");
    expect(requests).toEqual([]);
  });

  it("prints JSON, and refuses a link that leaves the installation", async () => {
    const { body } = await mgmJson(["open", "/", "--print"]);
    expect(body).toEqual({ installation: ORIGIN, href: "/", url: `${ORIGIN}/`, opened: false });
    for (const bad of ["//evil.example/x", "/\\evil.example", "https://evil.example/", "microgrids"]) {
      expect((await mgm(["open", bad])).code).toBe(2);
    }
  });
});

describe("the command line's arguments", () => {
  it("refuses an option a command does not take, and a missing or extra argument", async () => {
    expect((await mgm(["whoami", "--org", ORG_A.id])).code).toBe(2);
    expect((await mgm(["places", "--print"])).code).toBe(2);
    expect((await mgm(["signals", "--entity", "microgrid:x"])).code).toBe(2);
    expect((await mgm(["view"])).code).toBe(2);
    expect((await mgm(["places", "extra"])).code).toBe(2);
    expect((await mgm(["open"])).code).toBe(2);
    // whoami and logout took --no-browser silently before the read commands; they refuse it now.
    expect((await mgm(["whoami", "--no-browser"])).code).toBe(2);
    expect((await mgm(["logout", "--no-browser"])).code).toBe(2);
  });

  it("refuses an empty --org before sending anything", async () => {
    for (const org of ["", " "]) {
      const result = await mgm(["places", "--org", org]);
      expect(result.code).toBe(2);
      expect(result.err).toMatch(/--org needs an organization id/);
    }
    expect(site.state.guiCalls).toEqual([]);
  });

  it("lists the read commands in its help", async () => {
    const help = (await mgm(["--help"])).out;
    for (const command of ["places", "view <link>", "actions", "signals", "search <query>", "open <link>", "--org <id>", "--entity <kind>:<id>", "--print"]) {
      expect(help).toContain(command);
    }
  });
});

describe("what reaches the terminal", () => {
  const viewOf = (fields: Record<string, unknown>) =>
    json({ type: "view", view: "x", kind: "record", title: "T", org: ORG_A.id, trail: [], actions: [], links: [], attached: [], body: { sections: [] }, ...fields });

  it("writes control characters and bidi overrides from the installation as visible escapes", async () => {
    site.state.refusals["/api/gui/view"] = () =>
      viewOf({
        title: "\u001b]0;pwned\u0007Today",
        body: { sections: [{ fields: [{ key: "n", label: "Name\u001b[2K", value: { t: "text", text: "a\u202eb\nmgm: fake\u009b" } }] }] },
      });
    const result = await mgm(["view", "/"]);
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(result.out).toContain("\\x1b]0;pwned\\x07Today");
    expect(result.out).toContain("Name\\x1b[2K:");
    expect(result.out).toContain("a\\u202eb\\x0amgm: fake\\x9b");
    // --json escapes them too, C0 as JSON does and the rest as \uNNNN, and decodes to the text as sent.
    const raw = await mgm(["view", "/", "--json"]);
    expect(raw.out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(raw.out).toContain("a\\u202eb\\nmgm: fake\\u009b");
    const body = JSON.parse(raw.out);
    expect(body.model.title).toBe("\u001b]0;pwned\u0007Today");
    expect(body.model.body.sections[0].fields[0].value.text).toBe("a\u202eb\nmgm: fake\u009b");

    site.state.refusals["/api/gui/view"] = () => hostRefusal(403, "gui_no_access", "No\u001b[31m access\u009b\u2066\u007f");
    const refused = await mgm(["view", "/"]);
    expect(refused.err).toBe("mgm: No\\x1b[31m access\\x9b\\u2066\\x7f\n");
    const refusedJson = await mgm(["view", "/", "--json"]);
    expect(refusedJson.out).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(JSON.parse(refusedJson.out).error).toBe("No\u001b[31m access\u009b\u2066\u007f");
  });

  it("quotes a link to pass back to mgm when it holds a character a shell reads", async () => {
    const odd = `/billing?org=${ORG_A.id}&page=2`;
    site.state.refusals["/api/gui/view"] = () =>
      viewOf({
        kind: "collection",
        body: {
          columns: [{ key: "p", label: "Period", type: "text", priority: 1 }],
          rows: [{ id: "p1", href: "/billing/p1?tab=it's", cells: { p: { t: "text", text: "Oct" } }, actions: [] }],
          empty: { title: "None" },
          next: odd,
        },
        attached: [{ title: "Plain", href: "/billing/p2" }],
      });
    const result = await mgm(["view", "/billing"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`More: mgm view '${odd}'`);
    expect(result.out).toContain("'/billing/p1?tab=it'\\''s'");
    expect(result.out).toMatch(/Plain\s+\/billing\/p2\n/);
  });
});

describe("review follow-ups (#348)", () => {
  it("shows a JSON 404 on the manifest as the host's refusal, not as a release without the command line", async () => {
    site.state.refusals["/api/gui/manifest"] = () => hostRefusal(404, "gui_not_found", "This page could not be found.");
    const result = await mgm(["view", "/"]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("This page could not be found.");
    expect(site.state.guiCalls.map((c) => c.path)).toEqual(["/api/gui/manifest"]);
  });

  it("escapes line and paragraph separators, zero-width marks and the byte-order mark", async () => {
    const { terminalSafe, jsonSafe } = await import("../reads-text.ts");
    for (const c of [" ", " ", "​", "‎", "‏", "؜", "﻿"]) {
      expect(terminalSafe(`a${c}b`)).not.toContain(c);
      expect(jsonSafe(JSON.stringify(`a${c}b`))).not.toContain(c);
      expect(JSON.parse(jsonSafe(JSON.stringify(`a${c}b`)))).toBe(`a${c}b`);
    }
  });

  it.each([
    ["a soft hyphen", "\u00ad", "\\xad"],
    ["a combining grapheme joiner", "\u034f", "\\u034f"],
    ["a Mongolian vowel separator", "\u180e", "\\u180e"],
    ["a word joiner", "\u2060", "\\u2060"],
    ["an invisible operator", "\u2064", "\\u2064"],
    ["a variation selector", "\ufe0f", "\\ufe0f"],
    ["a tag character", "\u{e0041}", "\\u{e0041}"],
    ["the cancel tag", "\u{e007f}", "\\u{e007f}"],
  ])("escapes %s in text and in --json, and --json decodes to the same value", async (_name, c, shown) => {
    const { terminalSafe, jsonSafe } = await import("../reads-text.ts");
    expect(terminalSafe(`a${c}b`)).toBe(`a${shown}b`);
    expect(terminalSafe(terminalSafe(`a${c}b`))).toBe(terminalSafe(`a${c}b`));
    const json = jsonSafe(JSON.stringify(`a${c}b`));
    expect(json).not.toContain(c);
    expect(JSON.parse(json)).toBe(`a${c}b`);
  });

  it("writes a tag character in --json as its surrogate pair", async () => {
    const { jsonSafe } = await import("../reads-text.ts");
    expect(jsonSafe(JSON.stringify("\u{e0041}"))).toBe('"\\udb40\\udc41"');
  });

  it("does not call a staff member's catalog with no organization a tenant's", async () => {
    const { actionsText } = await import("../reads-text.ts");
    const lines = actionsText({ installation: ORIGIN, org: null, contract: { cli: "0.2.3", installation: "0.2.3" }, contract_note: null, tenant_only: false, entities: [], actions: [] } as never);
    expect(lines.join("\n")).not.toContain("reaches no organization");
  });

  it("says the version could not be checked when the catalog names none and there is no manifest", async () => {
    site.state.manifest = "unreleased";
    site.state.refusals["/api/gui/catalog"] = () => json({ type: "catalog", org: ORG_A.id, entities: [], actions: [] });
    const { body } = await mgmJson(["actions"]);
    expect(body.contract_note).toBe(UNCHECKED_NOTE);
  });

  it.each([
    [["--entity", `microgrid:${MICROGRID_A}`, "--entity", `microgrid:${MICROGRID_B}`]],
    [["--entity", "a:1", "--entity", "b:2", "--entity", "c:3", "--entity", "d:4", "--entity", "e:5"]],
  ])("refuses --entity outside the catalog's bounds before asking anything (%j)", async (args) => {
    const result = await mgm(["actions", ...args]);
    expect(result.code).toBe(2);
    expect(site.state.guiCalls).toEqual([]);
  });
});
