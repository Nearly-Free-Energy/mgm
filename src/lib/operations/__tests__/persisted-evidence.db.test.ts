/**
 * Persisted evidence explains what an investigation knew, even after the
 * live readings or the configuration change (#133 A2 exit 4).
 *
 * An investigation is completed through the real start route as an org
 * manager, over the synthetic provider (MGM_METERING_FIXTURES on). What is
 * stored and served is recorded: the evidence rows, the operations row, the
 * capability's detail through the read-only composer, and the page GET
 * /api/gui/view serves. Then the live state changes in five ways: the grid
 * meter's component id, one unit's meter link ends on the day, another
 * consumption meter is deleted, the microgrid's zone changes, and the
 * provider's readings for the day change (grid voltage zero all day). After
 * a runtime reset and with a new client:
 *
 *   - a second investigation of the same day captures a snapshot that
 *     differs from the first in each of those ways, so the changes reached
 *     what a live read sees;
 *   - the first investigation's evidence rows, operations row, detail and
 *     page are what they were, and its stored result is still the
 *     investigator's answer over its stored snapshots alone;
 *   - loading its page and detail asks no metering source: metering's
 *     capability picks no provider (MeteringRegistry.resolve), and neither
 *     captureSiteDay nor the provider's getSiteSamples runs.
 *
 * Each of those three spies is first seen to fire during the second
 * investigation, so its silence afterwards means something. The first
 * investigation's detail is compared with a copy taken before the changes,
 * and the later read must be a different object from the first.
 * captureSiteDay reads the provider through getSiteSamples alone, and every
 * provider read the capability makes resolves its provider first
 * (src/lib/metering/capability.ts); if a capture comes to make another
 * provider read, or the capability to reach a provider without the
 * registry, spy on that too, with the same check that it fires.
 *
 * The microgrid's name is left as it is: the page's trail shows the live
 * name (resolveSegments, src/lib/gui/host/server/view.ts), so renaming it
 * would change the page for a reason that is not evidence; if the trail
 * ever reads the stored investigation, rename the microgrid too. The zone
 * changes only after the first investigation completed, since a running one
 * ends `window_changed` at its next capture (operations.db.test.ts).
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ caller: null as { client: unknown } | null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!session.caller) throw new Error("[persisted-evidence.db] no caller");
    return session.caller.client;
  },
}));

import { NextRequest } from "next/server";
import { GET as viewRoute } from "@/app/api/gui/view/route";
import { POST as startRoute } from "@/app/api/microgrids/[id]/investigations/route";
import { MeteringCapability } from "@/lib/metering/capability";
import { FixtureMeteringProvider } from "@/lib/metering/fixture-provider";
import { MeteringRegistry } from "@/lib/metering/registry";
import { CASE_DEVICES } from "@/lib/metering/fixture/case-ids";
import { meterEntries, type SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { composeOperationsReader } from "../compose";
import { investigate } from "../investigator";

const ORG = "0c5d0000-0000-4000-8000-00000000000a";
const COMMUNITY = "0c5d0000-0000-4000-8001-00000000000a";
const MG = "0c5d0000-0000-4000-8002-000000000001";
const EDGE = "0c5d0000-0000-4000-8003-000000000001";
const KAMPALA = "Africa/Kampala";
const LONDON = "Europe/London";
/** A finished day well before any clock the suite runs on, and after the 2000-01-01 floor. */
const DATE = "2026-10-14";

const EMAIL = `persisted-evidence-db-mgr-${Date.now()}@test.local`;

const device = (dd: string) => `0c5d0000-0000-4000-8004-000001${dd.padStart(6, "0")}`;
const unit = (dd: string) => `0c5d0000-0000-4000-8005-0000000001${dd}`;
const GRID_METER = device("02");
/** The unit whose meter link ends on the day, and the meter deleted outright. */
const UNLINKED = "11";
const DELETED = "13";

let manager: TestUser;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // Read when the root loads its platform plugins, on the first composition.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  // The provider registry asks every source whether it serves the microgrid;
  // see operations.db.test.ts for why these names are stubbed.
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[persisted-evidence.db] ${table}: ${error.message}`);
  };
  await insert("organizations", { id: ORG, name: "Persisted Evidence Org" });
  await insert("communities", { id: COMMUNITY, org_id: ORG, name: "Community" });
  await insert("microgrids", { id: MG, community_id: COMMUNITY, name: "Synthetic site", currency: "UGX", timezone: KAMPALA });
  // The synthetic provider serves a microgrid only while every edge id carries this prefix.
  await insert("edges", { id: EDGE, microgrid_id: MG, name: "Edge 1", openems_edge_id: "SYNTHETIC-EDGE-PERSIST-1" });
  for (const d of CASE_DEVICES) {
    await insert("devices", {
      id: device(d.dd),
      edge_id: EDGE,
      name: `Device ${d.dd}`,
      device_type: d.type,
      openems_component_id: d.componentId,
    });
  }
  const units: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  for (const dd of ["11", "12", "13"]) {
    units.push({ id: unit(dd), microgrid_id: MG, display_name: `Unit ${dd}`, primary_phone: "+000000000000" });
    links.push({ tenant_id: unit(dd), device_id: device(dd), role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null });
  }
  await insert("tenants", units);
  await insert("tenant_devices", links);
  // The operations plugin is off without a row (defaultEnabled).
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: OPERATIONS_PLUGIN_NAME, version: OPERATIONS_PLUGIN_VERSION, enabled: true }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[persisted-evidence.db] mgm_plugins: ${error.message}`);

  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  session.caller = null;
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  // Deleting the organization deletes its operations and their evidence (ON DELETE CASCADE).
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });
}, 120_000);

