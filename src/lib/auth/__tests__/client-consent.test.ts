/**
 * The consent helpers (#271): the authorization id's shape, the code page
 * check the consent page follows, and how the two database answers are read,
 * recorded_now included (20261201120000).
 * The functions themselves run in client_consent.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CONSENT_PROBLEMS,
  isAuthorizationId,
  isCodePageUrl,
  readClientAuthorization,
  recordClientApproval,
} from "../client-consent";

const ID = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";

function service(answer: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(answer);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("isAuthorizationId", () => {
  it("accepts Supabase Auth's id of letters and digits", () => {
    expect(isAuthorizationId(ID)).toBe(true);
  });

  it.each([null, undefined, 7, "", "short", `${ID}-`, `${ID}/../x`, "a".repeat(129)])("refuses %s", (value) => {
    expect(isAuthorizationId(value)).toBe(false);
  });
});

describe("isCodePageUrl", () => {
  const site = "https://mgm.example.org";

  it("accepts this site's code page with its query", () => {
    expect(isCodePageUrl(`${site}/oauth/code?code=c&state=s`, site)).toBe(true);
  });

  it.each([
    ["another site", "https://evil.example/oauth/code?code=c"],
    ["another port", "https://mgm.example.org:8443/oauth/code?code=c"],
    ["plain http", "http://mgm.example.org/oauth/code?code=c"],
    ["another page", `${site}/oauth/consent?code=c`],
    ["a longer path", `${site}/oauth/code/x?code=c`],
    ["not a URL", "/oauth/code?code=c"],
  ])("refuses %s", (_name, url) => {
    expect(isCodePageUrl(url, site)).toBe(false);
  });
});

describe("the database answers", () => {
  const ok = { outcome: "ok", client_id: "c-1", kind: "operator", label: "MGM CLI" };

  it("readClientAuthorization calls fn_client_authorization_read for the person and names the client", async () => {
    const { client, rpc } = service({ data: [ok], error: null });
    expect(await readClientAuthorization(client, ID, "user-1")).toEqual({
      outcome: "ok",
      client: { id: "c-1", kind: "operator", label: "MGM CLI" },
    });
    expect(rpc).toHaveBeenCalledWith("fn_client_authorization_read", { _authorization_id: ID, _user_id: "user-1" });
  });

  it.each([true, false])(
    "recordClientApproval calls fn_client_approval_record for the person and passes on recorded_now %s",
    async (recordedNow) => {
      const { client, rpc } = service({ data: [{ ...ok, recorded_now: recordedNow }], error: null });
      expect(await recordClientApproval(client, ID, "user-1")).toEqual({
        outcome: "ok",
        client: { id: "c-1", kind: "operator", label: "MGM CLI" },
        recordedNow,
      });
      expect(rpc).toHaveBeenCalledWith("fn_client_approval_record", { _authorization_id: ID, _user_id: "user-1" });
    }
  );

  it("recordClientApproval answers ok with recordedNow false when the database predates recorded_now", async () => {
    // A function from before 20261201120000 answers no recorded_now column:
    // the approval still stands, and no notice goes out.
    const { client } = service({ data: [ok], error: null });
    expect(await recordClientApproval(client, ID, "user-1")).toEqual({
      outcome: "ok",
      client: { id: "c-1", kind: "operator", label: "MGM CLI" },
      recordedNow: false,
    });
  });

  it.each([
    ["a recorded_now that is not a boolean", "t"],
    ["a null recorded_now", null],
  ])("recordClientApproval throws on an ok with %s rather than guess", async (_name, recordedNow) => {
    const { client } = service({ data: [{ ...ok, recorded_now: recordedNow }], error: null });
    await expect(recordClientApproval(client, ID, "user-1")).rejects.toThrow(/Unexpected consent answer/);
  });

  it.each(Object.keys(CONSENT_PROBLEMS))("recordClientApproval passes on the refusal %s alone", async (outcome) => {
    const { client } = service({
      data: [{ outcome, client_id: null, kind: null, label: null, recorded_now: false }],
      error: null,
    });
    expect(await recordClientApproval(client, ID, "user-1")).toEqual({ outcome });
  });

  it.each(Object.keys(CONSENT_PROBLEMS))("passes on the refusal %s", async (outcome) => {
    const { client } = service({ data: [{ outcome, client_id: null, kind: null, label: null }], error: null });
    expect(await readClientAuthorization(client, ID, "user-1")).toEqual({ outcome });
  });

  it.each([
    ["no row", []],
    ["an outcome it does not know", [{ outcome: "maybe", client_id: null, kind: null, label: null }]],
    ["a kind it does not know", [{ ...ok, kind: "robot" }]],
  ])("throws on %s rather than guess", async (_name, data) => {
    const { client } = service({ data, error: null });
    await expect(readClientAuthorization(client, ID, "user-1")).rejects.toThrow(/Unexpected consent answer/);
  });

  it("throws when the database refuses the call", async () => {
    const { client } = service({ data: null, error: { message: "permission denied" } });
    await expect(recordClientApproval(client, ID, "user-1")).rejects.toThrow(/permission denied/);
  });
});
