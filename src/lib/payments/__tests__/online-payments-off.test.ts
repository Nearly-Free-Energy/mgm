import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { onlinePaymentPluginsOff } from "../online-payments-off";

/** A client whose mgm_plugin_enabled_for_org answers `state` by plugin name. */
function client(state: Record<string, boolean> | Error): SupabaseClient {
  const rpc = vi.fn(async (_fn: string, args: { _org_id: string; _plugin_name: string }) =>
    state instanceof Error
      ? { data: null, error: { message: state.message } }
      : { data: state[args._plugin_name], error: null },
  );
  return { rpc } as unknown as SupabaseClient;
}

describe("onlinePaymentPluginsOff", () => {
  it("names the plugins that are off, as Settings → Plugins names them", async () => {
    await expect(onlinePaymentPluginsOff(client({ payments: true, pesapal: true }), "org-1")).resolves.toEqual([]);
    await expect(onlinePaymentPluginsOff(client({ payments: true, pesapal: false }), "org-1")).resolves.toEqual(["Pesapal"]);
    await expect(onlinePaymentPluginsOff(client({ payments: false, pesapal: false }), "org-1")).resolves.toEqual(["Payments", "Pesapal"]);
  });

  it("answers null when the state cannot be read", async () => {
    await expect(onlinePaymentPluginsOff(client(new Error("boom")), "org-1")).resolves.toBeNull();
  });
});
