/**
 * The read commands (#298) against a stand-in installation
 * (fake-installation.ts): for each, an answer, a refusal with a code, a
 * refusal without one (middleware's `{ error }` and a release's plain-text
 * 404), and --json; then a tenant-only person, --org asking for an
 * organization the host does not answer for, and where the token goes.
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
      contract: { cli: "0.2.1", installation: "0.2.1" },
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
    expect(result.out).toMatch(new RegExp(`Export \\(october\\.csv\\)\\s+${ORIGIN}/api/billing/export\\.csv`));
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
});

describe("mgm actions", () => {
  it("lists every action, unavailable ones with the gate's code and copy, and the undecided checks", async () => {
    const result = await mgm(["actions"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Organization: ${ORG_A.name} (${ORG_A.id})`);
    expect(result.out).toContain("billing.create-period  Start a billing period");
    expect(result.out).toContain("risk money · confirm confirm · only a person may start it · repeat safe");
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
    expect(site.state.guiCalls.map((c) => c.path)).not.toContain("/api/gui/search");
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

  it.each(COMMANDS)("$name shows a refusal without a code plainly", async ({ argv, route }) => {
    site.state.refusals[route] = () => json({ error: "Authentication required" }, 401);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^mgm: Authentication required\. https:\/\/mgm\.example\.org did not accept this terminal's sign-in\. If it has ended, run: mgm login --url https:\/\/mgm\.example\.org\n$/);
    const { body } = await mgmJson(argv);
    expect(body).toMatchObject({ code: null, status: 401 });
  });

  it.each(COMMANDS)("$name shows a release's plain-text 404 plainly, without a stack trace", async ({ argv, route }) => {
    site.state.unreleased.add(route);
    const result = await mgm(argv);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`${ORIGIN} does not answer ${route} (404: Not available in this MGM release).`);
    expect(result.err).not.toMatch(/\n\s+at /);
    const { body } = await mgmJson(argv);
    expect(body).toMatchObject({ code: null, status: 404 });
  });

  it("shows a 5xx as the installation not answering", async () => {
    site.state.refusals["/api/gui/signals"] = () => hostRefusal(503, "gui_unavailable", "Signals could not be checked right now.");
    const result = await mgm(["signals"]);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/answered 503: Signals could not be checked right now/);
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
    expect(refused.err).toMatch(/reaches no organization, only your own units/);
  });

  it("view shows their own unit's views, about no organization", async () => {
    const result = await mgm(["view", "/home"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Your home");
    expect(result.out).toContain("Organization: none");
    expect(result.out).toMatch(/Used this month:\s+41\.5 kWh/);
    expect((await mgm(["view", "/"])).err).toBe("mgm: This page could not be found.\n");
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
      expect(result.err).toBe("mgm: This mgm speaks GUI contract 0.2.1, and the installation 0.3.0. Install the mgm from the installation's release.\n");
      const { body } = await mgmJson(argv);
      expect(body).toMatchObject({ contract: { cli: "0.2.1", installation: "0.3.0" }, contract_note: expect.stringContaining("0.3.0") });
    }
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
  });

  it("lists the read commands in its help", async () => {
    const help = (await mgm(["--help"])).out;
    for (const command of ["places", "view <link>", "actions", "signals", "search <query>", "open <link>", "--org <id>", "--entity <kind>:<id>", "--print"]) {
      expect(help).toContain(command);
    }
  });
});
