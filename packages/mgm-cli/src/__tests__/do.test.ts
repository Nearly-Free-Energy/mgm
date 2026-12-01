/**
 * `mgm do` (#299) against the stand-in installation (fake-installation.ts),
 * with a scripted terminal standing in for the person: each level and what
 * --yes may answer; the confirmation sent; where an action may start (by
 * id, or from a view's ref, and never a proposal); billing.close-period
 * from the close checklist through its ceremony; preparing again on a
 * listed 409 as a new round; a lost answer; refusals that are not
 * `{ error, code }`; secrets; a tenant; and the command line's own sign-in
 * only. Last, the command run by Node.js from its sources with piped
 * standard input, which is no terminal.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "../act/terminal.ts";
import { run } from "../cli.ts";
import { login } from "../commands.ts";
import { Store, tokenFilePath } from "../store.ts";
import {
  ORG_A,
  ORIGIN,
  PERIOD,
  catalogEntry,
  closeChecklistHref,
  closePeriodPrepared,
  depsFor,
  fakeInstallation,
  hostRefusal,
  json,
  preparedAction,
  temporaryStore,
} from "./fake-installation.ts";

// terminalFor (act/terminal.ts) answers the scripted terminal that the
// stand-in standard input carries (scriptedStdio); the rule itself is
// step.test.ts's, and the run from sources below meets the real one.
vi.mock("../act/terminal.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../act/terminal.ts")>();
  return { ...actual, terminalFor: (stdin: unknown) => (stdin as { scripted?: Terminal }).scripted ?? null };
});

let store: Store;
let dir: string;
let cleanup: () => Promise<void>;
let site: ReturnType<typeof fakeInstallation>;

beforeEach(async () => {
  ({ store, dir, cleanup } = await temporaryStore());
  site = fakeInstallation();
  await login(depsFor(site, store), { url: ORIGIN });
  site.state.guiCalls.length = 0;
  site.state.requests.length = 0;
});
afterEach(async () => {
  await cleanup();
});

/** A terminal that answers from `answers` in turn (null once they run out: input ended), recording each question. */
function scripted(answers: (string | null)[] = []) {
  const asked: { question: string; secret: boolean }[] = [];
  const next = () => (answers.length > 0 ? answers.shift()! : null);
  const terminal: Terminal = {
    ask: async (question) => {
      asked.push({ question, secret: false });
      return next();
    },
    askSecret: async (question) => {
      asked.push({ question, secret: true });
      return next();
    },
  };
  return { terminal, asked };
}

type Run = { code: number; out: string; err: string; notes: string };

/** Runs `mgm` with `terminal` (none: not interactive) and optional standard input. */
async function mgm(argv: string[], o: { terminal?: Terminal | null; stdin?: string } = {}): Promise<Run> {
  const notes: string[] = [];
  const deps = depsFor(site, store, { notes, terminal: o.terminal ?? null });
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, deps, {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...(o.stdin === undefined ? {} : { input: Readable.from([o.stdin]) }),
  });
  return { code, out: out.join(""), err: err.join(""), notes: notes.join("\n") };
}

const prepareCalls = () => site.state.guiCalls.filter((c) => c.path === "/api/gui/prepare");

/** An action listed in the organization catalog, startable by id, with its prepared answer and route. */
function offer(id: string, title: string, o: { entry?: Record<string, unknown>; prepared?: Record<string, unknown>; answer?: () => Response } = {}) {
  const prepared = preparedAction(id, title, o.prepared ?? {});
  site.state.catalogActions = [
    ...(site.state.catalogActions ?? []),
    catalogEntry(id, title, true, { bind: { path: {}, body: {} }, params: {}, targeted: false, startsFrom: "any", ...o.entry }),
  ];
  site.state.prepared[id] = prepared;
  site.state.routes[`${prepared.method} ${prepared.path}`] = [o.answer ?? (() => json({ message: `${title}: done.` }))];
  return prepared;
}

/** A ceremony with `acknowledgements` and an optional name to type. */
const ceremony = (o: { acknowledgements?: { id: string; label: string }[]; typed?: string; digest?: string } = {}) => ({
  type: "ceremony",
  statement: "What this does.",
  facts: [],
  warnings: [],
  acknowledgements: o.acknowledgements ?? [],
  ...(o.typed === undefined ? {} : { typed: o.typed }),
  ...(o.digest === undefined ? {} : { digest: o.digest }),
});

