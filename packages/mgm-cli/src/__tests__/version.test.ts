/**
 * `mgm --version` reads the nearest package.json above the running file
 * (version.ts): this package's own in a checkout, the archive's in a release
 * (#300).
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { cliVersion, versionFrom } from "../version.ts";

const files = (entries: Record<string, string>) => (file: string) => entries[file] ?? null;

describe("the CLI's version", () => {
  it("is this package's own version in a checkout", () => {
    const own = JSON.parse(readFileSync(path.join(__dirname, "../../package.json"), "utf8")) as { version: string };
    expect(cliVersion(new URL("../mgm.ts", import.meta.url).href)).toBe(own.version);
  });

  it("is the nearest package.json's, found by walking up, as the archive lays it out", () => {
    const read = files({ "/pkg/package.json": JSON.stringify({ name: "mgm-cli", version: "0.0.99" }) });
    expect(versionFrom("/pkg/dist/packages/mgm-cli/src", read)).toBe("0.0.99");
  });

  it("is unknown when the nearest package.json is another package's, is unreadable JSON, or there is none", () => {
    expect(versionFrom("/a/b", files({ "/a/package.json": JSON.stringify({ name: "other", version: "1.0.0" }) }))).toBe("unknown");
    expect(versionFrom("/a/b", files({ "/a/b/package.json": "{" }))).toBe("unknown");
    expect(versionFrom("/a/b", files({}))).toBe("unknown");
  });
});
