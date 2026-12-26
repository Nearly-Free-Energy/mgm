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
 * name, boot id (thisBoot), when it was taken and a random tag. It is
 * written whole to a temporary file first and then linked into place, which
 * fails when a lock is there, so a lock is never seen half-written, even
 * after a command is killed while taking it.
 *
 * When a lock is stale, never while its holder runs and keeps touching it:
 * - Any lock: once this waiter has seen the same file (inode, tag and
 *   modification time) unchanged for STALE_MS by its own monotonic clock
 *   (`performance.now()`), which setting the wall clock does not move, so a
 *   step in the waiter's own clock (NTP, or a person setting it) cannot
 *   shorten STALE_MS. A holder touches its lock every HEARTBEAT_MS while it
 *   holds it, which changes the modification time, so a holder that runs
 *   keeps its lock however long it takes and however old the lock is, and
 *   only one that has stopped, or stalled for STALE_MS (suspended with
 *   Ctrl-Z, say), loses it. The time a touch writes is never compared with
 *   the waiter's clock, so computers whose clocks differ judge each other's
 *   locks correctly. A waiter that has not yet seen a lock change waits
 *   past WAIT_MS until it can judge it, so it does not give up on a lock it
 *   was about to find stale (judging).
 * - Taken during this boot of this computer (the same host name and boot
 *   id): also at once, when its process is gone, so a command that was
 *   killed holds nobody up. That its process id is in use does not keep the
 *   lock by itself, since the id may now be another process's: a container
 *   that restarts keeps its host name and the boot id of the computer it
 *   runs on, and numbers its processes from 1 again, so the lock a killed
 *   command left there names a process id that is running once more. Such
 *   a lock is taken over by the first rule, like one from another computer
 *   (taken with a config folder on a network disk, or on a computer with
 *   the same host name; taken on this one before it last started; taken
 *   where the boot id cannot be read; or with a record that cannot be
 *   read). If holders stop touching their locks, the first rule would take
 *   a running holder's lock: revisit it with touch and HEARTBEAT_MS.
 *
 * Removing a lock is a rename aside, a check of what was moved, and a
 * delete only of the lock judged removable (the same inode, tag and
 * modification time, and still stale by the rules above; or, for its
 * holder, still its own). Anything else that was moved is linked back into
 * place (copied back, with an exclusive create, on a file system without
 * hard links); if another command took the place meanwhile, it is left
 * aside, never deleted, since it may be a running command's. A holder
 * releases its lock the same way, so it never deletes a lock that replaced
 * its own. While a lock is aside its place is empty, so a command that
 * takes the place then runs; when what was moved turns out to be a running
 * holder's lock (it changed between the check and the move, within
 * milliseconds), that holder and the new command can then overlap. The
 * check just before the move keeps this to a holder that touched or replaced
 * its lock in that instant.
 *
 * Taking over a stale lock (takeOver) is done by one waiter at a time: the
 * waiter first takes `<token file>.lock.break`, by the same rules as the
 * lock itself, then checks again that the lock is the stale one it saw. A
 * break lock is held for a few file operations and never touched, so one
 * whose holder stalls keeps other waiters out until they have seen it
 * unchanged for STALE_MS; one that keeps changing (waiters taking it in
 * turn) ends their wait at WAIT_MS with an error naming it. A waiter that
 * lost its break lock while stalled still removes only the lock it judged
 * stale (removeIf). A stale lock that cannot be moved (a file system that refuses) is retried until
 * WAIT_MS and then named in the error, so the person can delete it.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { copyFile, link, open, rename, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { CliError, messageOf } from "./errors.ts";

/** A lock is stale once a waiter has seen it unchanged for this long, whoever took it and wherever. */
export const STALE_MS = 60_000;
/** How often a holder touches its lock while it holds it. */
export const HEARTBEAT_MS = 10_000;
/** How long a command waits for another to finish before giving up (see judging). */
export const WAIT_MS = 30_000;

type Holder = { pid: number; host: string | null; boot: string | null; created: number; tag: string };

export type LockOptions = {
  /** The wall clock: when a lock was taken, and the time a touch writes. */
  now?: () => number;
  /**
   * This waiter's own clock for how long it has waited and how long it has
   * seen a lock unchanged, in milliseconds: monotonic (`performance.now()`)
   * unless a test gives one, so setting the wall clock never moves it.
   */
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Whether a process on this computer is still running. */
  alive?: (pid: number) => boolean;
  waitMs?: number;
  /** How often the holder touches its lock (HEARTBEAT_MS). */
  heartbeatMs?: number;
  /** This computer's name, as locks record it (os.hostname()). */
  host?: string;
  /** This boot's id, as locks record it (thisBoot()); null when it cannot be read. */
  boot?: string | null;
};

let bootId: string | null | undefined;

/**
 * An id of this boot of this computer, which changes when it restarts and
 * not when its clock is set: Linux's `/proc/sys/kernel/random/boot_id`, or
 * macOS's `kern.bootsessionuuid`, read with `/usr/sbin/sysctl` (an argument
 * array and no shell). Null when it cannot be read; every lock is then
 * judged by whether it changes (see the top of this file). Read once per
 * process.
 */
export function thisBoot(): string | null {
  if (bootId !== undefined) return bootId;
  let id = "";
  try {
    if (process.platform === "linux") id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8");
    else if (process.platform === "darwin") {
      id = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
      });
    }
  } catch {
    id = "";
  }
  id = id.trim();
  bootId = /^[0-9A-Za-z-]{8,64}$/.test(id) ? id : null;
  return bootId;
}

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
    return {
      pid: holder.pid,
      host: typeof holder.host === "string" ? holder.host : null,
      boot: typeof holder.boot === "string" ? holder.boot : null,
      created: holder.created,
      tag: holder.tag,
    };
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

