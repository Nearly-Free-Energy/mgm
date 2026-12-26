/**
 * findAuthAccountByEmail asks fn_auth_account_by_email once and never reads
 * "no account" from a lookup that failed.
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findAuthAccountByEmail, isEmailExistsError } from "../find-account";

function svcAnswering(answer: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn(async () => answer);
  return { svc: { rpc } as unknown as SupabaseClient, rpc };
}

describe("findAuthAccountByEmail", () => {
  it("asks the lookup once, with the address lowercased and trimmed", async () => {
    const { svc, rpc } = svcAnswering({ data: "target", error: null });
    expect(await findAuthAccountByEmail(svc, "  Renter@Example.TEST ")).toEqual({
      ok: true,
      userId: "target",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("fn_auth_account_by_email", { _email: "renter@example.test" });
  });

  it("answers no account when the lookup finds none", async () => {
    const { svc } = svcAnswering({ data: null, error: null });
    expect(await findAuthAccountByEmail(svc, "renter@example.test")).toEqual({ ok: true, userId: null });
  });

  it("fails rather than answering no account when the lookup fails", async () => {
    const { svc } = svcAnswering({ data: null, error: { message: "down" } });
    expect(await findAuthAccountByEmail(svc, "renter@example.test")).toEqual({ ok: false });
  });

  it("fails on an answer that is not an id", async () => {
    const { svc } = svcAnswering({ data: { id: "target" }, error: null });
    expect(await findAuthAccountByEmail(svc, "renter@example.test")).toEqual({ ok: false });
  });
});

describe("isEmailExistsError", () => {
  it.each([
    [{ code: "email_exists", message: "" }, true],
    [{ message: "A user with this email address has already been registered" }, true],
    [{ message: "User already exists" }, true],
    [{ code: "unexpected_failure", message: "Database error creating new user" }, false],
  ])("%j → %s", (error, expected) => {
    expect(isEmailExistsError(error)).toBe(expected);
  });
});