describe("each level", () => {
  it("runs a none-level action at once, with no prompt and no confirmation, and prepares without provenance", async () => {
    offer("org.update-profile", "Update your profile", { prepared: { confirm: "none", spec: { confirm: "none" }, method: "PATCH", path: "/api/profile" } });
    const { terminal, asked } = scripted();
    const result = await mgm(["do", "org.update-profile", "--input", '{"full_name":"Ann"}'], { terminal });
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toBe("Update your profile: done.\n");
    expect(asked).toEqual([]);
    expect(prepareCalls().map((c) => c.body)).toEqual([{ action: "org.update-profile", params: {} }]);
    expect(site.state.writes).toEqual([
      expect.objectContaining({ method: "PATCH", path: "/api/profile", contentType: "application/json", body: { full_name: "Ann" } }),
    ]);
  });

  it("asks y/N at confirm, sends on yes and sends no confirmation", async () => {
    offer("org.resend-invite", "Resend the invitation");
    const { terminal, asked } = scripted(["y"]);
    const result = await mgm(["do", "org.resend-invite"], { terminal });
    expect(result.code).toBe(0);
    expect(asked).toEqual([{ question: "Send Resend the invitation? [y/N] ", secret: false }]);
    expect(site.state.writes).toHaveLength(1);
    expect(site.state.writes[0].body).toEqual({});
  });

  it("lets --yes answer confirm without a terminal, and refuses without either, sending nothing", async () => {
    offer("org.resend-invite", "Resend the invitation");
    const refused = await mgm(["do", "org.resend-invite"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("asks to be confirmed. Run mgm do in an interactive terminal to answer, or add --yes.");
    expect(site.state.writes).toEqual([]);

    const answered = await mgm(["do", "org.resend-invite", "--yes"]);
    expect(answered.code).toBe(0);
    expect(answered.notes).toContain("Send Resend the invitation? yes (--yes)");
    expect(site.state.writes).toHaveLength(1);
  });

  it("sends nothing when the person answers no", async () => {
    offer("org.resend-invite", "Resend the invitation");
    for (const answer of ["n", "", null]) {
      const result = await mgm(["do", "org.resend-invite"], { terminal: scripted([answer]).terminal });
      expect(result.code).toBe(1);
      expect(result.err).toContain("Not confirmed. Nothing was sent.");
    }
    expect(site.state.writes).toEqual([]);
  });

  it("asks every acknowledgement at confirm too, which --yes does not answer, and needs a terminal for it", async () => {
    offer("org.resend-invite", "Resend the invitation", {
      prepared: { ceremony: ceremony({ acknowledgements: [{ id: "a", label: "The old link stops working" }] }) },
    });
    const refused = await mgm(["do", "org.resend-invite", "--yes"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("asks you to tick each acknowledgement on an interactive terminal, and no flag stands in for that");
    expect(site.state.writes).toEqual([]);

    const { terminal, asked } = scripted(["y", "y"]);
    const result = await mgm(["do", "org.resend-invite", "--yes"], { terminal });
    expect(result.code).toBe(0);
    expect(asked.map((a) => a.question)).toEqual(["Tick: The old link stops working [y/N] ", "Send Resend the invitation? [y/N] "]);
    expect(result.notes).toContain("--yes does not answer this step: confirm it yourself.");
    // A confirm-level route reads no confirmation, so none is sent.
    expect(site.state.writes[0].body).toEqual({});
  });

  for (const level of ["typed", "ceremony"] as const) {
    it(`refuses ${level} without a terminal, --yes or not, and names the page; sends nothing`, async () => {
      offer("billing.delete-period", "Delete period", {
        entry: { targeted: true, startsFrom: undefined },
        prepared: { confirm: level, spec: { confirm: level }, method: "DELETE", path: `/api/billing-periods/${PERIOD}`, ceremony: ceremony({ typed: "October 2026" }) },
      });
      for (const argv of [["do", "billing.delete-period"], ["do", "billing.delete-period", "--yes"]]) {
        const result = await mgm(argv);
        expect(result.code).toBe(1);
        expect(result.err).toContain("asks you to type its name on an interactive terminal, and no flag stands in for that.");
        expect(result.err).toContain(`use the page: ${ORIGIN}/ (mgm actions lists the action)`);
      }
      expect(site.state.writes).toEqual([]);
    });
  }

  it("asks the name and the last question with a terminal even with --yes, and says --yes does not answer it", async () => {
    offer("billing.delete-period", "Delete period", {
      prepared: { confirm: "typed", spec: { confirm: "typed" }, method: "DELETE", path: `/api/billing-periods/${PERIOD}`, ceremony: ceremony({ typed: "October 2026" }) },
    });
    const { terminal, asked } = scripted(["  October 2026 ", "yes"]);
    const result = await mgm(["do", "billing.delete-period", "--yes"], { terminal });
    expect(result.code).toBe(0);
    expect(asked.map((a) => a.question)).toEqual(["Type October 2026 to confirm: ", "Send Delete period? [y/N] "]);
    expect(result.notes).toContain("--yes does not answer this step");
    // The prepared name is sent, not what was typed.
    expect(site.state.writes[0].body).toEqual({ confirmation: { acknowledged: [], typed: "October 2026" } });
  });

  it("still asks the last question of a ceremony with nothing to tick and no name to type", async () => {
    offer("billing.bill-from-readings", "Bill from readings", {
      prepared: { confirm: "ceremony", spec: { confirm: "ceremony" }, ceremony: ceremony({ digest: "d0" }) },
    });
    expect((await mgm(["do", "billing.bill-from-readings", "--yes"])).code).toBe(1);
    const declined = scripted(["n"]);
    expect((await mgm(["do", "billing.bill-from-readings"], { terminal: declined.terminal })).code).toBe(1);
    expect(declined.asked.map((a) => a.question)).toEqual(["Send Bill from readings? [y/N] "]);
    expect(site.state.writes).toEqual([]);

    const result = await mgm(["do", "billing.bill-from-readings"], { terminal: scripted(["y"]).terminal });
    expect(result.code).toBe(0);
    expect(site.state.writes[0].body).toEqual({ confirmation: { digest: "d0", acknowledged: [] } });
  });
});

describe("the confirmation sent", () => {
  const typedCeremony = {
    confirm: "ceremony",
    spec: { confirm: "ceremony" },
    ceremony: ceremony({ acknowledgements: [{ id: "a", label: "First" }, { id: "b", label: "Second" }], typed: "Kisoro", digest: "dg" }),
  };

  it("is built from the prepared ceremony: its digest, every acknowledgement and its name", async () => {
    offer("community.delete-community", "Delete community", { prepared: typedCeremony });
    const result = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "yes", "Kisoro", "y"]).terminal });
    expect(result.code).toBe(0);
    expect(site.state.writes[0].body).toEqual({ confirmation: { digest: "dg", acknowledged: ["a", "b"], typed: "Kisoro" } });
  });

  it("sends nothing for a wrong name or a declined tick", async () => {
    offer("community.delete-community", "Delete community", { prepared: typedCeremony });
    const wrong = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "y", "kisoro", "y"]).terminal });
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain("The name typed does not match. Nothing was sent.");
    const untickd = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "n"]).terminal });
    expect(untickd.code).toBe(1);
    expect(untickd.err).toContain("Not ticked: Second. Nothing was sent.");
    expect(site.state.writes).toEqual([]);
  });

  it("shows the step's statement, facts and warnings first, escaped", async () => {
    offer("community.delete-community", "Delete community", {
      prepared: {
        ...typedCeremony,
        ceremony: { ...typedCeremony.ceremony, facts: [{ label: "Tenants", value: { t: "number", v: 3, text: "3" } }], warnings: ["Unit \u001b[31m4 has a bill"] },
      },
    });
    const result = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "y", "Kisoro", "y"]).terminal });
    expect(result.notes).toContain("Delete community\nWhat this does.\n  Tenants: 3\n  Warning: Unit \\x1b[31m4 has a bill");
  });

  it("says first which installation and organization it is sent to", async () => {
    offer("community.delete-community", "Delete community", { prepared: typedCeremony });
    const result = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "y", "Kisoro", "y"]).terminal });
    expect(result.notes).toContain(`On ${ORIGIN}, ${ORG_A.name} (${ORG_A.id}):\nDelete community\n`);
  });

  it("refuses a step whose name the terminal cannot show as it is, and sends nothing", async () => {
    offer("community.delete-community", "Delete community", {
      prepared: { ...typedCeremony, ceremony: { ...typedCeremony.ceremony, typed: "Kis‮oro" } },
    });
    const result = await mgm(["do", "community.delete-community"], { terminal: scripted(["y", "y", "x", "y"]).terminal });
    expect(result.code).toBe(1);
    expect(result.err).toContain("the terminal cannot show it as it is. Use the page");
    expect(site.state.writes).toEqual([]);
  });
});