afterEach(() => {
  if (shouldSkip()) return;
  vi.restoreAllMocks();
  session.caller = null;
});

// ── Helpers ─────────────────────────────────────────────────────────────

/** One investigation of DATE through the start route, as the signed-in person; its id. */
async function startInvestigation(user: TestUser): Promise<string> {
  session.caller = user;
  const response = await (startRoute as unknown as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
    new NextRequest(`http://localhost/api/microgrids/${MG}/investigations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: DATE }),
    }),
    { params: Promise.resolve({ id: MG }) }
  );
  const json = (await response.json()) as { investigation_id?: string; status?: string };
  if (response.status !== 201 || json.status !== "completed") {
    throw new Error(`[persisted-evidence.db] start: ${response.status} ${JSON.stringify(json)}`);
  }
  return json.investigation_id!;
}

/** Every stored column of the investigation's evidence, oldest first. The service role reads past RLS. */
async function evidenceRows(operationId: string) {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("operation_evidence")
    .select("*")
    .eq("operation_id", operationId)
    .order("captured_at")
    .order("id");
  if (error) throw new Error(`[persisted-evidence.db] evidence: ${error.message}`);
  return data;
}

/** Every column of the operations row. */
async function operationRow(operationId: string) {
  const svc = await serviceClient();
  const { data, error } = await svc.from("operations").select("*").eq("id", operationId).single();
  if (error) throw new Error(`[persisted-evidence.db] operation: ${error.message}`);
  return data;
}

/** What the capability serves for the investigation, through the read-only composer, as one request. */
async function readDetail(user: TestUser, operationId: string) {
  const reader = await composeOperationsReader({ supabase: user.client as never, organizationId: ORG });
  if (!reader.ok) throw new Error(`[persisted-evidence.db] reader refused: ${reader.code}`);
  try {
    const one = await reader.data.operations.getInvestigation(operationId);
    if (!one.ok) throw new Error(`[persisted-evidence.db] getInvestigation: ${one.code}`);
    return one.data;
  } finally {
    await reader.data.dispose();
  }
}

type Detail = Awaited<ReturnType<typeof readDetail>>;

/** The one stored snapshot of an investigation's detail, which must be a read. */
function snapshotOf(detail: Detail): SiteDayEvidenceRead {
  expect(detail.evidence).toHaveLength(1);
  const [record] = detail.evidence;
  if (!record.snapshot) throw new Error("[persisted-evidence.db] the stored snapshot does not parse");
  if (record.outcome !== "read") throw new Error(`[persisted-evidence.db] expected a read, got ${record.outcome}`);
  return record.snapshot as SiteDayEvidenceRead;
}

/** The device ids a snapshot's meter readings hold, sorted. */
const metersOf = (snapshot: SiteDayEvidenceRead) =>
  meterEntries(snapshot.items.meter_readings)
    .map(([id]) => id)
    .sort();

const componentOfGrid = (snapshot: SiteDayEvidenceRead) => {
  const grid = snapshot.items.src_grid;
  return grid.c === "fact" ? grid.component : null;
};

type Page = {
  body: { sections?: { fields: { key: string; value: { text: string } }[] }[] };
  ext?: { data: { records: { window: { tz: string }; rows: { row: string; ptr?: string; component?: string | null; device?: string }[] }[] } };
};

/** The investigation's page as GET /api/gui/view serves it to the signed-in person. */
async function page(user: TestUser, operationId: string): Promise<Page> {
  session.caller = user;
  const href = `/microgrids/${MG}/investigations/${operationId}`;
  const response = await viewRoute(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`));
  const json = (await response.json()) as Page;
  if (response.status !== 200) throw new Error(`[persisted-evidence.db] view: ${response.status} ${JSON.stringify(json)}`);
  return json;
}

const desc = describe.skipIf(shouldSkip());

