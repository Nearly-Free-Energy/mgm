/**
 * The token store (RFC #259 decision 15; ADR-008, Consequences). README.md
 * describes it for people; this is the code.
 *
 * - One file per installation and client kind:
 *   `<base>/installations/<installationKey>/<kind>.json`. `mgm login` writes
 *   only the operator file; `mgm mcp` (D1) writes and reads the agent file
 *   and never the operator one. Each file names its client id inside.
 * - `<base>/config.json` names the installation a command uses when it is
 *   given no `--url`, and the addresses `mgm login` was given that redirect
 *   to an installation's own (`aliases`), so `--url <alias>` finds its file.
 *   It is changed under its own lock, as a token file is refreshed.
 * - Every directory mgm makes is 0700 and every file 0600. A file is
 *   written to a new temporary file, checked, and renamed over the old one,
 *   so a reader never sees half a file. The check refuses a file the file
 *   system left readable by others (some report every file as 0777), and
 *   deletes it.
 * - Every read opens the file without following a symbolic link (and
 *   without waiting on a FIFO) and refuses one that is not a regular file of
 *   this user's that only this user can read, saying why. It also checks the
 *   folders from the base down to the file, as a write does, but changes
 *   nothing.
 * - The checks cover the base and what is under it, not the folders above
 *   it. A write narrows a folder of the base's that others can list to 0700;
 *   a folder others can write to is refused instead, since its files may
 *   have been changed.
 * - On macOS each file and folder's access list is checked too
 *   (access-list.ts): an entry that allows anyone but this user anything is
 *   refused on a read and removed from what mgm owns on a write, and a list
 *   mgm cannot read whole is refused.
 *
 * Windows is refused for now (assertSupportedPlatform): Node reports every
 * file there as readable by everyone, so the owner-only check cannot be made
 * from the mode, and how to check it from the file's access list is open
 * (#297).
 */
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import type { ClientKind } from "../../../src/lib/auth/discovery-answer.ts";
import { type Runner, allowEntries, removeAccessList, runProgram } from "./access-list.ts";
import { CliError, messageOf } from "./errors.ts";
import { usableUrl } from "./http.ts";
import { type LockOptions, withFileLock } from "./lock.ts";

export type { ClientKind };

export type Env = Readonly<Record<string, string | undefined>>;

/** Refuses a platform where the owner-only check cannot be made yet. */
export function assertSupportedPlatform(platform: string): void {
  if (platform === "win32") {
    throw new CliError(
      "unsupported_platform",
      "mgm keeps its sign-in only on macOS and Linux for now: on Windows it cannot yet check that only you can read the token file. Use MGM in a browser, or mgm from WSL.",
    );
  }
}

/**
 * Where mgm keeps its files: `$XDG_CONFIG_HOME/mgm` when that is set, else
 * `~/Library/Application Support/mgm` on macOS and `~/.config/mgm`
 * elsewhere.
 */
export function configBase(env: Env, platform: string, home: string): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg && xdg.startsWith("/")) return join(xdg, "mgm");
  if (platform === "darwin") return join(home, "Library", "Application Support", "mgm");
  return join(home, ".config", "mgm");
}

/**
 * A file-name-safe key for an installation's origin, one per origin:
 * `<scheme>+<host>[+<port>]`. A host character other than a letter, digit,
 * `.` or `-` is written `_` and its two hex digits (`[::1]` becomes
 * `_3a_3a1`), so no two origins share a key and `+` only ever separates.
 */
