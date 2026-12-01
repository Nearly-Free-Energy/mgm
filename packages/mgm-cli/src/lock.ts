/**
 * Each token file's own lock (RFC #259 decision 15; ADR-008, Consequences).
 *
 * Supabase Auth rotates refresh tokens, and a refresh token reused outside
 * the project's reuse window (10 seconds locally, `refresh_token_reuse_interval`)
 * can revoke the session's tokens and sign the person out. So a command takes
 * the file's lock before it refreshes, and reads the file again under it
 * (session.ts): two commands never refresh with the same token.
 *
 * The lock is `<token file>.lock`, holding the holder's process id, host
 * name, when it was taken and a random tag. It is written whole to a
 * temporary file first and then linked into place, which fails when a lock
 * is there, so a lock is never seen half-written, even after a command is
 * killed while taking it.
 *
 * When a lock is stale, never while its holder runs:
 * - Taken on this computer: once its process is gone, or when it was taken
 *   before this computer last started. Its age does not count, so a holder
 *   that is slow, suspended (Ctrl-Z) or waiting on the network keeps its
 *   lock however long it takes.
 * - Taken on another computer (a config folder on a network disk), whose
 *   process cannot be seen from here, or a lock whose record cannot be read:
 *   once the file has not been touched for STALE_MS by this computer's
 *   clock. A holder touches its lock every HEARTBEAT_MS while it holds it,
 *   so only a holder that has stopped, or stalled for STALE_MS, loses it.
 *
 * Removing a lock is a rename aside, a check of what was moved, and a
 * delete only of the lock judged removable (same inode and tag, and still
 * stale; or, for its holder, still its own). Anything else that was moved
 * is linked back into place; if another command took the place meanwhile,
 * it is left aside, never deleted, since it may be a running command's.
 * A holder releases its lock the same way, so it never deletes a lock that
 * replaced its own.
 *
 * Taking over a stale lock (takeOver) is done by one waiter at a time: the
 * waiter first takes `<token file>.lock.break`, by the same rules as the
 * lock itself, then checks again that the lock is the stale one it saw. A
 * break lock whose holder stalls is not taken from it while it runs; other
 * waiters wait, and give up after WAIT_MS saying so. A stale lock that
 * cannot be moved (a file system that refuses) is retried until WAIT_MS and
 * then named in the error, so the person can delete it.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { CliError, messageOf } from "./errors.ts";

/** Another computer's lock, or one whose record cannot be read, is stale once untouched for this long. */
export const STALE_MS = 60_000;
/** How often a holder touches its lock while it holds it. */
export const HEARTBEAT_MS = 10_000;
/** How long a command waits for another to finish before giving up. */
export const WAIT_MS = 30_000;
/**
 * A lock taken on this computer more than this long before it last started
 * is stale, whatever process has its id now. The margin covers clock changes.
 */
const BOOT_MARGIN_MS = 5 * 60_000;

type Holder = { pid: number; host: string | null; created: number; tag: string };

export type LockOptions = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Whether a process on this computer is still running. */
  alive?: (pid: number) => boolean;
  waitMs?: number;
  /** How often the holder touches its lock (HEARTBEAT_MS). */
  heartbeatMs?: number;
  /** This computer's name, as locks record it (os.hostname()). */
  host?: string;
  /** When this computer last started, in milliseconds since the epoch. */
  bootedAt?: () => number;
};

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseHolder(text: string): Holder | null {
  try {
    const holder = JSON.parse(text) as Partial<Holder>;
    if (typeof holder.pid !== "number" || typeof holder.created !== "number" || typeof holder.tag !== "string") return null;
    return { pid: holder.pid, host: typeof holder.host === "string" ? holder.host : null, created: holder.created, tag: holder.tag };
  } catch {
    return null;
  }
}

type Seen = { holder: Holder | null; ino: number; mtimeMs: number };

/** Opens without following a symbolic link, and without waiting on a FIFO. */
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * The lock at `lockPath` as it is now: who holds it (null when its record
 * cannot be read) and which file it is. Both come from one open of the file,
 * never following a symbolic link, so the holder and the inode always belong
 * to the same file even if the lock is replaced meanwhile.
 */