desc("a completed investigation's stored evidence (A2 exit 4)", () => {
  it("still explains what the investigation knew after the live readings and configuration change", async () => {
    // ── 1. Investigate, and record what is stored and served.
    const first = await startInvestigation(manager);
    const storedEvidence = await evidenceRows(first);
    const storedOperation = await operationRow(first);
    const served = await readDetail(manager, first);
    // A copy that shares nothing with what the reader handed out, so a later
    // read that returned the same objects could not equal it by identity.
    const detailBefore = structuredClone(served);
    const pageBefore = await page(manager, first);

    const before = snapshotOf(detailBefore);
    expect(storedEvidence).toHaveLength(1);
    expect(storedOperation).toMatchObject({ status: "completed", window_tz: KAMPALA });
    expect(before.window.tz).toBe(KAMPALA);
    expect(componentOfGrid(before)).toBe("meter0");
    expect(metersOf(before)).toEqual([device("11"), device("12"), device("13")]);
    expect(before.items.series.gridV?.some((v) => v !== null && v > 0)).toBe(true);

    // ── 2. Change the live state.
    const svc = await serviceClient();
    const changed = [
      await svc.from("devices").update({ openems_component_id: "meter9" }).eq("id", GRID_METER),
      // Links are half-open: ending one on the day leaves the meter unlinked on it.
      await svc.from("tenant_devices").update({ effective_to: DATE }).eq("tenant_id", unit(UNLINKED)).eq("device_id", device(UNLINKED)),
      await svc.from("devices").delete().eq("id", device(DELETED)),
      await svc.from("microgrids").update({ timezone: LONDON }).eq("id", MG),
    ];
    for (const { error } of changed) expect(error).toBeNull();
    // The provider's readings for the day change: grid voltage zero wherever it read.
    const originalSamples = FixtureMeteringProvider.prototype.getSiteSamples;
    const samples = vi.spyOn(FixtureMeteringProvider.prototype, "getSiteSamples").mockImplementation(async function (
      this: FixtureMeteringProvider,
      request
    ) {
      const real = await originalSamples.call(this, request);
      return { ...real, gridVoltageV: real.gridVoltageV.map((v) => (v === null ? null : 0)) };
    });
    // Watched from here, so the second investigation shows each one fires on
    // a live read before step 5 relies on its silence.
    const capture = vi.spyOn(MeteringCapability.prototype, "captureSiteDay");
    const resolve = vi.spyOn(MeteringRegistry.prototype, "resolve");

    // ── 3. Forget everything in memory: a new runtime and a new client for the same person.
    await resetMgmRuntimeForTests();
    const fresh: TestUser = { ...manager, client: clientAs(manager.jwt) };

    // ── 4. A live read of the same day sees every change.
    const second = await startInvestigation(fresh);
    expect(capture).toHaveBeenCalled();
    expect(resolve).toHaveBeenCalled();
    expect(samples).toHaveBeenCalled();
    const after = snapshotOf(await readDetail(fresh, second));
    expect(after.window.tz).toBe(LONDON);
    expect(componentOfGrid(after)).toBe("meter9");
    expect(metersOf(after)).toEqual([device("12")]);
    expect(after.items.series.gridV?.every((v) => v === null || v === 0)).toBe(true);
    expect(after.items.series.gridV).not.toEqual(before.items.series.gridV);

    // ── 5. The first investigation is what it was, and reading it reads nothing live.
    capture.mockClear();
    resolve.mockClear();
    samples.mockClear();

    expect(await evidenceRows(first)).toEqual(storedEvidence);
    expect(await operationRow(first)).toEqual(storedOperation);
    const detailAfter = await readDetail(fresh, first);
    // A new read, not the first read's objects handed back.
    expect(detailAfter).not.toBe(served);
    expect(detailAfter.evidence[0].snapshot).not.toBe(served.evidence[0].snapshot);
    expect(detailAfter).toEqual(detailBefore);
    // The stored result still follows from the stored snapshots alone.
    expect(investigate(detailAfter.evidence.map((e) => ({ id: e.id, snapshot: e.snapshot! })))).toEqual(storedOperation.result);

    const pageAfter = await page(fresh, first);
    expect(capture).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(samples).not.toHaveBeenCalled();

    // A few named facts first, so a failure says which one moved.
    const zone = pageAfter.body.sections?.flatMap((s) => s.fields).find((f) => f.key === "zone");
    expect(zone?.value.text).toBe(KAMPALA);
    const record = pageAfter.ext?.data.records[0];
    expect(record?.window.tz).toBe(KAMPALA);
    expect(record?.rows.find((r) => r.row === "source" && r.ptr === "/items/src_grid")).toMatchObject({ component: "meter0" });
    expect(record?.rows.filter((r) => r.row === "meter").map((r) => r.device)).toEqual([device("11"), device("12"), device("13")]);
    expect(snapshotOf(detailAfter).items.meter_readings).toEqual(before.items.meter_readings);
    // Then the whole page.
    expect(pageAfter).toEqual(pageBefore);
  }, 240_000);
});
