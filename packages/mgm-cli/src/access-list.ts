/**
 * macOS access lists (ACLs) on the token store's files and folders.
 *
 * The mode bits do not show an access list, and an entry inherited from a
 * folder (`file_inherit`) can let others read a file whose mode is 0600. So
 * on macOS the store also reads each file's and folder's access list with
 * `/bin/ls -led` and refuses one with an entry that allows anything; on a
 * write it first removes the list from what mgm owns with `/bin/chmod -N`.
 * Deny entries, such as the `group:everyone deny delete` macOS puts on a
 * home folder, give no one access and are left alone.
 *
 * Both programs are run with an argument array and no shell. On Linux the
 * mode check already covers POSIX ACLs, which show in the group bits
 * through the mask, so nothing is run there. If `ls -led` ever prints the
 * list in another shape, `allowEntries` reads nothing from it: revisit this
 * with the macOS version that changed it.
 */
import { execFileSync } from "node:child_process";

/** Runs a program with arguments and no shell, and returns what it printed; throws when it fails. */
export type Runner = (program: string, args: string[]) => string;

export const runProgram: Runner = (program, args) =>
  execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });

/** An access-list entry as `ls -le` prints it under its file: ` 0: group:everyone inherited allow read`. */
const ENTRY = /^ *\d+: (.*)$/;

/**
 * The entries that allow something, for each of `paths` that has any, from
 * one `ls -led` of them all. Each entry line follows the line naming its
 * file, which ends with the path.
 */
export function allowEntries(run: Runner, paths: string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (paths.length === 0) return found;
  const output = run("/bin/ls", ["-led", "--", ...paths]);
  const byLength = [...paths].sort((a, b) => b.length - a.length);
  let current: string | null = null;
  for (const line of output.split("\n")) {
    const entry = ENTRY.exec(line);
    if (!entry) {
      if (line.trim() !== "") current = byLength.find((path) => line.endsWith(` ${path}`)) ?? null;
      continue;
    }
    if (current === null || !/\ballow\b/.test(entry[1])) continue;
    found.set(current, [...(found.get(current) ?? []), entry[1].trim()]);
  }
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
