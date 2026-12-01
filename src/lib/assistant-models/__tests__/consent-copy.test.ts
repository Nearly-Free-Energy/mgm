import { describe, expect, it } from "vitest";
import { ASSISTANT_PLUGIN } from "@/lib/plugins/bundled";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";

// ADR-009 decision 5 leaves open whether MGM's own harness has a consent of
// its own or the assistant plugin's switch covers both, and a rule for
// organizations that already have the plugin on. Until it is settled the
// plugin's Settings copy describes only the person's own assistant.
// If the copy comes to name MGM's own model call, this test changes in the
// same commit as the settled decision, the copy's list of what leaves (names
// of the organization, community, microgrid and edges included if the view
// carries them) and the rule for organizations already on.
describe("the assistant plugin's Settings copy", () => {
  it("keeps to the person's own assistant until the harness's consent is settled", () => {
    expect(ASSISTANT_PLUGIN.description).toContain("assistant bridge");
    expect(ASSISTANT_PLUGIN.description).not.toContain(ANTHROPIC_HOST);
    expect(ASSISTANT_PLUGIN.description).not.toMatch(/Claude API|MGM's own assistant/);
  });

  it("stays off without a state row", () => {
    expect(ASSISTANT_PLUGIN.defaultEnabled).toBe(false);
  });
});
