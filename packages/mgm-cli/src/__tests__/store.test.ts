/**
 * The token store's owner-only rules (RFC #259 decision 15): files 0600 and
 * directories 0700, a file others could read refused on write and on every
 * read, a symbolic link never followed, macOS access lists, and one file and
 * one lock per client kind, never taken from a holder that still runs and
 * touches it.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowEntries, type Runner } from "../access-list.ts";
import { HEARTBEAT_MS, STALE_MS, WAIT_MS, thisBoot, withFileLock } from "../lock.ts";
import { Store, type TokenFile, assertSupportedPlatform, configBase, installationKey, tokenFilePath } from "../store.ts";
import { temporaryStore } from "./fake-installation.ts";

/**
 * The file system as the store and the lock see it: `widen` reports group
 * and other bits on every file opened, as some file systems do; `handles`
 * counts handles open; `before` runs before a rename, unlink or link, to
 * change the files in between two of the lock's steps; `failRename` refuses
 * a rename; `failWrite` makes writing through a handle opened on a path fail,
 * as a command killed there would leave it; `failLink` refuses a hard link,
 * as a file system without them does.
 */
const fs = vi.hoisted(() => ({
  widen: false,
  handles: 0,
  before: null as null | ((op: "rename" | "unlink" | "link", from: string, to?: string) => Promise<void>),
  failRename: null as null | ((from: string) => boolean),
  failWrite: null as null | ((path: string) => boolean),
  failLink: null as null | ((to: string) => boolean),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      fs.handles += 1;
      const close = handle.close.bind(handle);
      let closed = false;
      Object.assign(handle, {
        close: async () => {
          if (!closed) fs.handles -= 1;
          closed = true;
          return close();
        },
      });
      if (fs.failWrite?.(String(args[0]))) {
        Object.assign(handle, {
          writeFile: async () => {
            throw Object.assign(new Error("killed while writing"), { code: "EINTR" });
          },
        });
      }
      if (!fs.widen) return handle;
      const stat = handle.stat.bind(handle);
      return Object.assign(handle, {
        stat: async () => Object.assign(await stat(), { mode: 0o100644 }),
      });
    },
    rename: async (from: string, to: string) => {
      await fs.before?.("rename", String(from), String(to));
      if (fs.failRename?.(String(from))) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), { code: "EPERM" });
      return actual.rename(from, to);
    },
    unlink: async (path: string) => {
      await fs.before?.("unlink", String(path));
      return actual.unlink(path);
    },
    link: async (from: string, to: string) => {
      await fs.before?.("link", String(from), String(to));
      if (fs.failLink?.(String(to))) throw Object.assign(new Error(`EPERM: operation not permitted, link '${from}' -> '${to}'`), { code: "EPERM" });
      return actual.link(from, to);
    },
  };
});

const ORIGIN = "https://mgm.example.org";
/** The boot id the tests give withFileLock, and write in the locks they make as this computer's. */
const BOOT = "test-boot-0000";

function tokenFile(kind: "operator" | "agent" = "operator"): TokenFile {
  return {
    v: 1,
    installation: ORIGIN,
    supabase_url: "https://abc.supabase.co",
    anon_key: "anon",
    token_url: "https://abc.supabase.co/auth/v1/oauth/token",
    client_id: "0b6c1c9e-5d0a-4c8e-9f63-3c1f0a7d2e41",
    kind,
    access_token: "a.b.c",
    refresh_token: "r",
    expires_at: Date.now() + 3_600_000,
    user: { id: "u", email: "person@example.org" },
    saved_at: new Date().toISOString(),
  };
}

let store: Store;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  Object.assign(fs, { widen: false, handles: 0, before: null, failRename: null, failWrite: null });
  ({ store, cleanup } = await temporaryStore());
});
afterEach(async () => {
  Object.assign(fs, { before: null, failRename: null, failWrite: null, failLink: null, widen: false });
  await cleanup();
});

describe("where the files are", () => {
  it("keeps each installation's files apart, one per client kind", () => {
    const base = "/home/p/.config/mgm";
    expect(tokenFilePath(base, ORIGIN, "operator")).toBe("/home/p/.config/mgm/installations/https+mgm.example.org/operator.json");
    expect(tokenFilePath(base, ORIGIN, "agent")).toBe("/home/p/.config/mgm/installations/https+mgm.example.org/agent.json");
    expect(installationKey("http://127.0.0.1:3000")).toBe("http+127.0.0.1+3000");
    expect(installationKey("http://[::1]:3000")).toBe("http+_3a_3a1+3000");
  });

  it("gives every origin its own folder", () => {
    const origins = [
      "https://mgm.example.org",
      "http://mgm.example.org",
      "https://mgm.example.org:8443",
      "https://mgm.example.org-8443",
      "http://localhost:3000",
      "http://localhost:3001",
      "http://[::1]:3000",
      "http://_3a_3a1:3000",
      "https://a_b.example.org",
      "https://a_5fb.example.org",
    ];
    expect(new Set(origins.map(installationKey)).size).toBe(origins.length);
    // The same origin, however it is written, is one folder.
    expect(installationKey("https://MGM.example.org:443")).toBe(installationKey("https://mgm.example.org"));
  });

  it("uses XDG_CONFIG_HOME, else the platform's place", () => {
    expect(configBase({ XDG_CONFIG_HOME: "/x/config" }, "linux", "/home/p")).toBe("/x/config/mgm");
    expect(configBase({}, "linux", "/home/p")).toBe("/home/p/.config/mgm");
    expect(configBase({}, "darwin", "/Users/p")).toBe("/Users/p/Library/Application Support/mgm");
  });

  it("refuses Windows, where the owner-only check cannot be made yet", () => {
    expect(() => assertSupportedPlatform("win32")).toThrow(/macOS and Linux/);
    expect(() => assertSupportedPlatform("linux")).not.toThrow();
  });
});

