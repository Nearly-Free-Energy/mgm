/**
 * fn_set_invoice_logo (migration 20261129120000, #310): the one UPDATE that
 * makes a path the community's invoice logo for
 * POST /api/communities/[id]/invoice-logo.
 *
 * - Sets branding.logo_storage_path and keeps every other key, at
 *   InvoiceConfigSchema's limits too.
 * - Creates branding when it is missing or not an object.
 * - Answers false and writes nothing when the path is already the logo.
 * - Refuses (22023), called directly through the database API by a
 *   manager of the community, a path outside the community's own folder or
 *   not of the route's shape.
 * - Refuses (42501) a community the caller cannot reach, and anon, and a
 *   community the caller may read but not update, even when the path is
 *   already its logo.
 * - Keeps a settings save that commits while it waits on the row.
 *
 * trg_communities_invoice_logo_path (same migration), wherever the path is
 * set: a changed branding.logo_storage_path is null, blank or one file in
 * the community's own folder, by a manager's direct update through the
 * database API, the service role, or an insert (22023 otherwise); a stored
 * value that does not change is taken as it is.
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
const OUTSIDER_EMAIL = "set-invoice-logo-outsider@test.local";
const OLD_LOGO = `${COMMUNITY}/${"0".repeat(64)}.png`;
const NEW_LOGO = `${COMMUNITY}/${"1".repeat(64)}.png`;

let manager: TestUser;
let outsider: TestUser;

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
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OUTSIDER_EMAIL] });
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
    outsider = await createTestUser({ email: OUTSIDER_EMAIL, role: "org_manager", scopeId: OTHER_ORG });
  });

  afterAll(async () => {
    if (shouldSkip()) return;
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OUTSIDER_EMAIL] });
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
    const config = { branding: { logo_storage_path: `${OTHER_COMMUNITY}/${"0".repeat(64)}.png` } };
    await setConfig(OTHER_COMMUNITY, config);
    // A path in that community's own folder, so the function's path check
    // passes and its access check is what refuses.
    const { data, error } = await setLogo(manager.client, OTHER_COMMUNITY, `${OTHER_COMMUNITY}/${"1".repeat(64)}.png`);
    expect(data).toBeNull();
    expect(error?.code).toBe("42501");
    expect(await storedConfig(OTHER_COMMUNITY)).toEqual(config);
  });

  it("refuses a path in another community's folder, and writes nothing", async () => {
    const config = { branding: { logo_storage_path: OLD_LOGO } };
    await setConfig(COMMUNITY, config);
    const foreign = `${OTHER_COMMUNITY}/${"2".repeat(64)}.png`;
    const { data, error } = await setLogo(manager.client, COMMUNITY, foreign);
    expect(data).toBeNull();
    expect(error?.code, JSON.stringify(error)).toBe("22023");
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it.each([
    ["no folder", `${"2".repeat(64)}.png`],
    ["a leading slash", `/${COMMUNITY}/${"2".repeat(64)}.png`],
    ["a nested folder", `${COMMUNITY}/x/${"2".repeat(64)}.png`],
    ["a parent folder", `${COMMUNITY}/../${OTHER_COMMUNITY}/${"2".repeat(64)}.png`],
    ["a name that is not a digest", `${COMMUNITY}/logo.png`],
    ["a short digest", `${COMMUNITY}/${"2".repeat(63)}.png`],
    ["an uppercase digest", `${COMMUNITY}/${"A".repeat(64)}.png`],
    ["an SVG", `${COMMUNITY}/${"2".repeat(64)}.svg`],
    ["no extension", `${COMMUNITY}/${"2".repeat(64)}`],
    ["something after the extension", `${COMMUNITY}/${"2".repeat(64)}.png.html`],
    ["a trailing newline", `${COMMUNITY}/${"2".repeat(64)}.png\n`],
    ["the empty path", ""],
  ])("refuses a path with %s, and writes nothing", async (_name, path) => {
    const config = { branding: { logo_storage_path: OLD_LOGO } };
    await setConfig(COMMUNITY, config);
    const { data, error } = await setLogo(manager.client, COMMUNITY, path);
    expect(data).toBeNull();
    expect(error?.code, JSON.stringify(error)).toBe("22023");
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it("takes a JPEG path in the community's own folder", async () => {
    await setConfig(COMMUNITY, {});
    const jpeg = `${COMMUNITY}/${"3".repeat(64)}.jpg`;
    const { data, error } = await setLogo(manager.client, COMMUNITY, jpeg);
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect(await storedConfig(COMMUNITY)).toEqual({ branding: { logo_storage_path: jpeg } });
  });

  it("refuses a community the caller may read but not update, even when the path is already its logo", async () => {
    // A policy that lets the other organization's manager read the community
    // (and no more), created and dropped in one transaction that the probe's
    // own exception rolls back, so no other test sees it.
    await setConfig(COMMUNITY, { branding: { logo_storage_path: NEW_LOGO } });
    const claims = JSON.stringify({ sub: outsider.userId, role: "authenticated" });
    const result = runAsDatabaseOwner(
      [
        "DO $t$",
        "DECLARE",
        "  v_seen int;",
        "  v_answer text;",
        "BEGIN",
        `  CREATE POLICY "set invoice logo probe: read only" ON public.communities FOR SELECT TO authenticated USING (id = '${COMMUNITY}');`,
        `  PERFORM set_config('request.jwt.claims', '${claims}', true);`,
        "  SET LOCAL ROLE authenticated;",
        `  SELECT count(*) INTO v_seen FROM communities WHERE id = '${COMMUNITY}';`,
        "  BEGIN",
        `    v_answer := fn_set_invoice_logo('${COMMUNITY}', '${NEW_LOGO}')::text;`,
        "  EXCEPTION WHEN OTHERS THEN",
        "    v_answer := SQLSTATE;",
        "  END;",
        "  RAISE EXCEPTION 'read-only-probe seen=% answer=%', v_seen, v_answer;",
        "END",
        "$t$",
      ].join("\n"),
    );
    expect(result.ok, result.output).toBe(false);
    expect(result.output).toMatch(/read-only-probe seen=1 answer=42501\b/);
    expect(await storedConfig(COMMUNITY)).toEqual({ branding: { logo_storage_path: NEW_LOGO } });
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

describe.skipIf(shouldSkip())("trg_communities_invoice_logo_path", () => {
  const NEW_COMMUNITY = "e3110000-0000-4000-8001-000000000003";
  const FOREIGN = `${OTHER_COMMUNITY}/${"4".repeat(64)}.png`;

  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OUTSIDER_EMAIL] });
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
      if (error) throw new Error(`[set_invoice_logo trigger] ${table}: ${error.message}`);
    }
    manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  });

  afterAll(async () => {
    if (shouldSkip()) return;
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OUTSIDER_EMAIL] });
  });

  const update = (client: TestUser["client"], config: unknown) =>
    client.from("communities").update({ invoice_config: config }).eq("id", COMMUNITY).select("id");

  it.each([
    ["another community's folder", FOREIGN],
    ["no folder", `${"4".repeat(64)}.png`],
    ["a leading slash", `/${COMMUNITY}/logo.png`],
    ["a folder below the community's", `${COMMUNITY}/x/logo.png`],
    ["a climb out of the folder", `${COMMUNITY}/../${OTHER_COMMUNITY}/logo.png`],
    ["the folder's parent", `${COMMUNITY}/..`],
    ["the folder itself", `${COMMUNITY}/`],
    ["a backslash", `${COMMUNITY}/x\\logo.png`],
    ["a folder that only starts with the id", `${COMMUNITY}0/logo.png`],
    ["a number", 5],
    ["an object", { path: `${COMMUNITY}/logo.png` }],
  ])("refuses a manager's direct update to %s, and writes nothing", async (_name, path) => {
    const config = { branding: { logo_storage_path: OLD_LOGO } };
    await setConfig(COMMUNITY, config);
    const { error } = await update(manager.client, { branding: { logo_storage_path: path } });
    expect(error?.code, JSON.stringify(error)).toBe("22023");
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it.each([
    ["the upload's name", { branding: { logo_storage_path: NEW_LOGO } }],
    ["an earlier upload's name", { branding: { logo_storage_path: `${COMMUNITY}/1762500000000-0f8e7d6c-5b4a-4c3d-9e2f-1a0b9c8d7e6f.svg` } }],
    ["no logo", { branding: { logo_storage_path: null } }],
    ["a blank path", { branding: { logo_storage_path: " " } }],
    ["no branding", { tax: { show_section: true } }],
    ["branding that is not an object", { branding: "x" }],
  ])("takes a manager's direct update to %s", async (_name, config) => {
    await setConfig(COMMUNITY, { branding: { logo_storage_path: OLD_LOGO } });
    const { data, error } = await update(manager.client, config);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it("refuses the service role a path in another community's folder", async () => {
    const config = { branding: { logo_storage_path: OLD_LOGO } };
    await setConfig(COMMUNITY, config);
    const { error } = await update(await serviceClient(), { branding: { logo_storage_path: FOREIGN } });
    expect(error?.code, JSON.stringify(error)).toBe("22023");
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });

  it("refuses an insert whose logo path is in another community's folder", async () => {
    const svc = await serviceClient();
    const { error } = await svc.from("communities").insert({
      id: NEW_COMMUNITY,
      org_id: ORG,
      name: "Set Logo New Community",
      invoice_config: { branding: { logo_storage_path: FOREIGN } },
    });
    expect(error?.code, JSON.stringify(error)).toBe("22023");
    const { data } = await svc.from("communities").select("id").eq("id", NEW_COMMUNITY);
    expect(data).toEqual([]);
  });

  it("takes an update that leaves a stored path as it is, whatever it names", async () => {
    // A value stored before the trigger existed, planted with the trigger
    // off in the owner's own transaction.
    const planted = runAsDatabaseOwner(
      [
        "DO $t$",
        "BEGIN",
        "  ALTER TABLE public.communities DISABLE TRIGGER trg_communities_invoice_logo_path;",
        `  UPDATE public.communities SET invoice_config = '${JSON.stringify({ branding: { logo_storage_path: FOREIGN } })}'::jsonb WHERE id = '${COMMUNITY}';`,
        "  ALTER TABLE public.communities ENABLE TRIGGER trg_communities_invoice_logo_path;",
        "END",
        "$t$",
      ].join("\n"),
    );
    expect(planted.ok, planted.output).toBe(true);
    const config = { branding: { logo_storage_path: FOREIGN, tagline: "Kept" }, tax: { show_section: true } };
    const { error } = await update(manager.client, config);
    expect(error).toBeNull();
    expect(await storedConfig(COMMUNITY)).toEqual(config);
  });
});
