/**
 * macOS access lists (ACLs) on the token store's files and folders.
 *
 * The mode bits do not show an access list, and an entry inherited from a
 * folder (`file_inherit`) can let others read a file whose mode is 0600. So
 * on macOS the store also reads each file's and folder's access list with
 * `/bin/ls -led` and refuses one with an entry that allows anyone but its
 * owner anything; on a write it first removes the list from what mgm owns
 * with `/bin/chmod -N`. Deny entries, such as the `group:everyone deny
 * delete` macOS puts on a home folder, give no one access and are left
 * alone, and so are the owner's own `user:<name> allow` entries, which give
 * the owner nothing it does not have.
 *
 * Both programs are run with an argument array and no shell. On Linux the
 * mode check already covers POSIX ACLs, which show in the group bits
 * through the mask, so nothing is run there. Output `allowEntries` cannot
 * read whole (an entry it cannot place under one of the paths, a line in
 * another shape, a path it does not find) is an error, never an empty list:
 * if `ls -led` ever prints the list in another shape, every macOS read and
 * write is refused, and this needs revisiting with the macOS version that
 * changed it.
 */
import { execFileSync } from "node:child_process";

/** Runs a program with arguments and no shell, and returns what it printed; throws when it fails. */
export type Runner = (program: string, args: string[]) => string;

export const runProgram: Runner = (program, args) =>
  execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });

/** An access-list entry line as `ls -le` prints it under its file: ` 0: group:everyone inherited allow read`. */
const ENTRY_LINE = /^ *\d+: /;
/**
 * Its parts: who it is for (`user:<name>`, `group:<name>` or an id), whether
 * it is inherited, allow or deny, and the rights. The rights hold no space,
 * so the last ` allow ` or ` deny ` before them is the entry's own, whatever
 * the name holds.
 */
const ENTRY = /^ *\d+: (.+?)( inherited)? (allow|deny) ([a-z_,]+)$/;

/**
 * The entries that allow anyone but `owner` (a user name) something, for
 * each of `paths` that has any, from one `ls -led` of them all. Each entry
 * line follows the line naming its file, which ends with the path. Throws
 * when the output cannot be read whole.
 */
export function allowEntries(run: Runner, paths: string[], owner: string | null): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (paths.length === 0) return found;
  const output = run("/bin/ls", ["-led", "--", ...paths]);
  const byLength = [...paths].sort((a, b) => b.length - a.length);
  const listed = new Set<string>();
  let current: string | null = null;
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    if (!ENTRY_LINE.test(line)) {
      current = byLength.find((path) => line.endsWith(` ${path}`)) ?? null;
      if (current === null) throw new Error(`ls printed a line mgm cannot place under any of the paths: ${JSON.stringify(line.slice(0, 200))}`);
      listed.add(current);
      continue;
    }
    const entry = ENTRY.exec(line);
    if (current === null || entry === null) throw new Error(`ls printed an access-list entry mgm cannot read: ${JSON.stringify(line.slice(0, 200))}`);
    const [, who, , kind] = entry;
    if (kind !== "allow" || (owner !== null && who === `user:${owner}`)) continue;
    found.set(current, [...(found.get(current) ?? []), line.replace(ENTRY_LINE, "").trim()]);
  }
  const missing = paths.find((path) => !listed.has(path));
  if (missing !== undefined) throw new Error(`ls did not list ${missing}`);
  return found;
}

/**
 * Removes every access-list entry from `path`, which mgm owns. macOS's
 * chmod takes no `--` after -N, so a relative path is given as `./…` and
 * can never be read as an option.
 */
export function removeAccessList(run: Runner, path: string): void {
  run("/bin/chmod", ["-N", path.startsWith("/") ? path : `./${path}`]);
}