describe.skipIf(process.platform === "win32")("owner-only files", () => {
  it("writes the file 0600 in directories that are 0700", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    const written = tokenFile();
    await store.writeToken(path, written);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    for (const dir of [store.base, join(store.base, "installations"), join(store.base, "installations", installationKey(ORIGIN))]) {
      expect((await lstat(dir)).mode & 0o777).toBe(0o700);
    }
    expect(await store.readToken(path)).toEqual(written);
    // Only the file: the temporary one it was written to is gone.
    expect(await readdir(join(store.base, "installations", installationKey(ORIGIN)))).toEqual(["operator.json"]);
  });

  it("refuses to write a file the file system leaves readable by others, and leaves nothing behind", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    fs.widen = true;
    await expect(store.writeToken(path, tokenFile())).rejects.toThrow(/could not make .* readable only by you .*mode 644/);
    fs.widen = false;
    expect(await readdir(join(store.base, "installations", installationKey(ORIGIN)))).toEqual([]);
  });

  it.each([0o640, 0o604, 0o660, 0o666])("refuses to read a file with mode %o, and says how to fix it", async (mode) => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    await chmod(path, mode);
    await expect(store.readToken(path)).rejects.toThrow(new RegExp(`Others can read .*chmod 600`));
  });

  it("checks the file again on every read", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    await expect(store.readToken(path)).resolves.not.toBeNull();
    await chmod(path, 0o644);
    await expect(store.readToken(path)).rejects.toThrow(/Others can read/);
    await chmod(path, 0o600);
    await expect(store.readToken(path)).resolves.not.toBeNull();
  });

  it("refuses a symbolic link in the file's place", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    const elsewhere = join(store.base, "elsewhere.json");
    await store.writeToken(elsewhere, tokenFile());
    await mkdir(join(store.base, "installations", installationKey(ORIGIN)), { recursive: true, mode: 0o700 });
    await symlink(elsewhere, path);
    await expect(store.readToken(path)).rejects.toThrow(/symbolic link/);
  });

  it("refuses a directory others can write to", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    await chmod(join(store.base, "installations"), 0o777);
    await expect(store.writeToken(path, tokenFile())).rejects.toThrow(/Others can write to .*chmod 700/);
  });

  it("refuses to read a token file in a folder others can write to", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    await chmod(join(store.base, "installations"), 0o777);
    await expect(store.readToken(path)).rejects.toMatchObject({ code: "unsafe_directory", message: expect.stringMatching(/Others can write to .*chmod 700/) });
    await expect(store.currentInstallation()).resolves.toBeNull();
  });

  it("narrows a folder of its own that others can list to 0700 when it writes", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await mkdir(join(store.base, "installations"), { recursive: true, mode: 0o755 });
    await chmod(store.base, 0o755);
    await chmod(join(store.base, "installations"), 0o755);
    await store.writeToken(path, tokenFile());
    expect((await lstat(store.base)).mode & 0o777).toBe(0o700);
    expect((await lstat(join(store.base, "installations"))).mode & 0o777).toBe(0o700);
  });

  it("refuses a FIFO in the file's place without waiting on it", { timeout: 10_000 }, async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    execFileSync("mkfifo", ["-m", "600", path]);
    await expect(store.readToken(path)).rejects.toMatchObject({ code: "unsafe_file", message: expect.stringMatching(/not a plain file/) });
    expect(fs.handles).toBe(0);
  });

  it("reads no file as not signed in, and refuses one it cannot read", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    expect(await store.readToken(path)).toBeNull();
    await mkdir(join(store.base, "installations", installationKey(ORIGIN)), { recursive: true, mode: 0o700 });
    await writeFile(path, "{}", { mode: 0o600 });
    await expect(store.readToken(path)).rejects.toThrow(/not a token file/);
  });
});