describe("where an action starts", () => {
  it("refuses by id an action that starts from a view, and one not targeted from an installation that predates startsFrom", async () => {
    offer("billing.close-period", "Close period", { entry: { startsFrom: "view" } });
    offer("billing.mark-paid", "Mark paid", { entry: { startsFrom: undefined, targeted: false } });
    for (const id of ["billing.close-period", "billing.mark-paid"]) {
      const result = await mgm(["do", id, "--yes", "--json"]);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.out)).toMatchObject({ code: "needs_view" });
      expect(JSON.parse(result.out).error).toContain(`then mgm do ${id} --from <link>`);
    }
    expect(prepareCalls()).toEqual([]);
  });

  it("runs by id an action not targeted that may start anywhere", async () => {
    offer("community.create-community", "Create community", { prepared: { confirm: "none", spec: { confirm: "none" } } });
    expect((await mgm(["do", "community.create-community", "--input", '{"name":"Kisoro"}'])).code).toBe(0);
    expect(site.state.writes[0].body).toEqual({ name: "Kisoro" });
  });

  it("asks for the records an action binds, refuses one unavailable, and one not listed", async () => {
    offer("community.update-tenant", "Update tenant", { entry: { params: undefined, bind: { path: { tenantId: "tenant" }, body: {} } } });
    const bound = await mgm(["do", "community.update-tenant"]);
    expect(bound.code).toBe(2);
    expect(bound.err).toContain("needs the record it acts on: --entity tenant:<id>.");
    // A kind is the installation's text, so it is printed as one shell word.
    offer("community.update-odd", "Update odd", { entry: { params: undefined, bind: { path: { id: "tenant;id" }, body: {} } } });
    expect((await mgm(["do", "community.update-odd"])).err).toContain("--entity 'tenant;id:'<id>.");
    site.state.catalogActions = [catalogEntry("billing.import", "Import readings", false, { bind: { path: {}, body: {} }, params: {} })];
    const unavailable = await mgm(["do", "billing.import"]);
    expect(unavailable.err).toContain("Import readings is not available now. Billing is turned off for this organization. (gui_plugin_off)");
    const missing = await mgm(["do", "billing.nothing"]);
    expect(missing.err).toContain("billing.nothing is not an action you can run here.");
    expect(prepareCalls()).toEqual([]);
  });

  it("looks in the installation's catalog for an action no organization holds, and runs it for a super admin", async () => {
    // A super admin of an installation with no organization yet is refused the manifest and the organization catalog (403 gui_no_access).
    site.state.person = "none";
    site.state.installationCatalog = [catalogEntry("org.create-organization", "Create organization", true, { bind: { path: {}, body: {} }, params: {}, targeted: false, startsFrom: "any", installation: "only" })];
    site.state.prepared["org.create-organization"] = preparedAction("org.create-organization", "Create organization", { confirm: "none", spec: { confirm: "none" }, path: "/api/organizations" });
    site.state.routes["POST /api/organizations"] = [() => json({ message: "Created." }, 201)];
    const result = await mgm(["do", "org.create-organization", "--input", '{"name":"New"}', "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ org: null, action: "org.create-organization", result: { message: "Created." } });
    expect(site.state.guiCalls.find((c) => c.path === "/api/gui/catalog" && c.params.get("scope") === "installation")).toBeTruthy();
  });

  it("shows the no-organization refusal to staff with no organization whom the installation's catalog refuses too", async () => {
    site.state.person = "none";
    const result = await mgm(["do", "org.create-organization", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ code: "gui_no_access", error: "Your account has no organization yet." });
    expect(site.state.guiCalls.find((c) => c.path === "/api/gui/catalog" && c.params.get("scope") === "installation")).toBeTruthy();
    expect(prepareCalls()).toEqual([]);
  });

  it("tells a tenant there are no actions, after the installation's catalog refuses them too", async () => {
    site.state.person = "tenant";
    const result = await mgm(["do", "billing.close-period", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ code: "no_actions", error: "No actions. Your account reaches no organization, and the views of your own units offer none." });
    expect(prepareCalls()).toEqual([]);
  });

  it("refuses a keyed action, as a guard, by id and when prepare says so", async () => {
    offer("billing.create-rate-schedule", "Create rate schedule", { entry: { repeat: "keyed" } });
    const listed = await mgm(["do", "billing.create-rate-schedule", "--yes"]);
    expect(listed.err).toContain("repeats by key, which this mgm cannot send yet");
    offer("billing.revise-rate-schedule", "Revise rate schedule", { prepared: { repeat: "keyed" } });
    const prepared = await mgm(["do", "billing.revise-rate-schedule", "--yes"]);
    expect(prepared.err).toContain("repeats by key");
    expect(site.state.writes).toEqual([]);
  });

  describe("from a view", () => {
    const VIEW = `/microgrids/${ORG_A.id}/things`;
    const ref = (o: Record<string, unknown> = {}) => ({ action: "billing.mark-paid", params: { lineItemId: "li-1" }, label: "Mark paid", enabled: true, ...o });
    beforeEach(() => {
      offer("billing.mark-paid", "Mark paid", { entry: { startsFrom: "view" } });
    });

    it("runs a ref from the view's rows, with its params and prefill sent to prepare", async () => {
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: {
          columns: [],
          rows: [{ id: "r1", cells: {}, actions: [ref({ prefill: { method: "cash" } })] }],
          empty: { title: "None" },
        },
      };
      const result = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--yes"]);
      expect(result.code).toBe(0);
      expect(prepareCalls()[0].body).toEqual({ action: "billing.mark-paid", params: { lineItemId: "li-1" }, body: { method: "cash" } });
    });

    it("picks among several refs by --param, and refuses an ambiguous, a disabled and a proposed one", async () => {
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "record",
        title: "Things",
        org: ORG_A.id,
        body: { sections: [] },
        actions: [
          ref(),
          ref({ params: { lineItemId: "li-2" } }),
          ref({ params: { lineItemId: "li-3" }, enabled: false, reason: "Already paid." }),
          ref({ params: { lineItemId: "li-4" }, provenance: { by: "assistant", at: "2026-11-30T10:00:00Z" } }),
        ],
      };
      const ambiguous = await mgm(["do", "billing.mark-paid", "--from", VIEW]);
      expect(ambiguous.code).toBe(2);
      expect(ambiguous.err).toContain("offers billing.mark-paid more than once");
      const disabled = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=LI-3"]);
      expect(disabled.err).toContain("Mark paid is not available now: Already paid.");
      const proposed = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-4", "--json"]);
      expect(JSON.parse(proposed.out)).toMatchObject({ code: "proposal_ref" });
      expect(JSON.parse(proposed.out).error).toContain(`review it on the page: ${ORIGIN}${VIEW}`);
      const none = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-9"]);
      expect(none.err).toContain("No control of it in this view matches every --param and --label given");
      expect(prepareCalls()).toEqual([]);

      const picked = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-2", "--yes"]);
      expect(picked.code).toBe(0);
      expect(prepareCalls().map((c) => c.body)).toEqual([{ action: "billing.mark-paid", params: { lineItemId: "li-2" } }]);
    });

    it("lists every ref of the view in mgm view, each with its command", async () => {
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: {
          columns: [],
          rows: [
            { id: "r1", cells: {}, actions: [ref()] },
            { id: "r2", cells: {}, actions: [ref({ params: { lineItemId: "li-2" }, enabled: false, reason: "Already paid." })] },
            { id: "r3", cells: {}, actions: [ref({ params: { lineItemId: "li-4" }, provenance: { by: "watcher", at: "2026-11-30T10:00:00Z" } })] },
          ],
          empty: { title: "None", action: { action: "billing.create-period", params: {}, label: "Start a period", enabled: true } },
        },
      };
      const result = await mgm(["view", VIEW]);
      expect(result.out).toContain("Actions in this view:");
      expect(result.out).toMatch(/Mark paid\s+billing\.mark-paid\s+mgm do billing\.mark-paid --from \S+ --param lineItemId=li-1/);
      expect(result.out).toMatch(/Mark paid\s+billing\.mark-paid\s+not now: Already paid\./);
      expect(result.out).toMatch(/Mark paid\s+billing\.mark-paid\s+proposed: review it on the page/);
      expect(result.out).toMatch(/Start a period\s+billing\.create-period\s+mgm do billing\.create-period --from \S+$/m);
    });

    it("picks between two refs with the same params by --label, lists each with its --label, and sends the use-the-page answer for twins", async () => {
      // As the period review offers a row's bill: two refs of one action, one lineItemId, different labels and prefill.
      const regenerate = ref({ label: "Regenerate from edge data", prefill: { source: "edge" } });
      const manual = ref({ label: "Switch to manual entry", prefill: { source: "manual" } });
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: { columns: [], rows: [{ id: "r1", cells: {}, actions: [regenerate, manual] }], empty: { title: "None" } },
      };
      const listing = await mgm(["view", VIEW]);
      expect(listing.out).toMatch(/Regenerate from edge data\s+billing\.mark-paid\s+mgm do billing\.mark-paid --from \S+ --param lineItemId=li-1 --label 'Regenerate from edge data'/);
      expect(listing.out).toMatch(/Switch to manual entry\s+billing\.mark-paid\s+mgm do billing\.mark-paid --from \S+ --param lineItemId=li-1 --label 'Switch to manual entry'/);

      const ambiguous = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-1"]);
      expect(ambiguous.code).toBe(2);
      expect(ambiguous.err).toContain("Switch to manual entry: --param lineItemId=li-1 --label 'Switch to manual entry'");
      expect(prepareCalls()).toEqual([]);

      const picked = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-1", "--label", "switch to manual entry", "--yes"]);
      expect(picked.code).toBe(0);
      expect(prepareCalls().map((c) => c.body)).toEqual([{ action: "billing.mark-paid", params: { lineItemId: "li-1" }, body: { source: "manual" } }]);
      expect((await mgm(["do", "billing.mark-paid", "--label", "x"])).code).toBe(2);

      // Twins in params and label: nothing on the command line picks one.
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: { columns: [], rows: [{ id: "r1", cells: {}, actions: [regenerate, { ...regenerate, prefill: { source: "other" } }] }], empty: { title: "None" } },
      };
      const twins = await mgm(["view", VIEW]);
      expect(twins.out).toMatch(/Regenerate from edge data\s+billing\.mark-paid\s+use the page: another control here is the same/);
      expect(twins.out).not.toContain("mgm do billing.mark-paid");
    });

    it("prints every word an installation chose as one shell word: the action id, each --param and the --label", async () => {
      const hostile = ref({ action: "billing.mark-paid;touch /tmp/p", params: { lineItemId: "li-1$(id)" } });
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: { columns: [], rows: [{ id: "r1", cells: {}, actions: [hostile, ref({ action: hostile.action })] }], empty: { title: "None" } },
      };
      const listing = await mgm(["view", VIEW]);
      expect(listing.out).toContain(`mgm do 'billing.mark-paid;touch /tmp/p' --from ${VIEW} --param 'lineItemId=li-1$(id)'`);
      expect(listing.out).not.toMatch(/mgm do billing\.mark-paid;/);

      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: {
          columns: [],
          rows: [{ id: "r1", cells: {}, actions: [ref({ params: { lineItemId: "li-1;id" } }), ref({ params: { lineItemId: "li-1;id" }, label: "Pay now's" })] }],
          empty: { title: "None" },
        },
      };
      const ambiguous = await mgm(["do", "billing.mark-paid", "--from", VIEW]);
      expect(ambiguous.code).toBe(2);
      expect(ambiguous.err).toContain("--param 'lineItemId=li-1;id' --label 'Pay now'\\''s'");
      expect(prepareCalls()).toEqual([]);
    });

    it("joins a value that starts with - to its flag, which the parser takes then, and quotes a leading =", async () => {
      site.state.views[VIEW] = {
        view: "billing.things",
        kind: "collection",
        title: "Things",
        org: ORG_A.id,
        body: { columns: [], rows: [{ id: "r1", cells: {}, actions: [ref({ label: "-Pay" }), ref({ label: "=ls" })] }], empty: { title: "None" } },
      };
      const listing = await mgm(["view", VIEW]);
      expect(listing.out).toContain("--param lineItemId=li-1 --label=-Pay");
      expect(listing.out).toContain("--param lineItemId=li-1 --label '=ls'");
      const picked = await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "lineItemId=li-1", "--label=-Pay", "--yes"]);
      expect(picked.code).toBe(0);
    });

    it("takes --param only with --from, and --from not with --entity", async () => {
      expect((await mgm(["do", "billing.mark-paid", "--param", "a=b"])).code).toBe(2);
      expect((await mgm(["do", "billing.mark-paid", "--from", VIEW, "--entity", "tenant:x"])).code).toBe(2);
      expect((await mgm(["do", "billing.mark-paid", "--from", VIEW, "--param", "nothing"])).err).toContain("--param takes <name>=<value>");
    });
  });
});