/** Whether `a` and `b` are the same lock, not touched in between. */
function unchanged(a: Seen, b: Seen): boolean {
  return a.ino === b.ino && (a.holder?.tag ?? null) === (b.holder?.tag ?? null) && a.mtimeMs === b.mtimeMs;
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
  } catch (error) {
    // No hard links here: a copy, made only if the place is still empty.
    const code = (error as NodeJS.ErrnoException).code ?? "";
    try {
      if (!NO_LINKS.has(code)) throw error;
      await copyFile(aside, path, constants.COPYFILE_EXCL);
    } catch {
      // The place was taken meanwhile: the moved file may be a running
      // command's lock, so it stays where it is.
      return false;
    }
  }
  await unlink(aside).catch(() => {});
  return false;
}

/**
 * A lock as this waiter has seen it, unchanged, since `since` by its own
 * clock. `firstLook` when it is the first lock the waiter saw at that path
 * (not one that replaced, or followed, another).
 */
type Watch = { seen: Seen; since: number; firstLook: boolean };

type Rules = {
  /** This waiter's monotonic clock (LockOptions.clock). */
  clock: () => number;
  alive: (pid: number) => boolean;
  here: string;
  boot: string | null;
  started: number;
  /** What this waiter has seen at each lock path (the lock and its break lock). */
  watched: Map<string, Watch>;
  /** Paths at which this waiter has seen a lock, to tell a first look from a later one. */
  looked: Set<string>;
};

/** Whether `holder` took its lock during this boot of this computer, so its process can be checked. */
function onThisBoot(holder: Holder | null, rules: Rules): holder is Holder {
  return holder !== null && rules.boot !== null && holder.host === rules.here && holder.boot === rules.boot;
}

/** Records that the lock at `path` is `seen` now (null: none), and returns how long it has been seen unchanged. */
function observe(path: string, seen: Seen | null, rules: Rules): number {
  const at = rules.clock();
  if (seen === null) {
    rules.watched.delete(path);
    return 0;
  }
  const watch = rules.watched.get(path);
  if (watch && unchanged(watch.seen, seen)) return at - watch.since;
  rules.watched.set(path, { seen, since: at, firstLook: !rules.looked.has(path) });
  rules.looked.add(path);
  return 0;
}

/** Whether the holder of `seen` took it during this boot of this computer and its process is gone. */
function holderGone(seen: Seen, rules: Rules): boolean {
  return onThisBoot(seen.holder, rules) && !rules.alive(seen.holder.pid);
}

/** Whether the lock `seen` at `path` is stale (see the top of this file). */
function isStale(path: string, seen: Seen, rules: Rules): boolean {
  const quiet = observe(path, seen, rules);
  return quiet >= STALE_MS || holderGone(seen, rules);
}

/**
 * Whether `moved`, the lock at `path` now moved aside, is stale: the lock
 * this waiter has watched there, untouched since, for STALE_MS, or one
 * whose holder is gone. Read from what the waiter has watched, without
 * recording anything, so a lock that replaced the watched one, or was
 * touched, as it was moved is not stale by the first rule.
 */
function stillStale(path: string, moved: Seen, rules: Rules): boolean {
  const watch = rules.watched.get(path);
  const quiet = watch && unchanged(watch.seen, moved) ? rules.clock() - watch.since : 0;
  return quiet >= STALE_MS || holderGone(moved, rules);
}

/** The longest a waiter waits for anything (see judging). */
const LONGEST_WAIT_MS = WAIT_MS + 2 * STALE_MS;

/**
 * Whether the waiter, past its WAIT_MS, is still judging a lock: one it
 * has seen unchanged since its first look, which it can find stale only
 * once STALE_MS has passed. It then waits on, so a command does not give up
 * on a lock left by a command that stopped just before it could take it
 * over (each waiter counts for itself, so a lock every waiter gave up on at
 * WAIT_MS would never be taken over), while one that changes (a holder
 * touching it, within HEARTBEAT_MS) still ends the wait at WAIT_MS, as
 * does one already found stale because its process is gone, which only a
 * file system that refuses the move keeps in place. Never past
 * LONGEST_WAIT_MS.
 */
function judging(rules: Rules): boolean {
  const at = rules.clock();
  if (at - rules.started > LONGEST_WAIT_MS) return false;
  for (const watch of rules.watched.values()) {
    if (watch.firstLook && !holderGone(watch.seen, rules) && at < watch.since + STALE_MS) return true;
  }
  return false;
}

