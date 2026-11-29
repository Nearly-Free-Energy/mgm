/**
 * fn_set_invoice_logo (migration 20261129120000, #310): the one UPDATE that
 * makes a path the community's invoice logo for
 * POST /api/communities/[id]/invoice-logo.
 *
 * - Sets branding.logo_storage_path and keeps every other key, at
 *   InvoiceConfigSchema's limits too.
 * - Creates branding when it is missing or not an object.
 * - Answers false and writes nothing when the path is already the logo.
 * - Refuses (42501) a community the caller cannot reach, and anon.
 * - Keeps a settings save that commits while it waits on the row.
 *
 * Self-fixturing. Requires a running local Supabase (same harness as
 * rls.test.ts). Opt-out: SKIP_RLS_TESTS=1.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  LOCAL_SUPABASE_URL,
  raceAgainstHeldTransaction,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";
import { longestInvoiceConfig } from "@/lib/billing/__tests__/invoice-config-fixtures";

const ORG = "e3110000-0000-4000-8000-000000000001";
const OTHER_ORG = "e3110000-0000-4000-8000-000000000002";
const COMMUNITY = "e3110000-0000-4000-8001-000000000001";
const OTHER_COMMUNITY = "e3110000-0000-4000-8001-000000000002";
const EMAIL = "set-invoice-logo-manager@test.local";
const OLD_LOGO = `${COMMUNITY}/${"0".repeat(64)}.png`;
const NEW_LOGO = `${COMMUNITY}/${"1".repeat(64)}.png`;

let manager: TestUser;

async function setConfig(id: string, config: unknown) {
  const { error } = await (await serviceClient()).from("communities").update({ invoice_config: config }).eq("id", id);
  if (error) throw new Error(`[set_invoice_logo] write: ${error.message}`);
}

async function storedConfig(id: string): Promise<unknown> {
  const { data, error } = await (await serviceClient()).from("communities").select("invoice_config").eq("id", id).single();
  if (error) throw new Error(`[set_invoice_logo] read: ${error.message}`);
  return data.invoice_config;
}

/** The row version's transaction id: unchanged means nothing wrote the row. */
function rowXmin(id: string): string {
  const result = runAsDatabaseOwner(`SELECT xmin::text AS xmin FROM communities WHERE id = '${id}'`);
  if (!result.ok) throw new Error(`[set_invoice_logo] xmin: ${result.output}`);
  return (JSON.parse(result.stdout) as { xmin: string }[])[0].xmin;
}

const setLogo = (client: TestUser["client"], id: string, path: string) =>
  client.rpc("fn_set_invoice_logo", { _community_id: id, _path: path });

describe.skipIf(shouldSkip())("fn_set_invoice_logo", () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL] });
    const svc = await serviceClient();
    for (const [table, rows] of [
      ["organizations", [{ id: ORG, name: "Set Logo Org" }, { id: OTHER_ORG, name: "Set Logo Other Org" }]],
      [
        "communities",
        [
          { id: COMMUNITY, org_id: ORG, name: "Set Logo Community" },
          { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Set Logo Other Community" },
        ],
      ],
    ] as const) {
      const { error } = await svc.from(table).insert([...rows]);
      if (error) throw new Error(`[set_invoice_logo] ${table}: ${error.message}`);
    }
    manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  });

  afterAll(async () => {
    if (shouldSkip()) return;
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL] });
  });

  it("sets the logo path and keeps every other key", async () => {
    const config = {
      seller: { legal_name: "Example Ltd" },
      branding: { primary_color: "#112233", logo_storage_path: OLD_LOGO },
      tax: { show_section: false },
    };
    await setConfig(COMMUNITY, config);
    const { data, error } = await setLogo(manager.client, COMMUNITY, NEW_LOGO);
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect(await storedConfig(COMMUNITY)).toEqual({
      ...config,
      branding: { ...config.branding, logo_storage_path: NEW_LOGO },
    });
  });

  it("sets the logo of a configuration at the schema's limits", async () => {
    const config = longestInvoiceConfig(OLD_LOGO);
    await setConfig(COMMUNITY, config);
    const { data, error } = await setLogo(manager.client, COMMUNITY, NEW_LOGO);
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect(await storedConfig(COMMUNITY)).toEqual({
      ...config,
      branding: { ...config.branding, logo_storage_path: NEW_LOGO },
    });
  });

  it("creates branding when it is missing or not an object", async () => {
    for (const [config, expected] of [
      [{}, { branding: { logo_storage_path: NEW_LOGO } }],
      [{ tax: { show_section: true } }, { tax: { show_section: true }, branding: { logo_storage_path: NEW_LOGO } }],
      [{ branding: null }, { branding: { logo_storage_path: NEW_LOGO } }],
      [{ branding: "x" }, { branding: { logo_storage_path: NEW_LOGO } }],
    ] as const) {
      await setConfig(COMMUNITY, config);
      const { data, error } = await setLogo(manager.client, COMMUNITY, NEW_LOGO);
      expect(error, JSON.stringify(config)).toBeNull();
      expect(data, JSON.stringify(config)).toBe(true);
      expect(await storedConfig(COMMUNITY), JSON.stringify(config)).toEqual(expected);
    }
  });

  it("answers false and writes nothing when the path is already the logo", async () => {
    const config = { branding: { tagline: "Hi", logo_storage_path: NEW_LOGO } };
    await setConfig(COMMUNITY, config);
    const before = rowXmin(COMMUNITY);
    const { data, error } = await setLogo(manager.client, COMMUNITY, NEW_LOGO);
    expect(error).toBeNull();
    expect(data).toBe(false);
    expect(rowXmin(COMMUNITY)).toBe(before);
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it("refuses a community the caller cannot reach, and writes nothing", async () => {
    const config = { branding: { logo_storage_path: OLD_LOGO } };
    await setConfig(OTHER_COMMUNITY, config);
    const { data, error } = await setLogo(manager.client, OTHER_COMMUNITY, NEW_LOGO);
    expect(data).toBeNull();
    expect(error?.code).toBe("42501");
    expect(await storedConfig(OTHER_COMMUNITY)).toEqual(config);
  });

  it("refuses anon", async () => {
    const anon = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false } });
    const { error } = await anon.rpc("fn_set_invoice_logo", { _community_id: COMMUNITY, _path: NEW_LOGO });
    expect(
      error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
      JSON.stringify(error),
    ).toBe(true);
  });

  it("keeps a settings save that commits while it waits on the row", async () => {
    await setConfig(COMMUNITY, { branding: { logo_storage_path: OLD_LOGO }, tax: { show_section: false } });
    // A settings save writes the whole document, holding the row until the
    // function's UPDATE is waiting on it.
    const saved = { branding: { logo_storage_path: OLD_LOGO, tagline: "Saved meanwhile" }, tax: { show_section: true } };
    const { holder, contender } = await raceAgainstHeldTransaction(
      `  UPDATE communities SET invoice_config = '${JSON.stringify(saved)}'::jsonb WHERE id = '${COMMUNITY}';`,
      () => setLogo(manager.client, COMMUNITY, NEW_LOGO),
    );
    expect(holder.ok, holder.output).toBe(true);
    expect(contender.error).toBeNull();
    expect(contender.data).toBe(true);
    expect(await storedConfig(COMMUNITY)).toEqual({
      ...saved,
      branding: { ...saved.branding, logo_storage_path: NEW_LOGO },
    });
  });
});
