import { describe, expect, it } from "vitest";
import { ASSISTANT_PLUGIN } from "@/lib/plugins/bundled";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";
import {
  ASSIST_NEVER_SENDS,
  ASSIST_PROVIDER_NAME,
  ASSIST_SENDS,
} from "@/lib/operations/surface/assist-notice";

// ADR-009 decision 5, chosen by tushabe on 1 December 2026: one switch. The
// assistant plugin's being on is the organization's consent to MGM's own
// assistant sending an investigation's data to the model provider, and there
// is no setting of the harness's own. Settings, then Plugins, shows this copy,
// so it states what leaves and to whom, in ADR-009 decision 5's words, and
// marks the vendor claims that ADR marks unverified.
// If a second provider is added, a setting of the harness's own appears, or
// decision 5's list of what leaves or ADR-007 decision 6's names change,
// change this in the same commit as the copy, the confirmation step
// (src/lib/operations/surface/assist-notice.ts) and the ADR.
describe("the assistant plugin's Settings copy (one switch)", () => {
  const copy = ASSISTANT_PLUGIN.description;

  it("is off without a state row", () => {
    expect(ASSISTANT_PLUGIN.defaultEnabled).toBe(false);
    expect(copy).toContain("Off until an organization manager turns it on.");
  });

  it("keeps the person's own assistant and MGM's own assistant apart", () => {
    expect(copy).toContain("through MGM's assistant bridge");
    expect(copy).toContain("What it reads goes to that assistant's model provider, which is separate from the rest of this text.");
    expect(copy).toContain("MGM's own assistant (Ask the assistant, on an investigation)");
  });

  // #427. What the catalog route gives an agent client (buildActionCatalog in
  // src/lib/gui/host/server/catalog.ts, behind assistantGate): one
  // organization's actions as MGM describes them, each with its release and
  // plugin-gate reasons, never an answer about an entity, and nothing
  // prepared or sent. If an agent client may ask about an entity, an action's
  // available() is asked for it, or MGM's own assistant reads the catalog,
  // change the copy and this in one commit.
  it("names the list of actions the person's own assistant can read, and its limits", () => {
    expect(copy).toContain(
      "Through the bridge that assistant can also read the list of actions MGM offers in this organization: each action's description and whether it is available here, which can show whether a plugin is on."
    );
    expect(copy).toContain(
      "The list is about the organization as a whole, never about one record such as a tenant, a bill, a payment or a person, and that assistant cannot run an action."
    );
    // Before the sentence that says where what it reads goes, so that sentence covers the list too.
    expect(copy.indexOf("the list of actions")).toBeLessThan(copy.indexOf("What it reads goes to that assistant's model provider"));
    expect(copy.indexOf("the list of actions")).toBeLessThan(copy.indexOf("This switch is also"));
  });

  it("says the switch is the consent, that there is no other setting, and that a person confirms each run", () => {
    expect(copy).toContain("This switch is also this organization's consent");
    expect(copy).toContain("there is no other setting");
    expect(copy).toContain("Nothing is sent until a person confirms a run, and the confirmation names the provider, the model and what is sent.");
  });

  it("names the provider and its address, which is the one the key is sent to", () => {
    expect(ANTHROPIC_HOST).toBe("api.anthropic.com");
    expect(copy).toContain(`${ASSIST_PROVIDER_NAME} (${ANTHROPIC_HOST})`);
  });

  it("lists what leaves, as ADR-009 decision 5 does: instructions, tools and conversation, readings (tenant meters by device id), calculated values, codes, types, dates, the zone, ids, and the names ADR-007 decision 6 admits", () => {
    for (const text of [
      "MGM's fixed instructions and tool definitions, the conversation so far",
      "the investigation's readings (including each tenant meter's counter readings, by device id) and values calculated from them",
      "closed codes and citations",
      "device types, dates, the time zone",
      "the ids of this organization, community, microgrid, edges and devices, the ids of the investigation and its evidence records, and OpenEMS edge and component ids",
      "may include the names of this organization, community, microgrid and edges",
      "Devices go by id only.",
    ]) {
      expect(copy, text).toContain(text);
    }
  });

  it("lists what never leaves", () => {
    expect(copy).toContain(
      "It never sends device names, tenant names, ids or contact details, billing or payment data, the EMS address or user name, staff ids, anything a person typed or any credential."
    );
  });

  it("says what the provider also sees, what it keeps, what is unverified and what MGM stores", () => {
    expect(copy).toContain("Anthropic also sees this installation's address, the time and size of each call and the model requested.");
    expect(copy).toContain("Anthropic's own terms govern how long it keeps a call (unverified: content its safety systems flag may be kept longer, up to two years).");
    expect(copy).toContain("MGM stores only a closed record of each run, never what was sent or answered.");
  });

  it("agrees with the confirmation step on what leaves and what never does", () => {
    // The step says it in its own sentence; the facts both name must not drift apart.
    for (const word of [
      "names of the organization, community, microgrid and edges",
      "Devices go by id only",
      "tool definitions",
      "the conversation so far",
      "each tenant meter's counter readings",
      "closed codes and citations",
      "the ids of the investigation and its evidence records",
    ]) {
      expect(ASSIST_SENDS).toContain(word);
    }
    for (const word of ["Device names", "tenant names", "billing or payment data", "the EMS address or user name", "staff ids", "anything a person typed"]) {
      expect(ASSIST_NEVER_SENDS).toContain(word);
    }
  });
});