describe.skipIf(process.platform === "win32")("one file and one lock per client", () => {
  it("keeps the operator and agent files apart", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    const agent = tokenFilePath(store.base, ORIGIN, "agent");
    await store.writeToken(operator, tokenFile("operator"));
    await store.writeToken(agent, tokenFile("agent"));
    expect((await store.readToken(operator))?.kind).toBe("operator");
    expect((await store.readToken(agent))?.kind).toBe("agent");
    await store.remove(operator);
    expect(await store.readToken(operator)).toBeNull();
    expect((await store.readToken(agent))?.kind).toBe("agent");
  });

  it("lets one client's lock be taken while the other's is held", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    const agent = tokenFilePath(store.base, ORIGIN, "agent");
    await store.writeToken(operator, tokenFile("operator"));
    await store.writeToken(agent, tokenFile("agent"));
    let release!: () => void;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { heartbeatMs: 5 });
    await vi.waitFor(() => lstat(`${operator}.lock`));
    const order: string[] = [];
    await withFileLock(agent, async () => order.push("agent"), { waitMs: 200 });
    await expect(withFileLock(operator, async () => order.push("operator"), { waitMs: 200 })).rejects.toThrow(/Another mgm command/);
    release();
    await held;
    await withFileLock(operator, async () => order.push("operator"));
    expect(order).toEqual(["agent", "operator"]);
  });

  it("takes over a lock whose command has stopped", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(`${operator}.lock`, JSON.stringify({ pid: 999_999, host: hostname(), boot: BOOT, created: Date.now(), tag: "gone" }));
    const ran = await withFileLock(operator, async () => "ran", { alive: () => false, waitMs: 200, boot: BOOT });
    expect(ran).toBe("ran");
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("counts a lock taken on another computer as held until it has been seen unchanged for STALE_MS, whatever its process id", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    // Old by any clock: only how long this waiter has seen it unchanged counts.
    await writeFile(`${operator}.lock`, JSON.stringify({ pid: 999_999, host: "another-computer", boot: "b", created: 0, tag: "there" }));
    const clock = { t: Date.now() };
    const started = clock.t;
    const sleep = async () => {
      clock.t += 5_000;
    };
    // It waits past waitMs for a lock it has not seen change, until it can judge it.
    const ranAt = await withFileLock(operator, async () => clock.t, { alive: () => false, clock: () => clock.t, sleep, waitMs: 200, boot: BOOT });
    expect(ranAt - started).toBeGreaterThanOrEqual(STALE_MS);
    expect(ranAt - started).toBeLessThan(STALE_MS + 10_000);
  });

  it("lets only one of several waiters take over one stale lock at a time", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    const STOPPED = 999_999;
    const alive = (pid: number) => pid !== STOPPED;
    for (let round = 0; round < 20; round += 1) {
      await writeFile(`${operator}.lock`, JSON.stringify({ pid: STOPPED, host: hostname(), boot: BOOT, created: Date.now(), tag: `gone-${round}` }));
      let inside = 0;
      let most = 0;
      const holder = async () => {
        inside += 1;
        most = Math.max(most, inside);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inside -= 1;
      };
      await Promise.all(Array.from({ length: 6 }, () => withFileLock(operator, holder, { alive, boot: BOOT, sleep: () => new Promise((r) => setImmediate(r)) })));
      expect(most).toBe(1);
    }
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });
});

/**
 * A stand-in for /bin/ls and /bin/chmod -N on macOS: `lists` holds the
 * access-list entries of each path, and `stuck` the paths chmod -N cannot
 * clear.
 */
function accessLists(lists: Map<string, string[]>, stuck = new Set<string>()) {
  const calls: string[][] = [];
  const run: Runner = (program, args) => {
    calls.push([program, ...args]);
    if (program === "/bin/ls") {
      expect(args.slice(0, 2)).toEqual(["-led", "--"]);
      return args
        .slice(2)
        .map((path) => [`-rw-------  1 person  staff  10 Dec  1 10:00 ${path}`, ...(lists.get(path) ?? []).map((entry, i) => ` ${i}: ${entry}`)].join("\n"))
        .join("\n")
        .concat("\n");
    }
    if (program === "/bin/chmod") {
      expect(args[0]).toBe("-N");
      if (!stuck.has(args[1])) lists.delete(args[1]);
      return "";
    }
    throw new Error(`unexpected ${program}`);
  };
  return { run, calls };
}

