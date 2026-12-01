// readAll joins standard input's bytes before decoding them, so a UTF-8
// character split across chunks reaches `mgm do --input-file -` whole, and
// stops at its limit without reading the rest.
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

  it("answers null once the stream holds more than the limit, and reads no further", async () => {
    let pulled = 0;
    async function* chunks() {
      for (let i = 0; i < 10; i += 1) {
        pulled += 1;
        yield Buffer.alloc(4, 0x61);
      }
    }
    expect(await readAll(Readable.from(chunks()), 40)).toBe("a".repeat(40));
    pulled = 0;
    expect(await readAll(Readable.from(chunks()), 7)).toBeNull();
    expect(pulled).toBeLessThan(10);
  });
});