describe("billing.close-period from the close checklist", () => {
  beforeEach(() => {
    site.state.prepared["billing.close-period"] = closePeriodPrepared();
    site.state.routes[`POST /api/billing-periods/${PERIOD}/close`] = [() => json({ message: "Closed October 2026.", href: `/microgrids/x/billing/${PERIOD}`, signals: true })];
  });

  it("is listed by mgm view with its command, and runs from the checklist's ref through its ceremony", async () => {
    const listed = await mgm(["view", closeChecklistHref]);
    expect(listed.out).toContain(`Close period  billing.close-period  mgm do billing.close-period --from ${closeChecklistHref}`);

    const { terminal, asked } = scripted(["y", "October 2026", "y"]);
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref], { terminal });
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toBe(`Closed October 2026.\nSee: mgm view /microgrids/x/billing/${PERIOD}\n`);
    expect(result.notes).toContain("Close period\nClose October 2026. Its bills become final and cannot be changed.\n  Total billed: UGX 4,216,800\n  Warning: 1 tenant has no bill for October 2026.");
    expect(asked.map((a) => a.question)).toEqual(["Tick: Tenants with no bill get none for this period [y/N] ", "Type October 2026 to confirm: ", "Send Close period? [y/N] "]);
    expect(prepareCalls().map((c) => c.body)).toEqual([{ action: "billing.close-period", params: { periodId: PERIOD } }]);
    expect(site.state.writes).toEqual([
      expect.objectContaining({
        method: "POST",
        path: `/api/billing-periods/${PERIOD}/close`,
        body: { confirmation: { digest: "digest-1", acknowledged: ["tenants_without_bill"], typed: "October 2026" } },
      }),
    ]);
  });

  it("prints the route's answer as JSON with --json, and still asks every question", async () => {
    const { terminal, asked } = scripted(["y", "October 2026", "y"]);
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref, "--json"], { terminal });
    expect(asked).toHaveLength(3);
    expect(JSON.parse(result.out)).toEqual({
      installation: ORIGIN,
      org: { id: ORG_A.id, name: ORG_A.name },
      contract: { cli: "0.2.3", installation: "0.2.3" },
      contract_note: null,
      action: "billing.close-period",
      title: "Close period",
      method: "POST",
      path: `/api/billing-periods/${PERIOD}/close`,
      result: { message: "Closed October 2026.", href: `/microgrids/x/billing/${PERIOD}`, signals: true },
    });
  });
});

