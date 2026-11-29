/**
 * payments.clear-community-account's confirmation step
 * (../community-account.ts): the community, the account it uses now, and
 * its name to type, read through the person's own client.
 */
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFmt } from "@/lib/gui/fmt";
import type { SurfaceRequest } from "@/lib/gui/surface";

import { prepareClearCommunityAccount } from "../community-account";

const fmt = createFmt({ locale: "en-GB" });
const COMMUNITY = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";

type Answer = { data: unknown; error: unknown };

/** A client whose single-row reads answer per table. */
function client(answers: Record<string, Answer>): SupabaseClient {
  return {
    from: (table: string) => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => answers[table] ?? { data: null, error: null } };
      return query;
    },
  } as unknown as SupabaseClient;
}

const prepare = (answers: Record<string, Answer>) =>
  prepareClearCommunityAccount({ supabase: client(answers), fmt } as unknown as SurfaceRequest, { params: { id: COMMUNITY } });

const named = { data: { id: COMMUNITY, name: " Kasenge " }, error: null };

describe("payments.clear-community-account's step", () => {
  it("names the community and the account it uses now, and asks for the name trimmed", async () => {
    const out = await prepare({
      communities: named,
      community_payment_overrides: { data: { merchant_account_id: ACCOUNT }, error: null },
      payment_merchant_accounts: { data: { id: ACCOUNT, display_name: "Kasenge account", sandbox: false }, error: null },
    });
    expect(out).toEqual({
      ok: true,
      model: {
        type: "ceremony",
        statement: "Payments for Kasenge go to the organization's default merchant account again.",
        facts: [
          { label: "Community", value: fmt.text("Kasenge") },
          { label: "Account it uses now", value: fmt.text("Kasenge account (Live)") },
        ],
        warnings: ["A checkout started after this goes to the organization's default account."],
        acknowledgements: [],
        typed: "Kasenge",
      },
    });
  });

  it("says when the override names no account", async () => {
    const out = await prepare({ communities: named, community_payment_overrides: { data: { merchant_account_id: null }, error: null } });
    expect(out.ok && out.model.facts[1]).toEqual({ label: "Account it uses now", value: fmt.text("None (checkout is refused)") });
  });

  it("says there is nothing to clear for a community with no override, as the route answers 200 writing nothing", async () => {
    const out = await prepare({ communities: named });
    expect(out).toMatchObject({
      ok: true,
      model: {
        statement: "Kasenge already uses the organization's default merchant account. Confirming changes nothing.",
        warnings: [],
        typed: "Kasenge",
      },
    });
  });

  it.each<[string, Record<string, Answer>, number]>([
    ["a community the person cannot see", { communities: { data: null, error: null } }, 404],
    ["a community with no name to type", { communities: { data: { id: COMMUNITY, name: " " }, error: null }, community_payment_overrides: { data: { merchant_account_id: null }, error: null } }, 409],
    ["a failed read", { communities: { data: null, error: { message: "boom" } } }, 503],
  ])("refuses %s", async (_label, answers, status) => {
    expect(await prepare(answers)).toMatchObject({ ok: false, status });
  });
});