/** Releases the lock at `path` if it is still the one tagged `tag`. */
async function release(path: string, tag: string): Promise<void> {
  const seen = await inspect(path);
  if (seen?.holder?.tag !== tag) return;
  await removeIf(path, (moved) => moved.ino === seen.ino && moved.holder?.tag === tag).catch(() => {});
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
    // Only that the time changes matters, since waiters compare it with what
    // they saw before and never with their own clock: so it moves forward
    // even when this computer's clock stands still or goes back, by more
    // than a coarse file system's two-second resolution.
    const at = new Date(Math.max(now(), st.mtimeMs + 2_000));
    await handle.utimes(at, at);
  } catch {
    // The next touch tries again.
  } finally {
    await handle.close();
  }
}

/** What a takeOver did: removed the stale lock, or not, naming the break lock that was in the way. */
type TakeOver = { removed: true } | { removed: false; breaker: Seen | null };

/**
 * Removes the stale lock at `lockPath`, one waiter at a time (see the top of
 * this file). Says whether it removed it; when it did not (another waiter
 * holds the break lock, named in the answer, or the lock is no longer
 * stale), the caller waits before it tries again. Throws when the stale lock
 * cannot be moved.
 */
async function takeOver(lockPath: string, rules: Rules, holder: () => Holder): Promise<TakeOver> {
  const breakPath = `${lockPath}.break`;
  const mine = holder();
  while (!(await create(breakPath, mine))) {
    const breaker = await inspect(breakPath);
    if (breaker === null) observe(breakPath, null, rules);
    else if (isStale(breakPath, breaker, rules) && (await removeIf(breakPath, (moved) => stillStale(breakPath, moved, rules)))) {
      // The stale break lock is gone, so this waiter takes it now: its wait
      // may have ended while it judged that lock, and it would otherwise
      // give up just as the way became free.
      continue;
    }
    return { removed: false, breaker };
  }
  observe(breakPath, null, rules);
  try {
    // Checked again before the move, not only after it: a lock that is no
    // longer stale is then never moved aside, which would leave its place
    // empty for a moment.
    const seen = await inspect(lockPath);
    if (!seen || !isStale(lockPath, seen, rules)) return { removed: false, breaker: null };
    return { removed: await removeIf(lockPath, (moved) => stillStale(lockPath, moved, rules)), breaker: null };
  } finally {
    await release(breakPath, mine.tag);
  }
}

function whoHolds(seen: Seen | null, rules: Rules): string {
  const holder = seen?.holder ?? null;
  return onThisBoot(holder, rules) ? `Another mgm command (process ${holder.pid})` : "Another mgm command";
}

function busy(lockPath: string, seen: Seen | null, breaker: Seen | null, rules: Rules, stuck: unknown): CliError {
  if (stuck !== null) {
    return new CliError(
      "stale_lock",
      `mgm could not remove ${lockPath}, left by an mgm command that has stopped (${messageOf(stuck)}). Delete it yourself, then try again.`,
    );
  }
  if (breaker !== null) {
    return new CliError(
      "busy",
      `${whoHolds(breaker, rules)} is taking over this sign-in's lock from a command that stopped, and has not finished. Wait for it, then try again. If no mgm command is running, delete ${lockPath}.break.`,
    );
  }
  return new CliError(
    "busy",
    `${whoHolds(seen, rules)} is using this sign-in. Wait for it to finish, then try again. If no mgm command is running, delete ${lockPath}.`,
  );
}

/** Runs `fn` while holding the lock of the token file at `path`, touching the lock every HEARTBEAT_MS. */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const now = options.now ?? Date.now;
  const clock = options.clock ?? (() => performance.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rules: Rules = {
    clock,
    alive: options.alive ?? processAlive,
    here: options.host ?? hostname(),
    boot: options.boot !== undefined ? options.boot : thisBoot(),
    started: clock(),
    watched: new Map(),
    looked: new Set(),
  };
  const lockPath = `${path}.lock`;
  const record = (): Holder => ({
    pid: process.pid,
    host: rules.here,
    boot: rules.boot,
    created: now(),
    tag: randomBytes(12).toString("hex"),
  });
  const mine = record();
  let pause = 25;
  let stuck: unknown = null;

  for (;;) {
    if (await create(lockPath, mine)) break;
    const seen = await inspect(lockPath);
    let breaker: Seen | null = null;
    if (seen === null) {
      observe(lockPath, null, rules);
      stuck = null;
    } else if (isStale(lockPath, seen, rules)) {
      try {
        const outcome = await takeOver(lockPath, rules, record);
        if (outcome.removed) continue;
        breaker = outcome.breaker;
        stuck = null;
      } catch (error) {
        stuck = error;
      }
    } else {
      // What could not be moved is gone or replaced by a lock that is not
      // stale, so the error says that a command is using the sign-in.
      stuck = null;
    }
    if (clock() - rules.started > (options.waitMs ?? WAIT_MS) && !judging(rules)) {
      throw busy(lockPath, seen, breaker, rules, stuck);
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