async function inspect(lockPath: string): Promise<Seen | null> {
  let handle;
  try {
    handle = await open(lockPath, READ_FLAGS);
  } catch {
    return null;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) return null;
    const holder = parseHolder(await handle.readFile("utf8"));
    return { holder, ino: st.ino, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/** Errors of a file system without hard links; the lock is then made by an exclusive create alone. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

/**
 * Makes `lockPath` holding `holder`; false when a lock is there. The record
 * is written to a temporary file and linked into place, so the lock never
 * exists without it.
 */
async function create(lockPath: string, holder: Holder): Promise<boolean> {
  const text = JSON.stringify(holder);
  const draft = `${lockPath}.${holder.tag}.new`;
  try {
    const handle = await open(draft, "wx", 0o600);
    try {
      await handle.writeFile(text, "utf8");
    } finally {
      await handle.close();
    }
    await link(draft, lockPath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "EEXIST") return false;
    if (!NO_LINKS.has(code)) throw error;
  } finally {
    await unlink(draft).catch(() => {});
  }
  // No hard links here: an exclusive create, then the record.
  let handle;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
  return true;
}

function same(a: Seen, b: Seen): boolean {
  return a.ino === b.ino && (a.holder?.tag ?? null) === (b.holder?.tag ?? null);
}

/**
 * Removes the file at `path` only if what is there, once moved aside,
 * passes `accept`; true when it removed it. Anything else it moved is linked
 * back, or, when another command took `path` meanwhile, left aside: never
 * deleted. Throws when the file is there but cannot be moved.
 */
async function removeIf(path: string, accept: (moved: Seen) => boolean): Promise<boolean> {
  const aside = `${path}.stale.${randomBytes(8).toString("hex")}`;
  try {
    await rename(path, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const moved = await inspect(aside);
  if (moved && accept(moved)) {
    await unlink(aside).catch(() => {});
    return true;
  }
  try {
    await link(aside, path);
  } catch {
    // The place was taken meanwhile: the moved file may be a running
    // command's lock, so it stays where it is.
    return false;
  }
  await unlink(aside).catch(() => {});
  return false;
}

type Rules = { now: () => number; alive: (pid: number) => boolean; here: string; bootedAt: () => number };

/** Whether the lock `seen` is stale (see the top of this file). */
function isStale(seen: Seen, rules: Rules): boolean {
  const { holder } = seen;
  if (holder !== null && holder.host === rules.here) {
    return !rules.alive(holder.pid) || holder.created < rules.bootedAt() - BOOT_MARGIN_MS;
  }
  return rules.now() - seen.mtimeMs > STALE_MS;
}

/** Releases the lock at `path` if it is still the one tagged `tag`. */
async function release(path: string, tag: string): Promise<void> {
  const seen = await inspect(path);
  if (seen?.holder?.tag !== tag) return;
  await removeIf(path, (moved) => same(moved, seen)).catch(() => {});
}

/** Touches the lock at `path`, through one open of it, if it is still the one tagged `tag`. */
async function touch(path: string, tag: string, now: () => number): Promise<void> {
  let handle;
  try {
    handle = await open(path, READ_FLAGS);
  } catch {
    return;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || parseHolder(await handle.readFile("utf8"))?.tag !== tag) return;
    const at = new Date(now());
    await handle.utimes(at, at);
  } catch {
    // The next touch tries again.
  } finally {
    await handle.close();
  }
}

/**
 * Removes the stale lock at `lockPath`, one waiter at a time (see the top of
 * this file). True only when it removed it; false when another waiter holds
 * the break lock or the lock is no longer stale, so the caller waits before
 * it tries again. Throws when the stale lock cannot be moved.
 */
async function takeOver(lockPath: string, rules: Rules, holder: () => Holder): Promise<boolean> {
  const breakPath = `${lockPath}.break`;
  const mine = holder();
  if (!(await create(breakPath, mine))) {
    const breaker = await inspect(breakPath);
    if (breaker && isStale(breaker, rules)) {
      await removeIf(breakPath, (moved) => same(moved, breaker) && isStale(moved, rules));
    }
    return false;
  }
  try {
    const seen = await inspect(lockPath);
    if (!seen || !isStale(seen, rules)) return false;
    return await removeIf(lockPath, (moved) => same(moved, seen) && isStale(moved, rules));
  } finally {
    await release(breakPath, mine.tag);
  }
}

function busy(lockPath: string, seen: Seen | null, here: string, stuck: unknown): CliError {
  if (stuck !== null) {
    return new CliError(
      "stale_lock",
      `mgm could not remove ${lockPath}, left by an mgm command that has stopped (${messageOf(stuck)}). Delete it yourself, then try again.`,
    );
  }
  const holder = seen?.holder;
  const who = holder && holder.host === here ? `Another mgm command (process ${holder.pid})` : "Another mgm command";
  return new CliError(
    "busy",
    `${who} is using this sign-in. Wait for it to finish, then try again. If no mgm command is running, delete ${lockPath}.`,
  );
}

/** Runs `fn` while holding the lock of the token file at `path`, touching the lock every HEARTBEAT_MS. */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rules: Rules = {
    now,
    alive: options.alive ?? processAlive,
    here: options.host ?? hostname(),
    bootedAt: options.bootedAt ?? (() => Date.now() - uptime() * 1000),
  };
  const lockPath = `${path}.lock`;
  const record = (): Holder => ({ pid: process.pid, host: rules.here, created: now(), tag: randomBytes(12).toString("hex") });
  const started = now();
  const mine = record();
  let pause = 25;
  let stuck: unknown = null;

  for (;;) {
    if (await create(lockPath, mine)) break;
    const seen = await inspect(lockPath);
    if (now() - started > (options.waitMs ?? WAIT_MS)) throw busy(lockPath, seen, rules.here, stuck);
    if (seen && isStale(seen, rules)) {
      try {
        if (await takeOver(lockPath, rules, record)) continue;
        stuck = null;
      } catch (error) {
        stuck = error;
      }
    }
    await sleep(pause);
    pause = Math.min(pause * 2, 500);
  }

  let touching = Promise.resolve();
  const heartbeat = setInterval(() => {
    touching = touching.then(() => touch(lockPath, mine.tag, now));
  }, options.heartbeatMs ?? HEARTBEAT_MS);
  heartbeat.unref();
  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    await touching;
    await release(lockPath, mine.tag);
  }
}
