/**
 * Billing's grid tariff delete as the GUI host prepares it (prepareAction)
 * against the local database, with the real runtime (#310): the step asks
 * for the version's start date typed, in the danger tone; the
 * `billing.grid-tariff` entity kind resolves a version only for a manager
 * of its organization, through the manager's own client, so another
 * organization's manager gets 404; and prepare finds the version only on
 * the microgrid the path names, as the route does. And the rate schedule
 * routes' save, fn_rate_schedule_save_version, stores one version for two
 * identical copies sent at the same moment.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import type { User } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ceremony } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import { hostContext } from "@/lib/gui/host/server/access";
import { prepareAction } from "@/lib/gui/host/server/prepare";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { BROWSER } from "@/lib/runtime/caller";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import type { UserRoleRecord } from "@/lib/types/domain";

const ORG = "e3101000-0000-4000-8000-000000000001";
const OTHER_ORG = "e3101000-0000-4000-8000-000000000002";
const COMMUNITY = "e3101000-0000-4000-8001-000000000001";
const OTHER_COMMUNITY = "e3101000-0000-4000-8001-000000000002";
const MG = "e3101000-0000-4000-8002-000000000001";
/** A second microgrid of the same organization, which holds no version. */
const SIBLING_MG = "e3101000-0000-4000-8002-000000000002";
const OTHER_MG = "e3101000-0000-4000-8002-000000000003";
const TARIFF = "e3101000-0000-4000-800b-000000000001";
const OTHER_TARIFF = "e3101000-0000-4000-800b-000000000002";
const EMAILS = {
  manager: "billing-actions-manager@test.local",
  otherManager: "billing-actions-other-manager@test.local",
};
const ACTION = "billing.grid-tariff-delete";

let manager: TestUser;
let otherManager: TestUser;
let managerRoles: UserRoleRecord[];
let otherRoles: UserRoleRecord[];

function ctx(who: TestUser, roles: UserRoleRecord[], email: string) {
  const made = hostContext({ user: { id: who.userId, email } as User, roles }, new Headers({ "accept-language": "en-GB" }), {
    newClient: async () => who.client,
    makeFmt: (locale) => createFmt({ locale }),
    caller: BROWSER,
  });
  if (!made.ok) throw new Error("[billing actions.db] context refused");
  return made.ctx;
}

async function prepare(params: Record<string, string>, as: "manager" | "other" = "manager") {
  const c = as === "manager" ? ctx(manager, managerRoles, EMAILS.manager) : ctx(otherManager, otherRoles, EMAILS.otherManager);
  const out = await prepareAction(c, { action: ACTION, params });
  if (!out.ok) return { ok: false as const, status: out.status, code: out.code, message: out.message };
  return { ok: true as const, ceremony: out.value.ceremony as Ceremony, confirm: out.value.confirm, tone: out.value.tone };
}

async function rolesOf(user: TestUser): Promise<UserRoleRecord[]> {
  const svc = await serviceClient();
  const held = await svc.from("user_roles").select("*").eq("user_id", user.userId);
  if (held.error || !held.data?.length) throw new Error(`[billing actions.db] roles: ${held.error?.message ?? "none"}`);
  return held.data as UserRoleRecord[];
}

async function cleanup() {
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAILS) });
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  await cleanup();
  const svc = await serviceClient();
  const site = (id: string, community: string, name: string) => ({ id, community_id: community, name, currency: "UGX", timezone: "Africa/Kampala" });
  const bands = [{ from_hour: 0, to_hour: 24, rate: 400 }];
  const rows: [string, Record<string, unknown>[]][] = [
    ["organizations", [{ id: ORG, name: "Billing Actions Org" }, { id: OTHER_ORG, name: "Billing Actions Other Org" }]],
    [
      "communities",
      [
        { id: COMMUNITY, org_id: ORG, name: "Tariff Community" },
        { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Other Tariff Community" },
      ],
    ],
    ["microgrids", [site(MG, COMMUNITY, "Tariff Site"), site(SIBLING_MG, COMMUNITY, "Sibling Site"), site(OTHER_MG, OTHER_COMMUNITY, "Other Site")]],
    [
      "grid_tariffs",
      [
        { id: TARIFF, microgrid_id: MG, effective_from: "2026-07-01", bands },
        { id: OTHER_TARIFF, microgrid_id: OTHER_MG, effective_from: "2026-08-01", bands },
      ],
    ],
  ];
  for (const [table, value] of rows) {
    const { error } = await svc.from(table).insert(value);
    if (error) throw new Error(`[billing actions.db] ${table}: ${error.message}`);
  }
  manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
  otherManager = await createTestUser({ email: EMAILS.otherManager, role: "org_manager", scopeId: OTHER_ORG });
  managerRoles = await rolesOf(manager);
  otherRoles = await rolesOf(otherManager);
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  await cleanup();
  resetMgmRuntimeForTests();
}, 120_000);

