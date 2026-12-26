/**
 * Community management's organization-microgrids contract: the mapping to an
 * id and a name, and the reader's one query (the organization a filter on
 * the microgrid's join to its community, the id and name its only columns,
 * the count exact), its bound on the page and its check of each row. The
 * database half is in src/lib/supabase/__tests__/record_contract_readers.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { toOrganizationMicrogrid } from "../organization-microgrids";
import {
  ORGANIZATION_MICROGRIDS_MAX,
  createOrganizationMicrogridReader,
} from "../infrastructure/organization-microgrid-reader";

const ORG = "0e740000-0000-4000-8000-000000000001";
const OTHER = "0e740000-0000-4000-8000-000000000002";

function fakeClient(answer: { data: unknown[] | null; error: { message: string } | null; count: number | null }) {
  const calls: { method: string; args: unknown[] }[] = [];
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }
  builder.then = (resolve: (value: unknown) => unknown) => resolve(answer);
  const from = vi.fn(() => builder);
  return { client: { from } as never, from, calls };
}

describe("toOrganizationMicrogrid", () => {
  it("carries the id and the trimmed name, and nothing else", () => {
    expect(toOrganizationMicrogrid({ id: "m1", name: "  Hillside  ", ems_url: "x" } as never)).toEqual({ id: "m1", name: "Hillside" });
  });

  it("names a microgrid with no name", () => {
    expect(toOrganizationMicrogrid({ id: "m1", name: null }).name).toBe("(unnamed)");
    expect(toOrganizationMicrogrid({ id: "m1", name: "  " }).name).toBe("(unnamed)");
  });
});

describe("the organization-microgrid reader", () => {
  it("reads the id and name, filtered to the organization in its query, by name then id, with an exact count", async () => {
    const fake = fakeClient({ data: [{ id: "m1", name: "Hillside", communities: { org_id: ORG } }], error: null, count: 3 });
    const page = await createOrganizationMicrogridReader({ client: fake.client, organizationId: ORG }).list({ limit: 1 });
    expect(page).toEqual({ microgrids: [{ id: "m1", name: "Hillside" }], total: 3 });
    expect(fake.from).toHaveBeenCalledWith("microgrids");
    expect(fake.calls).toEqual([
      { method: "select", args: ["id, name, communities!inner ( org_id )", { count: "exact" }] },
      { method: "eq", args: ["communities.org_id", ORG] },
      { method: "order", args: ["name", { ascending: true }] },
      { method: "order", args: ["id", { ascending: true }] },
      { method: "limit", args: [1] },
    ]);
  });

  it("holds the page between one and its maximum", async () => {
    for (const [asked, sent] of [
      [0, 1],
      [-5, 1],
      [Number.NaN, 1],
      [2.7, 2],
      [ORGANIZATION_MICROGRIDS_MAX + 1, ORGANIZATION_MICROGRIDS_MAX],
    ] as const) {
      const fake = fakeClient({ data: [], error: null, count: 0 });
      await createOrganizationMicrogridReader({ client: fake.client, organizationId: ORG }).list({ limit: asked });
      expect(fake.calls.at(-1), String(asked)).toEqual({ method: "limit", args: [sent] });
    }
  });

  it("throws on a row outside the organization rather than returning it, a failed read, or a missing count", async () => {
    const outside = fakeClient({ data: [{ id: "m2", name: "Elsewhere", communities: [{ org_id: OTHER }] }], error: null, count: 1 });
    await expect(createOrganizationMicrogridReader({ client: outside.client, organizationId: ORG }).list({ limit: 10 })).rejects.toThrow(
      "microgrid m2 is outside the organization"
    );
    const failed = fakeClient({ data: null, error: { message: "down" }, count: null });
    await expect(createOrganizationMicrogridReader({ client: failed.client, organizationId: ORG }).list({ limit: 10 })).rejects.toThrow(
      "organization microgrids: down"
    );
    const uncounted = fakeClient({ data: [], error: null, count: null });
    await expect(createOrganizationMicrogridReader({ client: uncounted.client, organizationId: ORG }).list({ limit: 10 })).rejects.toThrow(
      "the count did not come back"
    );
  });
});
