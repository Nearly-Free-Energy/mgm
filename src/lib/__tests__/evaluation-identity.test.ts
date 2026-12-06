/**
 * The registered messages loop's run identity, run through the evaluation
 * runner's own check (`runIdentity`, scripts/evaluation/batch.ts). The
 * provider registry accepts wider ids and versions than the run record
 * takes, so a harness or procedure version that outgrows the record fails
 * here, in CI, and not halfway through an evaluation (#408 review).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { runIdentity } from "../../../scripts/evaluation/batch.ts";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

const KEY = "sk-synthetic-identity-test-0123456789";

afterEach(async () => {
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
});

/** The identity the Anthropic provider registers with `model` set, as a run row names it. */
async function registered(model: string) {
  vi.stubEnv("MGM_ANTHROPIC_API_KEY", KEY);
  vi.stubEnv("MGM_ANTHROPIC_MODEL", model);
  const chosen = (await getMgmRuntime()).modelProviders.chosen();
  expect(chosen).not.toBeNull();
  return chosen!.identity;
}

describe("the messages loop's identity in the evaluation runner", () => {
  it("passes the runner's check with the default model, as messages-loop-<code>.<procedure>", async () => {
    const identity = await registered("");
    const { model, configVersion } = runIdentity(identity);
    expect(model).toBe(identity.modelConfigId);
    expect(configVersion).toBe(`${identity.harnessId}-${identity.harnessVersion}`);
    expect(configVersion).toMatch(/^messages-loop-/);
  });

  it("passes it with the longest model name the setting accepts", async () => {
    const identity = await registered(`m${"0.-".repeat(19)}m9`);
    expect(() => runIdentity(identity)).not.toThrow();
  });

  it("refuses an identity one segment past the record's version shape", () => {
    expect(() => runIdentity({ modelConfigId: "m:1", harnessId: "messages-loop", harnessVersion: "1.p2.x.y" })).toThrow(/configuration version/);
  });
});