describe.skipIf(process.platform === "win32")("macOS access lists", () => {
  const darwinStore = (run: Runner) => new Store(store.base, process.getuid?.(), { platform: "darwin", run });

  it("refuses to read a 0600 file whose access list lets others read it, and says how to fix it", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    const lists = new Map([[path, ["group:everyone inherited allow read,execute"]]]);
    await expect(darwinStore(accessLists(lists).run).readToken(path)).rejects.toMatchObject({
      code: "unsafe_file",
      message: expect.stringMatching(/Others may read .*group:everyone inherited allow read.*chmod -N[\s\S]*Connected apps/),
    });
  });

  it("refuses to read a file in a folder whose access list lets others in", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    const lists = new Map([[join(store.base, "installations"), ["group:everyone allow list,search,file_inherit,directory_inherit"]]]);
    await expect(darwinStore(accessLists(lists).run).readToken(path)).rejects.toMatchObject({
      code: "unsafe_directory",
      message: expect.stringMatching(/access list of .*installations lets others in .*chmod -N/),
    });
  });

  it("leaves deny entries, which give no one access, alone", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    const lists = new Map([[store.base, ["group:everyone deny delete"]]]);
    const fake = accessLists(lists);
    await expect(darwinStore(fake.run).readToken(path)).resolves.not.toBeNull();
    await darwinStore(fake.run).writeToken(path, tokenFile());
    expect(fake.calls.filter(([program]) => program === "/bin/chmod")).toEqual([]);
  });

  it("removes the access lists that let others in from its own folders and new file when it writes", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const inherited = "group:everyone inherited allow list,search,file_inherit,directory_inherit";
    const lists = new Map([
      [store.base, [inherited]],
      [dirname(path), [inherited]],
    ]);
    const fake = accessLists(lists);
    const mac = darwinStore(fake.run);
    await mac.writeToken(path, tokenFile());
    expect(fake.calls.filter(([program]) => program === "/bin/chmod").map(([, , target]) => target)).toEqual([store.base, dirname(path)]);
    await expect(mac.readToken(path)).resolves.not.toBeNull();
  });

  it("saves nothing when an access list cannot be removed", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const lists = new Map([[dirname(path), ["group:staff allow read"]]]);
    const mac = darwinStore(accessLists(lists, new Set([dirname(path)])).run);
    await expect(mac.writeToken(path, tokenFile())).rejects.toMatchObject({ code: "unsafe_directory", message: expect.stringMatching(/could not remove the access list/) });
    expect(await readdir(dirname(path))).toEqual([]);
  });

  it("refuses an access-list entry it cannot place under a path, rather than passing it over", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    // ls names the file differently from how it was given, as a newline in it would.
    const run: Runner = (program, args) =>
      args
        .slice(2)
        .map((target) =>
          target === path
            ? `-rw-------  1 person  staff  10 Dec  1 10:00 ${target.slice(0, -2)}\n${target.slice(-2)}\n 0: group:everyone allow read`
            : `drwx------  3 person  staff  96 Dec  1 10:00 ${target}`,
        )
        .join("\n")
        .concat("\n");
    await expect(darwinStore(run).readToken(path)).rejects.toMatchObject({ code: "unsafe_file", message: expect.stringMatching(/could not read the access list/) });
    // Nor an entry before any file is named, nor a file ls does not list at all.
    const entryFirst: Runner = () => " 0: group:everyone allow read\n";
    await expect(darwinStore(entryFirst).readToken(path)).rejects.toMatchObject({ code: "unsafe_file" });
    const missing: Runner = (program, args) => `-rw-------  1 person  staff  10 Dec  1 10:00 ${args[2]}\n`;
    await expect(darwinStore(missing).readToken(path)).rejects.toMatchObject({ code: "unsafe_file", message: expect.stringMatching(/did not list/) });
  });

  it.skipIf(process.getuid?.() === 0)("says whose a folder it cannot read is, not the raw error", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    // As a folder left another user's by a past `sudo mgm login`: this user cannot read it.
    await chmod(dirname(path), 0o000);
    try {
      const other = new Store(store.base, (process.getuid?.() ?? 0) + 1);
      await expect(other.readToken(path)).rejects.toMatchObject({ code: "unsafe_directory", message: expect.stringMatching(/belongs to another user/) });
    } finally {
      await chmod(dirname(path), 0o700);
    }
  });

  it("refuses an access-list entry line in a shape it does not know, rather than skipping it", () => {
    for (const entry of [" 0: group:everyone allow", " 0: group:everyone permit read", " 0: allow read", " 0: user:someone allow read write"]) {
      const run: Runner = () => `-rw-------+ 1 person  staff  10 Dec  1 10:00 /t/file\n${entry}\n`;
      expect(() => allowEntries(run, ["/t/file"], "person"), entry).toThrow(/cannot read/);
    }
    // The same line in the shape ls prints is read.
    const known: Runner = () => "-rw-------+ 1 person  staff  10 Dec  1 10:00 /t/file\n 0: group:everyone allow read\n";
    expect(allowEntries(known, ["/t/file"], "person")).toEqual(new Map([["/t/file", ["group:everyone allow read"]]]));
  });

  it("passes the owner's own entries, and reads allow or deny by where it stands in the entry", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(path, tokenFile());
    const lists = new Map([
      [path, ["user:person allow read,write"]],
      [dirname(path), ["user:person inherited allow list,search,file_inherit", "group:allow deny delete"]],
    ]);
    const mac = new Store(store.base, process.getuid?.(), { platform: "darwin", run: accessLists(lists).run, user: "person" });
    await expect(mac.readToken(path)).resolves.not.toBeNull();
    // Another user's entry is still refused, and so is a user named like an allow.
    lists.set(path, ["user:someone allow read"]);
    await expect(mac.readToken(path)).rejects.toMatchObject({ code: "unsafe_file", message: expect.stringMatching(/user:someone allow read/) });
    lists.set(path, ["user:person deny x allow read"]);
    await expect(mac.readToken(path)).rejects.toMatchObject({ code: "unsafe_file" });
  });

  it("runs nothing on Linux, where the mode bits show an access list", async () => {
    const fake = accessLists(new Map());
    const linux = new Store(store.base, process.getuid?.(), { platform: "linux", run: fake.run });
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    await linux.writeToken(path, tokenFile());
    await linux.readToken(path);
    expect(fake.calls).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin")("reads a real access list with /bin/ls", async () => {
    const path = tokenFilePath(store.base, ORIGIN, "operator");
    const mac = new Store(store.base, process.getuid?.());
    await mac.writeToken(path, tokenFile());
    await expect(mac.readToken(path)).resolves.not.toBeNull();
    execFileSync("/bin/chmod", ["+a", "group:everyone allow read", path]);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    await expect(mac.readToken(path)).rejects.toMatchObject({ code: "unsafe_file", message: expect.stringMatching(/group:everyone allow read/) });
    // A write replaces it with a file that has no access list.
    await mac.writeToken(path, tokenFile());
    await expect(mac.readToken(path)).resolves.not.toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("a lock whose holder still runs", () => {
  const STOPPED = 999_999;
  const alive = (pid: number) => pid !== STOPPED;
  const lockOf = (path: string) => `${path}.lock`;
  const holder = (tag: string, o: { pid?: number; host?: string; boot?: string; created?: number } = {}) =>
    JSON.stringify({ pid: o.pid ?? process.pid, host: o.host ?? hostname(), boot: o.boot ?? BOOT, created: o.created ?? Date.now(), tag });
  /** A clock that each sleep moves on by five seconds, letting the event loop run. */
  const steppingClock = () => {
    const clock = { t: Date.now() };
    return {
      clock,
      now: () => clock.t,
      sleep: async () => {
        clock.t += 5_000;
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    };
  };
  const tagAt = async (path: string) => (JSON.parse(await readFile(path, "utf8")) as { tag: string }).tag;

  it("never takes a lock on this computer from a running holder that touches it, however old the lock is and however long it is held", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    // Taken, by the holder's clock, long before the waiter looks, and held past STALE_MS by the waiter's.
    let release!: () => void;
    const old = () => Date.now() - 10 * STALE_MS;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { now: old, heartbeatMs: 5, boot: BOOT });
    await vi.waitFor(() => lstat(lockOf(operator)));
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    const waiter = withFileLock(operator, async () => "ran", { alive, clock: now, sleep, waitMs: 3 * STALE_MS, boot: BOOT });
    await expect(waiter).rejects.toMatchObject({ code: "busy", message: expect.stringMatching(new RegExp(`process ${process.pid}.*delete .*\\.lock\\.$`)) });
    expect(clock.t - started).toBeGreaterThan(3 * STALE_MS);
    expect(JSON.parse(await readFile(lockOf(operator), "utf8"))).toMatchObject({ pid: process.pid, boot: BOOT });
    release();
    await held;
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("keeps a running holder's lock whatever the clock said when it was taken, as after the clock is set forward", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    // Taken, by this boot's clock, long before this computer started.
    let release!: () => void;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { now: () => 0, heartbeatMs: 5, boot: BOOT });
    await vi.waitFor(() => lstat(lockOf(operator)));
    const { now, sleep } = steppingClock();
    await expect(withFileLock(operator, async () => "ran", { alive, clock: now, sleep, waitMs: 3 * STALE_MS, boot: BOOT })).rejects.toMatchObject({ code: "busy" });
    expect(JSON.parse(await readFile(lockOf(operator), "utf8"))).toMatchObject({ created: 0, boot: BOOT });
    release();
    await held;
  });

  it("takes over a lock from this boot of this computer whose process id is running, once it has seen it unchanged for STALE_MS", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    // As after a container restarts: the same host name and boot id, its
    // process ids counted from 1 again, and the command that left the lock
    // gone, so the id it recorded is a running process's (here, this one's).
    await writeFile(lockOf(operator), holder("left-before-restart"));
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    // It waits past waitMs for a lock it has not seen change, until it can judge it.
    const ranAt = await withFileLock(operator, async () => clock.t, { alive, clock: now, sleep, waitMs: 300, boot: BOOT });
    expect(ranAt - started).toBeGreaterThanOrEqual(STALE_MS);
    expect(ranAt - started).toBeLessThan(STALE_MS + 10_000);
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("does not take over a lock from this boot whose process id is running before it has seen it unchanged for STALE_MS", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("quiet"));
    // The waiter's clock moves five seconds a poll, and the lock is touched once, 40 seconds in.
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    let touched = false;
    const touching = async () => {
      await sleep();
      if (touched || clock.t - started < 40_000) return;
      touched = true;
      const later = new Date(Date.now() + 5_000);
      await utimes(lockOf(operator), later, later);
    };
    const ranAt = await withFileLock(operator, async () => clock.t, { alive, clock: now, sleep: touching, waitMs: 3 * STALE_MS, boot: BOOT });
    expect(touched).toBe(true);
    // Counted from the touch, not from the first look.
    expect(ranAt - started).toBeGreaterThanOrEqual(40_000 + STALE_MS);
  });

  it("takes over a lock this computer's name took during another boot only once it has seen it unchanged for STALE_MS, whatever process has its id now", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("before-restart", { boot: "an-earlier-boot" }));
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    const ranAt = await withFileLock(operator, async () => clock.t, { alive, clock: now, sleep, waitMs: 300, boot: BOOT });
    expect(ranAt - started).toBeGreaterThanOrEqual(STALE_MS);
  });

  it("never takes a lock from a running holder on another computer with the same name", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    const { now, sleep } = steppingClock();
    let release!: () => void;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { now, heartbeatMs: 5, boot: "computer-a-boot" });
    await vi.waitFor(() => lstat(lockOf(operator)));
    // Its process id is no process here.
    const waiter = withFileLock(operator, async () => "ran", { alive: () => false, clock: now, sleep, waitMs: 3 * STALE_MS, boot: "computer-b-boot" });
    await expect(waiter).rejects.toMatchObject({ code: "busy", message: expect.not.stringMatching(/process \d/) });
    expect(await readFile(lockOf(operator), "utf8")).toContain("computer-a-boot");
    release();
    await held;
  });

  it("keeps a lock taken on another computer whose clock is behind, while its holder touches it", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    let release!: () => void;
    const behind = () => Date.now() - 2 * STALE_MS;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { now: behind, host: "computer-a", heartbeatMs: 5 });
    await vi.waitFor(() => lstat(lockOf(operator)));
    const { clock, now, sleep } = steppingClock();
    const waiter = withFileLock(operator, async () => "ran", { clock: now, sleep, host: "computer-b", waitMs: 3 * STALE_MS });
    await expect(waiter).rejects.toMatchObject({ code: "busy" });
    expect(clock.t - Date.now()).toBeGreaterThan(2 * STALE_MS);
    expect(await readFile(lockOf(operator), "utf8")).toContain("computer-a");
    release();
    await held;
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("keeps a lock taken on another computer while its holder touches it, past STALE_MS", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    const clock = { t: Date.now() };
    const now = () => clock.t;
    let release!: () => void;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { now, host: "computer-a", heartbeatMs: 2 });
    await vi.waitFor(() => lstat(lockOf(operator)));
    const sleep = async () => {
      clock.t += 5_000;
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const waiter = withFileLock(operator, async () => "ran", { clock: now, host: "computer-b", sleep, waitMs: 3 * STALE_MS });
    await expect(waiter).rejects.toMatchObject({ code: "busy" });
    expect(clock.t - Date.now()).toBeGreaterThan(2 * STALE_MS);
    expect(await readFile(lockOf(operator), "utf8")).toContain("computer-a");
    release();
    await held;
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("keeps others out while a waiter that is taking over a stale lock is stalled, until its break lock has been seen unchanged for STALE_MS", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("gone", { pid: STOPPED }));
    // A break lock is never touched, so a stalled breaker's looks the same as one left by a breaker that stopped.
    await writeFile(`${lockOf(operator)}.break`, holder("stalled-breaker", { created: Date.now() - 10 * STALE_MS }));
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    const ranAt = await withFileLock(operator, async () => clock.t, { alive, clock: now, sleep, waitMs: 300, boot: BOOT });
    expect(ranAt - started).toBeGreaterThanOrEqual(STALE_MS);
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("names the break lock and its holder when waiters taking over a stale lock keep it in turn", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("gone", { pid: STOPPED }));
    const breakLock = `${lockOf(operator)}.break`;
    await writeFile(breakLock, holder("breaker-0"));
    // Another breaker's lock is there at every look.
    let turn = 0;
    const sleep = async (ms: number) => {
      turn += 1;
      await writeFile(breakLock, holder(`breaker-${turn}`));
      await new Promise((resolve) => setTimeout(resolve, ms));
    };
    await expect(withFileLock(operator, async () => "ran", { alive, sleep, waitMs: 300, boot: BOOT })).rejects.toMatchObject({
      code: "busy",
      message: expect.stringMatching(new RegExp(`process ${process.pid}\\) is taking over .*delete .*\\.lock\\.break\\.$`)),
    });
    expect(await tagAt(lockOf(operator))).toBe("gone");
    expect(await tagAt(breakLock)).toBe(`breaker-${turn}`);
    // The breakers stop.
    await writeFile(breakLock, holder("last-breaker", { pid: STOPPED }));
    expect(await withFileLock(operator, async () => "ran", { alive, waitMs: 1_000, boot: BOOT })).toBe("ran");
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
  });

  it("gives up on a stale lock it cannot move, after a bounded wait, naming it", { timeout: 10_000 }, async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("gone", { pid: STOPPED }));
    fs.failRename = (from) => from === lockOf(operator);
    let sleeps = 0;
    const sleep = (ms: number) => {
      sleeps += 1;
      return new Promise<void>((resolve) => setTimeout(resolve, ms));
    };
    await expect(withFileLock(operator, async () => "ran", { alive, waitMs: 300, sleep, boot: BOOT })).rejects.toMatchObject({
      code: "stale_lock",
      message: expect.stringMatching(/could not remove .*\.lock, left by an mgm command that has stopped \(EPERM.*Delete it yourself/),
    });
    expect(sleeps).toBeGreaterThan(0);
    expect(sleeps).toBeLessThan(20);
  });

  it("never leaves a lock without its record when a command is killed while taking it", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    fs.failWrite = (path) => path.startsWith(lockOf(operator));
    await expect(withFileLock(operator, async () => "ran")).rejects.toThrow(/killed while writing/);
    fs.failWrite = null;
    await expect(lstat(lockOf(operator))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await withFileLock(operator, async () => "ran", { waitMs: 200 })).toBe("ran");
  });

  it("does not delete, at release, a lock that replaced its own", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    let replaced = false;
    fs.before = async (op, from) => {
      if (replaced || (op !== "rename" && op !== "unlink") || from !== lockOf(operator)) return;
      replaced = true;
      await writeFile(lockOf(operator), holder("newer"));
    };
    await withFileLock(operator, async () => "ran");
    expect(replaced).toBe(true);
    expect(await tagAt(lockOf(operator))).toBe("newer");
  });

  it("does not delete a lock that replaced the stale one while it was taken over, even when it cannot put it back", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("gone", { pid: STOPPED }));
    const did = { rename: false, link: false };
    fs.before = async (op, from, to) => {
      if (op === "rename" && from === lockOf(operator) && !did.rename) {
        did.rename = true;
        await writeFile(lockOf(operator), holder("second"));
      } else if (op === "link" && to === lockOf(operator) && from.includes(".stale.") && !did.link) {
        did.link = true;
        await writeFile(lockOf(operator), holder("third"), { flag: "wx" });
      }
    };
    await expect(withFileLock(operator, async () => "ran", { alive, waitMs: 300, boot: BOOT })).rejects.toMatchObject({ code: "busy" });
    expect(did).toEqual({ rename: true, link: true });
    expect(await tagAt(lockOf(operator))).toBe("third");
    const aside = (await readdir(dirname(operator))).filter((name) => name.includes(".lock.stale."));
    expect(aside).toHaveLength(1);
    expect(await tagAt(join(dirname(operator), aside[0]))).toBe("second");
  });

  it("waits on a symbolic link in the lock's place, and leaves what it points to alone", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    const target = join(store.base, "target");
    await writeFile(target, "keep");
    await symlink(target, lockOf(operator));
    await expect(withFileLock(operator, async () => "ran", { waitMs: 200 })).rejects.toMatchObject({ code: "busy" });
    expect(await readFile(target, "utf8")).toBe("keep");
    expect((await lstat(lockOf(operator))).isSymbolicLink()).toBe(true);
  });

  it("leaves no handle open when the lock cannot be read, as a folder or a FIFO in its place", { timeout: 10_000 }, async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await mkdir(lockOf(operator));
    await expect(withFileLock(operator, async () => "ran", { waitMs: 200 })).rejects.toMatchObject({ code: "busy" });
    const agent = tokenFilePath(store.base, ORIGIN, "agent");
    execFileSync("mkfifo", ["-m", "600", lockOf(agent)]);
    await expect(withFileLock(agent, async () => "ran", { waitMs: 200 })).rejects.toMatchObject({ code: "busy" });
    expect(fs.handles).toBe(0);
  });

  it("does not take a running holder's lock on another computer when the waiter's wall clock steps forward", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    let release!: () => void;
    // It touches its lock every 200 ms, so the waiter polls several times between two touches.
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { host: "computer-a", heartbeatMs: 200 });
    await vi.waitFor(() => lstat(lockOf(operator)));
    // The waiter's wall clock jumps two minutes at every poll; its own monotonic clock moves a second.
    let jumped = 0;
    let elapsed = 0;
    const sleep = async () => {
      jumped += 2 * 60_000;
      elapsed += 1_000;
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const waiter = withFileLock(operator, async () => "ran", { now: () => Date.now() + jumped, clock: () => elapsed, sleep, host: "computer-b", waitMs: 30_000 });
    await expect(waiter).rejects.toMatchObject({ code: "busy" });
    expect(jumped).toBeGreaterThan(STALE_MS);
    expect(await readFile(lockOf(operator), "utf8")).toContain("computer-a");
    release();
    await held;
  });

  it("names the lock in use, not a stale one it could not remove, once a running command has taken its place", { timeout: 10_000 }, async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("gone", { pid: STOPPED }));
    // The move fails once, and a running command's lock is there by the next look.
    fs.failRename = (from) => {
      if (from !== lockOf(operator)) return false;
      fs.failRename = null;
      writeFileSync(lockOf(operator), holder("running"));
      return true;
    };
    await expect(withFileLock(operator, async () => "ran", { alive, waitMs: 300, boot: BOOT })).rejects.toMatchObject({
      code: "busy",
      message: expect.stringMatching(new RegExp(`process ${process.pid}\\) is using this sign-in`)),
    });
    expect(await tagAt(lockOf(operator))).toBe("running");
  });

  it("judges a lock with this boot's id but another host name by age, not by its process id", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    // Two containers can share a boot id with separate process ids.
    await writeFile(lockOf(operator), holder("other-container", { pid: STOPPED, host: "another-container" }));
    const { clock, now, sleep } = steppingClock();
    const started = clock.t;
    const ranAt = await withFileLock(operator, async () => clock.t, { alive, clock: now, sleep, waitMs: 300, boot: BOOT });
    expect(ranAt - started).toBeGreaterThanOrEqual(STALE_MS);
  });

  it.each([
    ["with hard links", false],
    ["by a copy, on a file system without hard links", true],
  ])("puts back, %s, a lock from another computer that changed just as it was being taken over", async (_, noLinks) => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("old", { host: "another-computer", boot: "elsewhere" }));
    if (noLinks) fs.failLink = (to) => to === lockOf(operator);
    let replaced = false;
    fs.before = async (op, from) => {
      if (replaced || op !== "rename" || from !== lockOf(operator)) return;
      replaced = true;
      await writeFile(lockOf(operator), holder("newer", { host: "another-computer", boot: "elsewhere" }));
    };
    const { now, sleep } = steppingClock();
    await expect(withFileLock(operator, async () => "ran", { alive, clock: now, sleep, waitMs: 300, boot: BOOT })).rejects.toMatchObject({ code: "busy" });
    expect(replaced).toBe(true);
    expect(await tagAt(lockOf(operator))).toBe("newer");
    expect((await readdir(dirname(operator))).filter((name) => name.includes(".stale."))).toEqual([]);
  });

  it("checks again, once it holds the break lock, that the lock is still the stale one", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    await writeFile(lockOf(operator), holder("old", { host: "another-computer", boot: "elsewhere" }));
    // Its holder touches it just as the waiter takes the break lock.
    let touched = false;
    let moved = false;
    fs.before = async (op, from, to) => {
      if (op === "rename" && from === lockOf(operator)) moved = true;
      if (touched || op !== "link" || to !== `${lockOf(operator)}.break`) return;
      touched = true;
      const later = new Date(Date.now() + 5_000);
      await utimes(lockOf(operator), later, later);
    };
    const { now, sleep } = steppingClock();
    await expect(withFileLock(operator, async () => "ran", { alive, clock: now, sleep, waitMs: 300, boot: BOOT })).rejects.toMatchObject({ code: "busy" });
    expect(touched).toBe(true);
    // It is never moved aside, which would leave its place empty for a moment.
    expect(moved).toBe(false);
    expect(await tagAt(lockOf(operator))).toBe("old");
  });

  it("takes and releases its lock on a file system without hard links, by an exclusive create", async () => {
    const operator = tokenFilePath(store.base, ORIGIN, "operator");
    await store.writeToken(operator, tokenFile());
    fs.failLink = () => true;
    expect(await withFileLock(operator, async () => (await tagAt(lockOf(operator))).length > 0)).toBe(true);
    expect((await readdir(dirname(operator))).sort()).toEqual(["operator.json"]);
    // And a second command still waits on the first.
    let release!: () => void;
    const held = withFileLock(operator, () => new Promise<void>((resolve) => (release = resolve)), { heartbeatMs: 5 });
    await vi.waitFor(() => lstat(lockOf(operator)));
    await expect(withFileLock(operator, async () => "ran", { waitMs: 200 })).rejects.toMatchObject({ code: "busy" });
    release();
    await held;
  });
});

