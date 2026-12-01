// readAll joins standard input's bytes before decoding them, so a UTF-8
// character split across chunks reaches `mgm do --input-file -` whole.
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { readAll } from "../cli.ts";

describe("readAll", () => {
  it("keeps a character whose bytes are split across chunks", async () => {
    const bytes = Buffer.from('{"full_name":"José"}', "utf8");
    const at = bytes.indexOf(0xc3) + 1; // inside é
    const stream = Readable.from([bytes.subarray(0, at), bytes.subarray(at)]);
    expect(await readAll(stream)).toBe('{"full_name":"José"}');
  });

  it("reads string chunks as they are", async () => {
    expect(await readAll(Readable.from(["{\"a\":", "\"é\"}"]))).toBe('{"a":"é"}');
  });
});
