/**
 * This mgm's version, for `mgm --version`: the version in the nearest
 * package.json above the running file. In a checkout that is this package's
 * own (`0.0.0-dev`); in the release archive it is the archive's, which the
 * build stamps with the release's version (scripts/release/cli_archive.py,
 * which lays the archive out so that its package.json is the nearest one; if
 * that layout changes, revisit this).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The name the nearest package.json must carry; any other answers "unknown". */
export const PACKAGE_NAME = "mgm-cli";

/** Reads the version from the nearest package.json at or above `directory`. */
export function versionFrom(directory: string, read: (file: string) => string | null = readIfPresent): string {
  let current = directory;
  for (;;) {
    const text = read(join(current, "package.json"));
    if (text !== null) {
      try {
        const data = JSON.parse(text) as { name?: unknown; version?: unknown };
        return data.name === PACKAGE_NAME && typeof data.version === "string" && data.version ? data.version : "unknown";
      } catch {
        return "unknown";
      }
    }
    const parent = dirname(current);
    if (parent === current) return "unknown";
    current = parent;
  }
}

/** The version of the mgm whose module `moduleUrl` is (pass `import.meta.url`). */
export function cliVersion(moduleUrl: string): string {
  return versionFrom(dirname(fileURLToPath(moduleUrl)));
}

/** A file's text, or null when it cannot be read, so the search goes on upwards. */
function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