describe("preparing again (ADR-006 decision 10)", () => {
  const CLOSE = `POST /api/billing-periods/${PERIOD}/close`;
  const changed = () => json({ error: "The totals changed since you reviewed them.", code: "billing_period_totals_changed" }, 409);
  beforeEach(() => {
    site.state.prepared["billing.close-period"] = [closePeriodPrepared("digest-1"), closePeriodPrepared("digest-2", "2 tenants have no bill.")];
    site.state.routes[CLOSE] = [changed, () => json({ message: "Closed October 2026." })];
  });

  it("shows a listed 409 as a new round with the route's message, ticks and name asked afresh, and sends its new confirmation", async () => {
    const { terminal, asked } = scripted(["y", "October 2026", "y", "y", "October 2026", "y"]);
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref], { terminal });
    expect(result.code).toBe(0);
    expect(asked).toHaveLength(6);
    expect(result.notes).toContain("Note: The totals changed since you reviewed them.\nClose October 2026.");
    expect(result.notes).toContain("Warning: 2 tenants have no bill.");
    expect(site.state.writes.map((w) => (w.body as { confirmation: { digest: string } }).confirmation.digest)).toEqual(["digest-1", "digest-2"]);
    // Prepared again with the same ref.
    expect(prepareCalls().map((c) => c.body)).toEqual([
      { action: "billing.close-period", params: { periodId: PERIOD } },
      { action: "billing.close-period", params: { periodId: PERIOD }, body: {} },
    ]);
  });

  it("sends nothing in the new round until it is answered", async () => {
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref], { terminal: scripted(["y", "October 2026", "y"]).terminal });
    expect(result.code).toBe(1);
    expect(site.state.writes).toHaveLength(1);
  });

  it("ends with the route's 409 when the new round cannot be asked: --yes answers only the first", async () => {
    offer("org.resend-invite", "Resend the invitation", { prepared: { prepareAgainOn: ["invite_changed"] } });
    site.state.prepared["org.resend-invite"] = [
      preparedAction("org.resend-invite", "Resend the invitation", { prepareAgainOn: ["invite_changed"] }),
      preparedAction("org.resend-invite", "Resend the invitation", { prepareAgainOn: ["invite_changed"] }),
    ];
    site.state.routes["POST /api/things"] = [() => json({ error: "The invitation changed.", code: "invite_changed" }, 409)];
    const result = await mgm(["do", "org.resend-invite", "--yes", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ code: "invite_changed", status: 409 });
    expect(JSON.parse(result.out).error).toContain("which needs an interactive terminal; nothing more was sent");
    expect(site.state.writes).toHaveLength(1);
  });

  it("ends on the plugin gate's 409, which no action lists", async () => {
    site.state.routes[CLOSE] = [() => json({ error: "Billing is turned off for this organization.", code: "billing_disabled" }, 409)];
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref, "--json"], { terminal: scripted(["y", "October 2026", "y"]).terminal });
    expect(JSON.parse(result.out)).toMatchObject({ code: "billing_disabled", status: 409, error: "Billing is turned off for this organization." });
    expect(prepareCalls()).toHaveLength(1);
    expect(site.state.writes).toHaveLength(1);
  });

  it("ends with the new prepare's refusal, or with the route's 409 when another action comes back", async () => {
    site.state.prepared["billing.close-period"] = [closePeriodPrepared(), closePeriodPrepared()];
    let n = 0;
    site.state.prepared["billing.close-period"] = () => (n++ === 0 ? json(closePeriodPrepared()) : hostRefusal(409, "gui_action_refused", "This period is closed."));
    const refused = await mgm(["do", "billing.close-period", "--from", closeChecklistHref, "--json"], { terminal: scripted(["y", "October 2026", "y"]).terminal });
    expect(JSON.parse(refused.out)).toMatchObject({ code: "gui_action_refused", error: "This period is closed." });

    n = 0;
    site.state.routes[CLOSE] = [changed];
    site.state.prepared["billing.close-period"] = () =>
      json(n++ === 0 ? closePeriodPrepared() : { ...closePeriodPrepared(), confirm: "ceremony", path: `/api/billing-periods/${PERIOD}/other` });
    const other = await mgm(["do", "billing.close-period", "--from", closeChecklistHref, "--json"], { terminal: scripted(["y", "October 2026", "y"]).terminal });
    expect(JSON.parse(other.out)).toMatchObject({ code: "billing_period_totals_changed", status: 409 });
    expect(site.state.writes).toHaveLength(2);
  });

  it("never matches a 409 without a code, whatever its error says", async () => {
    offer("org.resend-invite", "Resend the invitation", { prepared: { prepareAgainOn: ["Conflict"] }, answer: () => json({ error: "Conflict" }, 409) });
    const result = await mgm(["do", "org.resend-invite", "--yes", "--json"]);
    expect(JSON.parse(result.out)).toEqual({ error: `${ORIGIN} refused Resend the invitation (409: Conflict).`, code: null, status: 409 });
    expect(prepareCalls()).toHaveLength(1);
  });
});

