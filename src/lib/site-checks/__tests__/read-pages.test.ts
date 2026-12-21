import { describe, expect, it } from "vitest";
import { PAGE_ROWS, readPages, SiteChecksReadError } from "../read";

/** A fake server holding `total` rows that answers at most `limit` rows a request. */
function server(total: number, limit: number) {
  const asked: [number, number][] = [];
  const page = async (from: number, to: number) => {
    asked.push([from, to]);
    const end = Math.min(to + 1, from + limit, total);
    return { data: Array.from({ length: Math.max(0, end - from) }, (_, i) => from + i), error: null };
  };
  return { page, asked };
}

describe("readPages", () => {
  it("reads every row when the server's limit is lower than PAGE_ROWS", async () => {
    const { page } = server(1200, 500);
    const rows = await readPages(page, "rows");
    expect(rows).toHaveLength(1200);
    expect(rows).toEqual(Array.from({ length: 1200 }, (_, i) => i));
  });

  it("reads every row past PAGE_ROWS and stops on the empty page", async () => {
    const { page, asked } = server(PAGE_ROWS + 5, PAGE_ROWS);
    const rows = await readPages(page, "rows");
    expect(rows).toHaveLength(PAGE_ROWS + 5);
    expect(asked.map(([from]) => from)).toEqual([0, PAGE_ROWS, PAGE_ROWS + 5]);
  });

  it("gives nothing for an empty table", async () => {
    const { page } = server(0, PAGE_ROWS);
    expect(await readPages(page, "rows")).toEqual([]);
  });

  it("throws when a page fails, rather than giving a short list", async () => {
    let calls = 0;
    const page = async () => (calls++ === 0 ? { data: [1, 2], error: null } : { data: null, error: { message: "boom" } });
    await expect(readPages(page, "rows")).rejects.toBeInstanceOf(SiteChecksReadError);
  });
});