describe.skipIf(shouldSkip())("billing's prepared grid tariff delete (live database)", () => {
  it("asks a manager of the version's organization for its start date typed, in the danger tone", async () => {
    const out = await prepare({ id: MG, tariffId: TARIFF });
    expect(out).toMatchObject({ ok: true, confirm: "typed", tone: "danger" });
    if (!out.ok) return;
    expect(out.ceremony.typed).toBe("2026-07-01");
    expect(out.ceremony.statement).toContain("2026-07-01");
    expect(out.ceremony.facts.map((f) => f.label)).toEqual(["Takes effect on"]);
  });

  it("finds no version for a manager of another organization", async () => {
    expect(await prepare({ id: MG, tariffId: TARIFF }, "other")).toMatchObject({ ok: false, status: 404 });
    // The other manager's own version, named beside this organization's microgrid.
    expect(await prepare({ id: MG, tariffId: OTHER_TARIFF })).toMatchObject({ ok: false, status: 404 });
  });

  it("finds no version whose microgrid is not the one the path names", async () => {
    expect(await prepare({ id: SIBLING_MG, tariffId: TARIFF })).toMatchObject({ ok: false, status: 404 });
    expect(await prepare({ id: OTHER_MG, tariffId: TARIFF })).toMatchObject({ ok: false, status: 404 });
  });

  it("answers 404, not 503, for a version id that is not a UUID or names nothing", async () => {
    expect(await prepare({ id: MG, tariffId: "not-a-uuid" })).toMatchObject({ ok: false, status: 404 });
    expect(await prepare({ id: MG, tariffId: "e3101000-0000-4000-800b-0000000000ff" })).toMatchObject({ ok: false, status: 404 });
  });

  it("leaves the version in place: prepare deletes nothing", async () => {
    const svc = await serviceClient();
    const { data } = await svc.from("grid_tariffs").select("id").in("id", [TARIFF, OTHER_TARIFF]).order("id");
    expect(data).toEqual([{ id: TARIFF }, { id: OTHER_TARIFF }]);
  });
});

describe.skipIf(shouldSkip())("saving a rate schedule version (live database)", () => {
  const tiers = [
    { label: "Lifeline", min_kwh: 1, max_kwh: 20, rate_per_kwh: 300 },
    { label: "Standard", min_kwh: 21, max_kwh: null, rate_per_kwh: 800 },
  ];
  const save = (who: TestUser, microgrid: string, figures: { tiers: unknown; service_charge: number; tax_rate: number }) =>
    who.client
      .rpc("fn_rate_schedule_save_version", {
        _microgrid_id: microgrid,
        _tiers: figures.tiers as never,
        _service_charge: figures.service_charge,
        _tax_rate: figures.tax_rate,
      })
      .single<{ id: string; created_at: string }>();
  async function versions(microgrid: string) {
    const svc = await serviceClient();
    const { data, error } = await svc
      .from("rate_schedules")
      .select("id, tax_rate")
      .eq("microgrid_id", microgrid)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });
    if (error) throw new Error(`[billing actions.db] rate_schedules: ${error.message}`);
    return data;
  }

  it("stores one version for two identical copies sent at the same moment, and answers it to both", async () => {
    const figures = { tiers, service_charge: 1000, tax_rate: 0.18 };
    const sent = await Promise.all(Array.from({ length: 4 }, () => save(manager, SIBLING_MG, figures)));
    for (const out of sent) expect(out.error).toBeNull();
    const stored = await versions(SIBLING_MG);
    expect(stored).toHaveLength(1);
    expect(new Set(sent.map((out) => out.data!.id))).toEqual(new Set([stored[0].id]));
  });

  it("stores a version for each copy whose figures differ, the one saved last the newest", async () => {
    const before = (await versions(SIBLING_MG)).length;
    const first = await save(manager, SIBLING_MG, { tiers, service_charge: 1000, tax_rate: 0.1 });
    const second = await save(manager, SIBLING_MG, { tiers, service_charge: 1000, tax_rate: 0.05 });
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    const stored = await versions(SIBLING_MG);
    expect(stored).toHaveLength(before + 2);
    expect(stored[0].id).toBe(second.data!.id);
    // The same figures as an older version, not the newest, store again.
    const again = await save(manager, SIBLING_MG, { tiers, service_charge: 1000, tax_rate: 0.1 });
    expect(again.data!.id).not.toBe(first.data!.id);
    expect((await versions(SIBLING_MG))[0].id).toBe(again.data!.id);
  });

  it("refuses a manager of another organization with 42501, storing nothing", async () => {
    const before = (await versions(SIBLING_MG)).length;
    const out = await save(otherManager, SIBLING_MG, { tiers, service_charge: 0, tax_rate: 0 });
    expect(out.error?.code).toBe("42501");
    expect(await versions(SIBLING_MG)).toHaveLength(before);
  });
});