describe("answers", () => {
  it("sends exactly one request when the answer is lost, exits 3 and names where to check", async () => {
    offer("org.resend-invite", "Resend the invitation");
    site.state.loseAnswer = true;
    const result = await mgm(["do", "org.resend-invite", "--yes", "--json"]);
    expect(result.code).toBe(3);
    const body = JSON.parse(result.out);
    expect(body.code).toBe("answer_lost");
    expect(body.error).toContain("It was sent once, and mgm will not send it again. Check: mgm actions.");
    expect(body.error).toContain("Sending it again may write a second time");
    expect(site.state.writes).toHaveLength(1);
  });

  it("words a lost answer of a safe action by ADR-006 decision 11, and names the view it started from", async () => {
    site.state.prepared["billing.close-period"] = closePeriodPrepared();
    site.state.routes[`POST /api/billing-periods/${PERIOD}/close`] = [() => json({ error: "Internal error", code: "billing_failed" }, 500)];
    const result = await mgm(["do", "billing.close-period", "--from", closeChecklistHref], { terminal: scripted(["y", "October 2026", "y"]).terminal });
    expect(result.code).toBe(3);
    expect(result.err).toContain(`Check: mgm view ${closeChecklistHref}.`);
    expect(result.err).toContain("Sending it again writes nothing more, but its answer may differ from the first (a 404, a 409 or no_op)");
    expect(site.state.writes).toHaveLength(1);
  });

  it("reads the gate's unavailable 503 as refused, a redirect and a refused connection as not sent, and a 204 as done", async () => {
    offer("org.resend-invite", "Resend the invitation");
    const answers: (() => Response)[] = [
      () => json({ error: "Could not verify whether Billing is enabled. Retry the request.", code: "billing_gate_unavailable" }, 503),
      () => new Response(null, { status: 308, headers: { location: "https://mgm.example.net/api/things" } }),
      () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
      },
      () => new Response(null, { status: 204 }),
    ];
    const results: Run[] = [];
    for (const answer of answers) {
      site.state.routes["POST /api/things"] = [answer];
      results.push(await mgm(["do", "org.resend-invite", "--yes", "--json"]));
    }
    expect(results.map((r) => r.code)).toEqual([1, 1, 1, 0]);
    expect(JSON.parse(results[0].out)).toMatchObject({ code: "billing_gate_unavailable", status: 503 });
    expect(JSON.parse(results[1].out)).toMatchObject({ code: "not_sent" });
    expect(JSON.parse(results[1].out).error).toContain("answered 308, a redirect to https://mgm.example.net/api/things, so the route did not run");
    expect(JSON.parse(results[2].out).error).toContain("could not be reached (ECONNREFUSED)");
    expect(JSON.parse(results[3].out)).toMatchObject({ result: {} });
    expect(results[3].out).not.toContain("error");
  });

  it("reports a plain-text 404 from prepare or the route as the release not offering it", async () => {
    offer("org.resend-invite", "Resend the invitation", { answer: () => new Response("Not available in this MGM release", { status: 404 }) });
    const route = await mgm(["do", "org.resend-invite", "--yes"]);
    expect(route.err).toContain(`${ORIGIN} does not offer Resend the invitation in its MGM release (404: Not available in this MGM release); ask its operator to upgrade.`);
    site.state.unreleased.add("/api/gui/prepare");
    const prepare = await mgm(["do", "org.resend-invite", "--yes"]);
    expect(prepare.err).toContain(`${ORIGIN} does not answer /api/gui/prepare (404: Not available in this MGM release). Its MGM release may not include the command line yet`);
  });

  it("says to run mgm login on a 401, with or without a code, from prepare or the route", async () => {
    offer("org.resend-invite", "Resend the invitation");
    for (const answer of [json({ error: "Authentication required", code: "unauthenticated" }, 401), json({ error: "Authentication required" }, 401)]) {
      site.state.routes["POST /api/things"] = [() => answer.clone()];
      const result = await mgm(["do", "org.resend-invite", "--yes"]);
      expect(result.err).toContain(`did not accept this terminal's sign-in. If it has ended, run: mgm login --url ${ORIGIN}`);
    }
    site.state.refusals["/api/gui/prepare"] = () => json({ error: "Authentication required" }, 401);
    const prepare = await mgm(["do", "org.resend-invite", "--yes"]);
    expect(prepare.err).toContain(`run: mgm login --url ${ORIGIN}`);
  });

  it("shows a route's field refusal, and refuses a prepared answer it cannot read before sending", async () => {
    offer("org.resend-invite", "Resend the invitation", { answer: () => json({ error: "Enter an email address.", code: "invalid_body", field: "email" }, 400) });
    expect((await mgm(["do", "org.resend-invite", "--yes"])).err).toContain("Enter an email address. (field email)");
    for (const bad of [
      { ...preparedAction("org.resend-invite", "Resend the invitation"), path: "/api/../admin" },
      { ...preparedAction("org.resend-invite", "Resend the invitation"), confirm: "none" },
      preparedAction("org.other", "Another"),
      // A typed or ceremony step with no ceremony, a typed one with no name to type, and a file at either level.
      preparedAction("org.resend-invite", "Resend the invitation", { confirm: "typed", spec: { confirm: "typed" }, ceremony: null }),
      preparedAction("org.resend-invite", "Resend the invitation", { confirm: "ceremony", spec: { confirm: "ceremony" }, ceremony: null }),
      preparedAction("org.resend-invite", "Resend the invitation", { confirm: "typed", spec: { confirm: "typed" }, ceremony: ceremony() }),
      preparedAction("org.resend-invite", "Resend the invitation", { spec: { file: { field: "f", label: "F", accept: ["text/csv"], maxBytes: 1e15 + 0.5 } } }),
      preparedAction("org.resend-invite", "Resend the invitation", {
        confirm: "ceremony",
        spec: { confirm: "ceremony", file: { field: "f", label: "F", accept: ["text/csv"], maxBytes: 10 } },
        ceremony: ceremony({ typed: "x" }),
      }),
    ]) {
      site.state.prepared["org.resend-invite"] = bad;
      const result = await mgm(["do", "org.resend-invite", "--yes", "--json"]);
      expect(JSON.parse(result.out)).toMatchObject({ code: "bad_answer" });
    }
    expect(site.state.writes).toHaveLength(1);
  });
});

