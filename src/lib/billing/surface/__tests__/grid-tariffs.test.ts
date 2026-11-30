/**
 * Billing's `billing.grid-tariff` entity kind and the prepare of
 * billing.grid-tariff-delete (#310), against a fake client: an id that is
 * not a UUID names nothing and reads nothing; a version the caller cannot
 * see resolves to no organization; prepare finds the version only on the
 * path's microgrid, asks for its start date typed, and refuses with fixed
 * copy, never the database's message.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import { superAdmin, tableClient } from "@/lib/gui/host/server/__tests__/host-fakes";
import type { InstallationRequest, SurfaceRequest } from "@/lib/gui/surface";
import { GRID_TARIFF_DELETE_REFUSALS, gridTariffOrganization, prepareDeleteGridTariff } from "../grid-tariffs";

const ORG = "e3100000-0000-4000-8000-000000000001";
const MG = "e3100000-0000-4000-8002-000000000001";
const OTHER_MG = "e3100000-0000-4000-8002-000000000002";
const TARIFF = "e3100000-0000-4000-800b-000000000001";
const SECRET = "permission denied for table grid_tariffs";
const fmt = createFmt({ locale: "en-GB" });

const req = (client: SupabaseClient) =>
  ({
    supabase: client,
    user: { id: "e3100000-0000-4000-8fff-000000000001" } as User,
    roles: [superAdmin()],
    organizationId: ORG,
    params: {},
    search: new URLSearchParams(),
    locale: "en-GB",
    now: new Date("2026-11-28T09:00:00Z"),
    fmt,
  }) as unknown as SurfaceRequest & InstallationRequest;

describe("gridTariffOrganization", () => {
  it("resolves a visible version to its microgrid's organization", async () => {
    const { client, calls } = tableClient({
      grid_tariffs: { data: { id: TARIFF, microgrid_id: MG } },
      microgrids: { data: { id: MG, communities: { org_id: ORG } } },
    });
    expect(await gridTariffOrganization(req(client), TARIFF)).toBe(ORG);
    expect(calls.map((c) => c.table)).toEqual(["grid_tariffs", "microgrids"]);
  });

  it("resolves an id that is not a UUID to nothing, without a query", async () => {
    const { client, calls } = tableClient({ grid_tariffs: { data: { id: TARIFF, microgrid_id: MG } } });
    for (const id of ["not-a-uuid", "", "1", `${TARIFF}x`]) expect(await gridTariffOrganization(req(client), id)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("resolves a version the caller cannot see, or whose microgrid it cannot see, to nothing", async () => {
    expect(await gridTariffOrganization(req(tableClient({ grid_tariffs: { data: null } }).client), TARIFF)).toBeNull();
    const hidden = tableClient({ grid_tariffs: { data: { id: TARIFF, microgrid_id: MG } }, microgrids: { data: null } });
    expect(await gridTariffOrganization(req(hidden.client), TARIFF)).toBeNull();
  });

  it("throws, without the database's message, when the version cannot be read", async () => {
    const { client } = tableClient({ grid_tariffs: { data: null, error: { message: SECRET } } });
    await expect(gridTariffOrganization(req(client), TARIFF)).rejects.toThrow("grid tariff unavailable");
  });
});

describe("prepareDeleteGridTariff", () => {
  it("looks the version up on the path's microgrid and asks for its start date typed", async () => {
    const { client, calls } = tableClient({ grid_tariffs: { data: { id: TARIFF, effective_from: "2026-07-01" } } });
    const out = await prepareDeleteGridTariff(req(client), { params: { id: MG, tariffId: TARIFF } });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.model.typed).toBe("2026-07-01");
    expect(out.model.statement).toContain("2026-07-01");
    expect(out.model.facts).toHaveLength(1);
    expect(calls).toEqual([
      {
        table: "grid_tariffs",
        ops: [
          ["select", ["id, effective_from"]],
          ["eq", ["id", TARIFF]],
          ["eq", ["microgrid_id", MG]],
          ["maybeSingle", []],
        ],
      },
    ]);
  });

  it("answers 404 when the version is not the path's microgrid's (the read finds nothing)", async () => {
    const { client } = tableClient({ grid_tariffs: { data: null } });
    expect(await prepareDeleteGridTariff(req(client), { params: { id: OTHER_MG, tariffId: TARIFF } })).toEqual(
      GRID_TARIFF_DELETE_REFUSALS.notFound,
    );
  });

  it("answers 404 for an id that is not a UUID, without a query", async () => {
    const { client, calls } = tableClient({ grid_tariffs: { data: { id: TARIFF, effective_from: "2026-07-01" } } });
    const cases: Record<string, string>[] = [{ id: MG, tariffId: "nope" }, { id: "nope", tariffId: TARIFF }, { id: MG }];
    for (const params of cases) {
      expect(await prepareDeleteGridTariff(req(client), { params })).toEqual(GRID_TARIFF_DELETE_REFUSALS.notFound);
    }
    expect(calls).toEqual([]);
  });

  it("answers 503 when the read fails, without the database's message", async () => {
    const { client } = tableClient({ grid_tariffs: { data: null, error: { message: SECRET } } });
    const out = await prepareDeleteGridTariff(req(client), { params: { id: MG, tariffId: TARIFF } });
    expect(out).toEqual(GRID_TARIFF_DELETE_REFUSALS.unavailable);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});
