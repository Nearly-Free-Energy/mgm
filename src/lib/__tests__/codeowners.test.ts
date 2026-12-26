import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A CODEOWNERS pattern that matches no tracked file protects nothing and GitHub
// does not warn about it (for example after a file is renamed). If this fails,
// update .github/CODEOWNERS in the same change as the move.
const root = path.resolve(__dirname, "../../..");

/** Each line's pattern as it is written, with GitHub's escapes (`\[`). */
function written(): string[] {
  return readFileSync(path.join(root, ".github/CODEOWNERS"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(/\s+/)[0]);
}

/** Each pattern as the path it names: a `\` escape stands for the character after it. */
function patterns(): string[] {
  return written().map((pattern) => pattern.replace(/\\(.)/g, "$1"));
}

describe("CODEOWNERS", () => {
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

  it("lists at least one pattern", () => {
    expect(patterns().length).toBeGreaterThan(0);
  });

  // GitHub skips a line whose `[` or `]` is not escaped ("both `[` and `]`
  // must be escaped"), so a path with a dynamic segment would be owned by nobody.
  it.each(written())("pattern %s escapes its brackets", (pattern) => {
    expect(pattern.replace(/\\./g, "")).not.toMatch(/[[\]]/);
  });

  it.each(patterns())("pattern %s matches a tracked file", (pattern) => {
    const rel = pattern.replace(/^\//, "");
    const matches = pattern.endsWith("/")
      ? tracked.some((f) => f.startsWith(rel))
      : tracked.includes(rel);
    expect(matches).toBe(true);
  });

  // The conformance kit every interface plugin runs is code-owned, on its own line.
  it("owns the conformance kit by its own pattern", () => {
    expect(patterns()).toContain("/src/lib/gui/conformance/");
    expect(tracked.some((f) => f.startsWith("src/lib/gui/conformance/"))).toBe(true);
  });

  // The command line's confirmation step (#299): when there is a terminal,
  // the levels and --yes, the confirmation sent and where an action starts.
  it("owns the command line's confirmation step by its own pattern", () => {
    expect(patterns()).toContain("/packages/mgm-cli/src/act/");
    for (const file of ["do.ts", "terminal.ts", "step.ts", "refs.ts", "prepared.ts", "send.ts"]) {
      expect(tracked).toContain(`packages/mgm-cli/src/act/${file}`);
    }
  });

  const owned = (file: string) =>
    patterns().some((pattern) => {
      const rel = pattern.replace(/^\//, "");
      return pattern.endsWith("/") ? file.startsWith(rel) : file === rel;
    });

  // Decision 4 on #115: the GUI host's routes are code-owned.
  it("owns every file of the GUI host's routes", () => {
    const files = tracked.filter((f) => f.startsWith("src/app/api/gui/"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !owned(f))).toEqual([]);
  });

  // Decision 4 on #115: the layout that checks the session and renders the
  // selected GUI's shell, and the list of GUIs it renders from.
  it.each(["src/app/(gui)/layout.tsx", "src/gui/installed.ts"])("owns %s", (file) => {
    expect(tracked).toContain(file);
    expect(owned(file)).toBe(true);
  });

  // The session resolver (RFC #259 § 2, ADR-008 decision 6): a one-line
  // change to any file it is made of could weaken it, so every one is owned,
  // those outside src/lib/runtime/ by lines of their own.
  it.each([
    "src/middleware.ts",
    "src/lib/runtime/request-session.ts",
    "src/lib/runtime/bearer.ts",
    "src/lib/runtime/caller.ts",
    "src/lib/runtime/credential.ts",
    "src/lib/supabase/server.ts",
    "src/lib/config/client-tokens.ts",
    "src/lib/config/cookie-options.ts",
    "src/lib/security/constant-time.ts",
    "src/lib/auth/access.ts",
  ])("owns the session resolver's %s", (file) => {
    expect(tracked).toContain(file);
    expect(owned(file)).toBe(true);
  });
});