describe("values and secrets", () => {
  const secretInput = {
    type: "object",
    properties: { host: { type: "string" }, password: { type: "string", writeOnly: true, title: "EMS password" } },
    required: ["host", "password"],
  };
  const SECRET = "s3cret-Kampala-42";
  let prepareBodies: unknown[];

  function offerSecret(o: { prepareWithValues?: true; answer?: () => Response } = {}) {
    offer("metering.check-connection", "Check connection", {
      prepared: { spec: { input: secretInput }, ...(o.prepareWithValues ? { prepareWithValues: true } : {}), prepareAgainOn: ["connection_changed"] },
      ...(o.answer ? { answer: o.answer } : {}),
    });
    prepareBodies = [];
    const prepared = site.state.prepared["metering.check-connection"] as Record<string, unknown>;
    site.state.prepared["metering.check-connection"] = (request) => {
      prepareBodies.push(request);
      return json(prepared);
    };
  }

  const everything = (result: Run) => [result.out, result.err, result.notes, JSON.stringify(prepareBodies), JSON.stringify(site.state.guiCalls.map((c) => c.body))].join("\n");

  it("takes a secret from --input-file, sends it to the route only, and never prints it", async () => {
    offerSecret({ prepareWithValues: true });
    const file = path.join(dir, "values.json");
    await writeFile(file, JSON.stringify({ host: "ems.local", password: SECRET }), { mode: 0o600 });
    const result = await mgm(["do", "metering.check-connection", "--input-file", file, "--yes", "--json"]);
    expect(result.code).toBe(0);
    expect(site.state.writes[0].body).toEqual({ host: "ems.local", password: SECRET });
    // Prepared again with the values, less the secret.
    expect(prepareBodies).toEqual([
      { action: "metering.check-connection", params: {} },
      { action: "metering.check-connection", params: {}, body: { host: "ems.local" } },
    ]);
    expect(everything(result)).not.toContain(SECRET);
  });

  it("asks a required secret without echo when it is not given, and keeps it out of the re-prepare after a listed 409", async () => {
    let n = 0;
    offerSecret({ answer: () => (n++ === 0 ? json({ error: "The connection changed.", code: "connection_changed" }, 409) : json({ message: "Connected." })) });
    const { terminal, asked } = scripted([SECRET, "y", "y"]);
    const result = await mgm(["do", "metering.check-connection", "--input", '{"host":"ems.local"}'], { terminal });
    expect(result.code).toBe(0);
    expect(asked[0]).toEqual({ question: "EMS password (not shown): ", secret: true });
    expect(site.state.writes.map((w) => w.body)).toEqual([
      { host: "ems.local", password: SECRET },
      { host: "ems.local", password: SECRET },
    ]);
    expect(prepareBodies[1]).toEqual({ action: "metering.check-connection", params: {}, body: { host: "ems.local" } });
    expect(everything(result)).not.toContain(SECRET);
  });

  it("never shows any of a malformed --input-file, where JSON.parse's message would quote it", async () => {
    offerSecret();
    const file = path.join(dir, "broken.json");
    // Unquoted, so the parser's message would quote the text around it.
    await writeFile(file, `{"host": "h", "password": ${SECRET}}`, { mode: 0o600 });
    for (const json of [false, true]) {
      const result = await mgm(["do", "metering.check-connection", "--input-file", file, "--yes", ...(json ? ["--json"] : [])]);
      expect(result.code).toBe(2);
      expect(`${result.out}\n${result.err}`).toContain(`${file} is not valid JSON.`);
      for (const piece of [SECRET, SECRET.slice(0, 8), SECRET.slice(-8)]) expect(everything(result)).not.toContain(piece);
    }
    expect(site.state.writes).toEqual([]);
  });

  it("refuses a secret given on the command line, and asks for none without a terminal", async () => {
    offerSecret();
    const argv = await mgm(["do", "metering.check-connection", "--input", JSON.stringify({ host: "h", password: SECRET }), "--yes"]);
    expect(argv.code).toBe(2);
    expect(argv.err).toContain("password is secret, and a command line shows in the process list and shell history.");
    expect(argv.err).not.toContain(SECRET);
    const noTerminal = await mgm(["do", "metering.check-connection", "--input", '{"host":"h"}', "--yes"]);
    expect(noTerminal.err).toContain("needs password, a secret. Give it in a file with --input-file");
    expect(site.state.writes).toEqual([]);
    expect(JSON.stringify(prepareBodies)).not.toContain(SECRET);
  });

  it("refuses --input-file - where a terminal must answer, and takes it where none must", async () => {
    offer("billing.delete-period", "Delete period", {
      prepared: { confirm: "typed", spec: { confirm: "typed" }, method: "DELETE", path: `/api/billing-periods/${PERIOD}`, ceremony: ceremony({ typed: "October 2026" }) },
    });
    const typed = await mgm(["do", "billing.delete-period", "--input-file", "-"], { stdin: "{}", terminal: scripted(["October 2026", "y"]).terminal });
    expect(typed.code).toBe(2);
    expect(typed.err).toContain("--input-file - reads the values from standard input, so there is no terminal to confirm Delete period on.");
    expect(site.state.writes).toEqual([]);

    offer("org.update-profile", "Update your profile", { prepared: { confirm: "none", spec: { confirm: "none" }, method: "PATCH", path: "/api/profile" } });
    const none = await mgm(["do", "org.update-profile", "--input-file", "-"], { stdin: '{"full_name":"Ann"}' });
    expect(none.code).toBe(0);
    expect(site.state.writes[0].body).toEqual({ full_name: "Ann" });
  });

  it("refuses values that are not one JSON object", async () => {
    offer("org.update-profile", "Update your profile");
    expect((await mgm(["do", "org.update-profile", "--input", "[1]"])).err).toContain("--input must be one JSON object");
    expect((await mgm(["do", "org.update-profile", "--input", "{"])).err).toContain("--input is not valid JSON");
    expect((await mgm(["do", "org.update-profile", "--input", "{}", "--input-file", "x"])).code).toBe(2);
    expect(prepareCalls()).toEqual([]);
  });

  it("sends a file as multipart with that field alone, after checking its type and size", async () => {
    offer("billing.upload-invoice-logo", "Upload logo", {
      prepared: { spec: { file: { field: "logo", label: "Logo", accept: ["image/png"], maxBytes: 100 } }, path: "/api/invoice-logo" },
    });
    const png = path.join(dir, "logo.png");
    await writeFile(png, Buffer.from([137, 80, 78, 71]));
    const sent = await mgm(["do", "billing.upload-invoice-logo", "--file", png, "--yes"]);
    expect(sent.code).toBe(0);
    const form = site.state.writes[0].body as FormData;
    expect([...form.keys()]).toEqual(["logo"]);
    expect((form.get("logo") as File).type).toBe("image/png");

    const gif = path.join(dir, "logo.gif");
    await writeFile(gif, "GIF89a");
    expect((await mgm(["do", "billing.upload-invoice-logo", "--file", gif, "--yes"])).err).toContain("logo.gif is not a type Upload logo takes (image/png).");
    expect((await mgm(["do", "billing.upload-invoice-logo", "--yes"])).err).toContain("sends a file: give it with --file <path>");
    const locked = path.join(dir, "locked.png");
    await writeFile(locked, Buffer.from([137, 80, 78, 71]), { mode: 0o000 });
    const prepares = prepareCalls().length;
    expect((await mgm(["do", "billing.upload-invoice-logo", "--file", locked, "--yes"])).err).toContain(`mgm cannot read ${locked}`);
    expect(prepareCalls()).toHaveLength(prepares);
    const large = path.join(dir, "large.png");
    await writeFile(large, Buffer.alloc(101));
    expect((await mgm(["do", "billing.upload-invoice-logo", "--file", large, "--yes"])).err).toContain("large.png is larger than Upload logo takes (100 bytes).");
    expect(site.state.writes).toHaveLength(1);
  });

  it("refuses values larger than it reads, from a file or standard input, before preparing", async () => {
    offer("org.update-profile", "Update your profile", { prepared: { confirm: "none", spec: { confirm: "none" }, method: "PATCH", path: "/api/profile" } });
    const big = `{"full_name":"${"a".repeat(1_000_000)}"}`;
    const file = path.join(dir, "big.json");
    await writeFile(file, big);
    expect((await mgm(["do", "org.update-profile", "--input-file", file])).err).toContain(`${file} holds more than mgm reads as values.`);
    expect((await mgm(["do", "org.update-profile", "--input-file", "-"], { stdin: big })).err).toContain("Standard input holds more than mgm reads as values.");
    expect(prepareCalls()).toEqual([]);
  });
});