export function installationKey(origin: string): string {
  const url = new URL(origin);
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, (c) => `_${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  const parts = [url.protocol.replace(/:$/, ""), host];
  if (url.port) parts.push(url.port);
  return parts.join("+");
}

export function tokenFilePath(base: string, origin: string, kind: ClientKind): string {
  return join(base, "installations", installationKey(origin), `${kind}.json`);
}

export function configFilePath(base: string): string {
  return join(base, "config.json");
}

/** What a token file holds. */
export type TokenFile = {
  v: 1;
  /** The installation's origin (its MGM_APP_URL's). */
  installation: string;
  supabase_url: string;
  anon_key: string;
  token_url: string;
  client_id: string;
  kind: ClientKind;
  access_token: string;
  refresh_token: string;
  /** When the access token expires, in milliseconds since the epoch. */
  expires_at: number;
  user: { id: string; email: string | null };
  saved_at: string;
};

type Config = { current: string | null; aliases: Record<string, string> };

const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

/**
 * Where the store runs: the platform, how it runs a program, and the user
 * name whose own entries an access list may carry (for macOS access lists).
 */
export type StoreOptions = { platform?: string; run?: Runner; user?: string | null };

function currentUserName(): string | null {
  try {
    return userInfo().username;
  } catch {
    return null;
  }
}

/**
 * The checks and writes, for one user. `uid` is the user's id, or
 * undefined where the platform has none (the owner check is then skipped).
 */
export class Store {
  readonly base: string;
  private readonly uid: number | undefined;
  private readonly platform: string;
  private readonly run: Runner;
  private readonly user: string | null;

  constructor(base: string, uid: number | undefined, options: StoreOptions = {}) {
    this.base = base;
    this.uid = uid;
    this.platform = options.platform ?? process.platform;
    this.run = options.run ?? runProgram;
    this.user = options.user !== undefined ? options.user : currentUserName();
  }

  /**
   * Checks `dir` and every directory between it and the base, and returns
   * them, base first. Refuses one that is a symbolic link, belongs to
   * someone else, or that others may write to (they could then replace a
   * token file). With `narrow`, one others may only list or enter is made
   * 0700.
   */
  private async directories(dir: string, narrow: boolean): Promise<string[]> {
    const steps = relative(this.base, dir).split(sep).filter(Boolean);
    const dirs: string[] = [];
    let current = this.base;
    for (const step of [null, ...steps]) {
      if (step) current = join(current, step);
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new CliError("unsafe_directory", `${current} is not a plain directory. Move it away, then try again.`);
      }
      if (this.uid !== undefined && st.uid !== this.uid) {
        throw new CliError("unsafe_directory", `${current} belongs to another user. Move it away, then try again.`);
      }
      if ((st.mode & 0o022) !== 0) {
        throw new CliError("unsafe_directory", `Others can write to ${current}. Run: chmod 700 '${current}'`);
      }
      if (narrow && (st.mode & 0o077) !== 0) await chmod(current, DIRECTORY_MODE);
      dirs.push(current);
    }
    return dirs;
  }

  /** On macOS, the access-list entries that allow anyone but this user anything, by path (access-list.ts); nothing elsewhere. */
  private accessAllowed(paths: string[]): Map<string, string[]> {
    if (this.platform !== "darwin") return new Map();
    try {
      return allowEntries(this.run, paths, this.user);
    } catch (error) {
      throw new CliError("unsafe_file", `mgm could not read the access list of ${paths.join(", ")} (${messageOf(error)}), so it will not use them.`);
    }
  }

  /**
   * On macOS, removes the access list of each of `paths` (all mgm's own)
   * that allows anyone but this user anything, and refuses one whose list stays.
   */
  private narrowAccessLists(paths: string[], code: "unsafe_directory" | "unsafe_file"): void {
    const found = this.accessAllowed(paths);
    if (found.size === 0) return;
    for (const path of found.keys()) {
      try {
        removeAccessList(this.run, path);
      } catch {
        // Checked again below.
      }
    }
    const [left] = this.accessAllowed([...found.keys()]);
    if (left) {
      throw new CliError(
        code,
        `mgm could not remove the access list of ${left[0]}, which lets others in (${left[1].join("; ")}), so it saved nothing. Run: chmod -N '${left[0]}'`,
      );
    }
  }

  /**
   * Makes `dir` and every directory between it and the base, 0700 (see
   * directories), and on macOS removes any access list of theirs that
   * allows anyone but this user anything.
   */
  async privateDirectory(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
    this.narrowAccessLists(await this.directories(dir, true), "unsafe_directory");
  }

  /** Writes `text` to `path`, readable and writable by this user only, replacing it whole. */
  async writePrivate(path: string, text: string): Promise<void> {
    await this.privateDirectory(dirname(path));
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const handle = await open(temporary, "wx", FILE_MODE);
    let renamed = false;
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
      const st = await handle.stat();
      if ((st.mode & 0o077) !== 0 || (this.uid !== undefined && st.uid !== this.uid)) {
        throw new CliError(
          "unsafe_file",
          `mgm could not make ${path} readable only by you (the file system gave it mode ${(st.mode & 0o777).toString(8)}), so it saved nothing. Keep mgm's files on a disk with Unix permissions, for example by setting XDG_CONFIG_HOME to a folder on one.`,
        );
      }
      this.narrowAccessLists([temporary], "unsafe_file");
      await handle.close();
      await rename(temporary, path);
      renamed = true;
    } finally {
      if (!renamed) {
        await handle.close().catch(() => {});
        await unlink(temporary).catch(() => {});
      }
    }
  }

  /**
   * The text of `path`, or null when there is none. Refuses a symbolic link,
   * a file of another user's, a file others can read or write, and a file in
   * a folder that directories refuses; on macOS also a file or folder whose
   * access list allows anyone but this user anything.
   */
  async readPrivate(path: string): Promise<string | null> {
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      if (code === "ELOOP") {
        throw new CliError("unsafe_file", `${path} is a symbolic link, so mgm will not read it. Delete it and run mgm login again.`);
      }
      // A folder above it this user cannot read, or one that is not a
      // folder: the folder check says which and what to do, where the raw
      // error would not.
      if (code === "EACCES" || code === "ENOTDIR") await this.directories(dirname(path), false);
      throw error;
    }
    try {
      const st = await handle.stat();
      if (!st.isFile()) throw new CliError("unsafe_file", `${path} is not a plain file. Delete it and run mgm login again.`);
      if (this.uid !== undefined && st.uid !== this.uid) {
        throw new CliError("unsafe_file", `${path} belongs to another user, so mgm will not use it. Delete it and run mgm login again.`);
      }
      if ((st.mode & 0o077) !== 0) {
        throw new CliError(
          "unsafe_file",
          `Others can read ${path} (mode ${(st.mode & 0o777).toString(8)}), so mgm will not use it. Run: chmod 600 '${path}'. If someone else may have read it, revoke the app from Connected apps in MGM and run mgm login again.`,
        );
      }
      const dirs = await this.directories(dirname(path), false);
      const found = this.accessAllowed([path, ...dirs]);
      const onFile = found.get(path);
      if (onFile) {
        throw new CliError(
          "unsafe_file",
          `Others may read ${path}: its access list allows ${onFile.join("; ")}. So mgm will not use it. Run: chmod -N '${path}'. If someone else may have read it, revoke the app from Connected apps in MGM and run mgm login again.`,
        );
      }
      for (const [dir, entries] of found) {
        throw new CliError(
          "unsafe_directory",
          `The access list of ${dir} lets others in (${entries.join("; ")}), so mgm will not use the files in it. Run: chmod -N '${dir}'`,
        );
      }
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  /** Runs `fn` holding the lock of the file at `path` (a token file or config.json; lock.ts), in its private directory. */
  async withLock<T>(path: string, fn: () => Promise<T>, options?: LockOptions): Promise<T> {
    await this.privateDirectory(dirname(path));
    return withFileLock(path, fn, options);
  }

  /** True when something is at `path`, read without following a symbolic link; for naming a file, never for reading it. */
  async exists(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  /** Deletes `path`; nothing when it is already gone. */
  async remove(path: string): Promise<void> {
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  async readToken(path: string): Promise<TokenFile | null> {
    const text = await this.readPrivate(path);
    if (text === null) return null;
    let file: Partial<TokenFile> | null = null;
    try {
      file = JSON.parse(text) as Partial<TokenFile>;
    } catch {
      file = null;
    }
    if (
      file?.v !== 1 ||
      typeof file.installation !== "string" ||
      typeof file.supabase_url !== "string" ||
      typeof file.access_token !== "string" ||
      typeof file.refresh_token !== "string" ||
      typeof file.client_id !== "string" ||
      typeof file.token_url !== "string" ||
      typeof file.anon_key !== "string" ||
      typeof file.expires_at !== "number" ||
      typeof file.user !== "object" ||
      file.user === null ||
      (file.kind !== "operator" && file.kind !== "agent")
    ) {
      throw new CliError("bad_token_file", `${path} is not a token file this mgm can read. Run mgm login again.`);
    }
    // The addresses a token is sent to, held to the rules mgm login checked
    // them by (discovery.ts), so an edited file sends its token nowhere else.
    for (const key of ["installation", "supabase_url", "token_url"] as const) {
      if (!usableUrl(file[key])) {
        throw new CliError(
          "bad_token_file",
          `${path} names ${JSON.stringify(file[key])} as its ${key}, an address mgm will not send a token to (https only, or http on this computer), so it will not use the file. Delete it and run mgm login again.`,
        );
      }
    }
    // Supabase Auth's token endpoint is on the origin of the file's Supabase
    // URL, as mgm login checked it (discovery.ts). Which Supabase an
    // installation uses cannot be checked from the file without asking it,
    // so the Supabase URL itself is held only to the address rules.
    if (new URL(file.token_url).origin !== new URL(file.supabase_url).origin) {
      throw new CliError(
        "bad_token_file",
        `${path} names a token endpoint (${file.token_url}) that is not on its Supabase URL's origin (${file.supabase_url}), so mgm will not send its token. Delete the file and run mgm login again.`,
      );
    }
    // A file under installations/ belongs to the installation its folder is named for.
    const folder = dirname(path);
    if (
      new URL(file.installation).origin !== file.installation ||
      (dirname(folder) === join(this.base, "installations") && basename(folder) !== installationKey(file.installation))
    ) {
      throw new CliError(
        "bad_token_file",
        `${path} holds a sign-in to ${file.installation}, not to the installation its folder is named for, so mgm will not send its token. Delete the file and run mgm login again.`,
      );
    }
    return file as TokenFile;
  }

  writeToken(path: string, file: TokenFile): Promise<void> {
    return this.writePrivate(path, `${JSON.stringify(file, null, 2)}\n`);
  }

  private async readConfig(): Promise<Config> {
    const text = await this.readPrivate(configFilePath(this.base));
    const config: Config = { current: null, aliases: {} };
    if (text === null) return config;
    try {
      const raw = JSON.parse(text) as { current?: unknown; aliases?: unknown };
      if (typeof raw.current === "string") config.current = raw.current;
      if (typeof raw.aliases === "object" && raw.aliases !== null && !Array.isArray(raw.aliases)) {
        for (const [alias, origin] of Object.entries(raw.aliases)) {
          if (typeof origin === "string") config.aliases[alias] = origin;
        }
      }
    } catch {
      // An unreadable config names nothing; the next login rewrites it.
    }
    return config;
  }

  /** The installation commands use when given no `--url`, or null. */
  async currentInstallation(): Promise<string | null> {
    return (await this.readConfig()).current;
  }

  /** The installation's own origin that `typed` redirected to at `mgm login`, or null. */
  async aliasOf(typed: string): Promise<string | null> {
    return (await this.readConfig()).aliases[typed] ?? null;
  }

  /**
   * Makes `origin` the installation commands use without `--url`, and, when
   * the person typed another address that led there, remembers it.
   */
  async setCurrentInstallation(origin: string, typed?: string): Promise<void> {
    await this.writeConfig(origin, typed, true);
  }

  /**
   * Remembers that `typed` led to `origin`, as setCurrentInstallation does,
   * but leaves the current installation as it is: for `mgm login --agent`,
   * whose sign-in does not move the command line's default.
   */
  async rememberAlias(origin: string, typed: string): Promise<void> {
    await this.writeConfig(origin, typed, false);
  }

  /**
   * Reads, changes and rewrites config.json under its own lock
   * (`config.json.lock`, lock.ts), so two logins at once, such as
   * `mgm login` and `mgm login --agent`, both keep what they wrote.
   */
  private async writeConfig(origin: string, typed: string | undefined, makeCurrent: boolean): Promise<void> {
    const path = configFilePath(this.base);
    await this.withLock(
      path,
      async () => {
        const config = await this.readConfig().catch((): Config => ({ current: null, aliases: {} }));
        if (makeCurrent) config.current = origin;
        if (typed !== undefined && typed !== origin) config.aliases[typed] = origin;
        else if (typed !== undefined) delete config.aliases[typed];
        await this.writePrivate(path, `${JSON.stringify({ v: 1, ...config }, null, 2)}\n`);
      },
    );
  }
}
