import "server-only";

/**
 * payments.clear-community-account's confirmation step: the community, the
 * merchant account it uses now, and its name to type, which the override
 * route checks again (ClearCommunityOverrideBody in ../schemas.ts). Every
 * read is through the person's own client, so a community or account they
 * cannot read is not found. It uses no Payments capability method, so it
 * works while Payments is off, as the action's route does.
 *
 * The name it asks for is the stored one trimmed: the GUI host sends a
 * typed confirmation only when what the person typed, trimmed, is exactly
 * the step's name (`required` in src/lib/gui/host/client/action-host.tsx),
 * and the route compares names ignoring spacing (typedNameMatches). If the
 * host's comparison changes, revisit.
 *
 * A community with no override gets a step too, saying there is nothing to
 * clear, because the route answers 200 and writes nothing then (the
 * action's repeat case): a client that prepares again after a clear, or
 * races another manager, is not refused where the route would succeed.
 * Wrong once the route refuses a clear with no override; then refuse here too.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { Loaded, SurfaceRequest } from "@/lib/gui/surface";

type Input = { params: Record<string, string>; body?: unknown };

const unavailable: Extract<Loaded<never>, { ok: false }> = {
  ok: false,
  status: 503,
  message: "Could not check the community's payment account right now. Try again shortly.",
};

export async function prepareClearCommunityAccount(req: SurfaceRequest, input: Input): Promise<Loaded<Ceremony>> {
  const communityId = input.params.id;
  const [community, override] = await Promise.all([
    req.supabase.from("communities").select("id, name").eq("id", communityId).maybeSingle<{ id: string; name: string | null }>(),
    req.supabase
      .from("community_payment_overrides")
      .select("merchant_account_id")
      .eq("community_id", communityId)
      .maybeSingle<{ merchant_account_id: string | null }>(),
  ]);
  if (community.error || override.error) return unavailable;
  if (!community.data) return { ok: false, status: 404, message: "This community could not be found." };
  // The route's own copy for a community with no name to type; if it changes, change this.
  const name = community.data.name?.trim() || null;
  if (name === null) return { ok: false, status: 409, message: "Unnamed entity cannot be typed-to-confirm." };
  if (!override.data) {
    return {
      ok: true,
      model: {
        type: "ceremony",
        statement: `${name} already uses the organization's default merchant account. Confirming changes nothing.`,
        facts: [
          { label: "Community", value: req.fmt.text(name) },
          { label: "Account it uses now", value: req.fmt.text("The organization's default") },
        ],
        warnings: [],
        acknowledgements: [],
        typed: name,
      },
    };
  }
  let account = "None (checkout is refused)";
  if (override.data.merchant_account_id) {
    const { data, error } = await req.supabase
      .from("payment_merchant_accounts")
      .select("id, display_name, sandbox")
      .eq("id", override.data.merchant_account_id)
      .maybeSingle<{ id: string; display_name: string; sandbox: boolean }>();
    if (error) return unavailable;
    account = data ? `${data.display_name} (${data.sandbox ? "Sandbox" : "Live"})` : "An account you cannot see";
  }
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: `Payments for ${name} go to the organization's default merchant account again.`,
      facts: [
        { label: "Community", value: req.fmt.text(name) },
        { label: "Account it uses now", value: req.fmt.text(account) },
      ],
      warnings: ["A checkout started after this goes to the organization's default account."],
      acknowledgements: [],
      typed: name,
    },
  };
}