describe("the lock's constants and this boot's id", () => {
  it("touches a held lock several times within the time a waiter takes to find it stale, and waits less than that", () => {
    expect(STALE_MS).toBe(60_000);
    expect(HEARTBEAT_MS).toBe(10_000);
    expect(HEARTBEAT_MS * 3).toBeLessThan(STALE_MS);
    expect(WAIT_MS).toBeLessThan(STALE_MS);
  });

  it("reads this boot's id as a short token, the same every time, or null where it cannot", () => {
    const boot = thisBoot();
    if (boot !== null) expect(boot).toMatch(/^[0-9A-Za-z-]{8,64}$/);
    if (process.platform === "linux" || process.platform === "darwin") expect(boot).not.toBeNull();
    expect(thisBoot()).toBe(boot);
  });
});

describe.skipIf(process.platform === "win32")("config.json", () => {
  // Twelve writers wait on one lock in turn, with backoff: about 4 seconds, more on a loaded machine or a
  // slow CI runner, so the default limit of 5 seconds is too short.
  it("keeps every change when logins write it at once, and leaves no lock behind", { timeout: 30_000 }, async () => {
    const typed = Array.from({ length: 12 }, (_, i) => `https://alias-${i}.example.org`);
    await Promise.all([
      ...typed.map((address, i) => (i % 2 === 0 ? store.rememberAlias(ORIGIN, address) : store.setCurrentInstallation(ORIGIN, address))),
    ]);
    for (const address of typed) expect(await store.aliasOf(address)).toBe(ORIGIN);
    expect(await store.currentInstallation()).toBe(ORIGIN);
    expect((await readdir(store.base)).sort()).toEqual(["config.json"]);
  });
});