describe("the command line's own sign-in only", () => {
  it("refuses --agent as a usage mistake, before any request", async () => {
    const result = await mgm(["do", "org.resend-invite", "--agent"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("mgm do does not take --agent.");
    expect(site.state.requests).toEqual([]);
  });

  it("never uses the assistant bridge's sign-in", async () => {
    await rm(tokenFilePath(store.base, ORIGIN, "operator"));
    await login(depsFor(site, store), { url: ORIGIN, kind: "agent" });
    site.state.requests.length = 0;
    offer("org.resend-invite", "Resend the invitation");
    const result = await mgm(["do", "org.resend-invite", "--yes", "--url", ORIGIN]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("not signed in");
    expect(prepareCalls()).toEqual([]);
    expect(site.state.writes).toEqual([]);
  });

  it("names the operator kind literally in the command, and mgm mcp reaches none of it", () => {
    const source = readFileSync(path.join(__dirname, "../act/do.ts"), "utf8");
    expect(source).toContain('const OPERATOR = "operator" as const;');
    expect(source.match(/signedInFile\([^)]*\)/g)!.every((call) => call.endsWith(", OPERATOR)"))).toBe(true);
    expect(source).not.toMatch(/["']agent["']/);
    const mcp = readFileSync(path.join(__dirname, "../mcp.ts"), "utf8");
    expect(mcp).not.toMatch(/act\/|prepare/);
  });
});

describe("the command, run by Node.js from its sources", () => {
  it("refuses a typed action when standard input is piped, which is no terminal, and sends no write", async () => {
    offer("billing.delete-period", "Delete period", {
      prepared: { confirm: "typed", spec: { confirm: "typed" }, method: "DELETE", path: `/api/billing-periods/${PERIOD}`, ceremony: ceremony({ typed: "October 2026" }) },
    });
    const server = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : undefined;
        const answer = await site.fetch(`${ORIGIN}${req.url ?? "/"}`, {
          method: req.method,
          headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : [])),
          body,
          redirect: "manual",
        });
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(await answer.text());
      })().catch(() => {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("stand-in failed");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = await mkdtemp(path.join(tmpdir(), "mgm-do-"));
    try {
      const operator = (await store.readToken(tokenFilePath(store.base, ORIGIN, "operator")))!;
      const childStore = new Store(path.join(home, "mgm"), process.getuid?.());
      await childStore.writeToken(tokenFilePath(childStore.base, local, "operator"), { ...operator, installation: local });
      const child = spawn(
        process.execPath,
        ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(__dirname, "../mgm.ts"), "do", "billing.delete-period", "--url", local, "--yes"],
        { env: { ...process.env, XDG_CONFIG_HOME: home }, stdio: ["pipe", "pipe", "pipe"] },
      );
      let err = "";
      child.stdout.resume();
      child.stderr.on("data", (chunk) => (err += chunk));
      child.stdin.end("October 2026\ny\n");
      const exited = await new Promise<number | null>((resolve) => child.on("close", resolve));
      expect(err).toContain("asks you to type its name on an interactive terminal, and no flag stands in for that");
      expect(exited).toBe(1);
      expect(prepareCalls()).toHaveLength(1);
      expect(site.state.writes).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(home, { recursive: true, force: true });
    }
  }, 60_000);
});
