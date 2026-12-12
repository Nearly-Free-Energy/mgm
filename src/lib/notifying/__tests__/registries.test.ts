/**
 * Notifying's two root registries against their SQL mirrors (RFC #454 §
 * 4.6, § 4.7; migration 20261208150000 header items 2 and 6).
 *
 *   - The topics the runtime root registers in noticeTopics are exactly the
 *     topics the newest migration lists in the topic CHECKs of
 *     notifying_subscriptions and notifying_notices. A producer's migration
 *     adds its topic to both CHECKs in the same commit as its registration:
 *     MON 5 added monitoring.incident (20261209140000).
 *   - The channels it registers in noticeChannels are exactly the channels
 *     the newest migration lists in the channel CHECKs of
 *     notifying_subscriptions and notifying_deliveries: email today.
 *   - fn_notifying_enqueue compares a topic's namespace with its worker's
 *     plugin's name, so every registered topic's producer has an alias equal
 *     to its name; a producer whose alias differs fails here until that
 *     check maps it.
 *   - The registry refuses a topic it cannot carry, a tenant audience
 *     included, which stops the root build.
 *
 * The lists are read from the migration files, as default-off-plugins.test.ts
 * reads the plugin lists, so the test needs no database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Context } from "cordis";
import { z } from "zod";
import { getBundledPlugin } from "@/lib/plugins/bundled";
import { getMgmRuntime, loadPlatformPlugins, NoticeTopicsPlugin, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { NoticeTopicRegistry, type NoticeTopic } from "../topics";
import { NoticeChannelRegistry } from "../channels";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");
const migrations = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => ({ file, sql: readFileSync(join(MIGRATIONS_DIR, file), "utf8") }));

/** The quoted names of the newest migration's `CONSTRAINT <name> CHECK (<column> = ANY (ARRAY[...]::TEXT[]))`. */
function newestList(constraint: string, column: string): { file: string; names: string[] } {
  const pattern = new RegExp(
    `CONSTRAINT\\s+${constraint}\\s+CHECK\\s*\\(\\s*${column}\\s*=\\s*ANY\\s*\\(\\s*ARRAY\\[([^\\]]*)\\]\\s*::\\s*TEXT\\[\\]\\s*\\)\\s*\\)`,
    "i"
  );
  for (let i = migrations.length - 1; i >= 0; i--) {
    const match = pattern.exec(migrations[i].sql);
    if (match) {
      return { file: migrations[i].file, names: [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort() };
    }
  }
  throw new Error(`No migration defines ${constraint} in the shape this test reads`);
}

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("noticeTopics and the topic CHECKs", () => {
  it.each(["notifying_subscriptions_topic_known", "notifying_notices_topic_known"])(
    "%s lists exactly the topics the runtime root registers",
    async (constraint) => {
      const runtime = await getMgmRuntime();
      const { file, names } = newestList(constraint, "topic");
      expect(names, file).toEqual(runtime.noticeTopics.ids());
    }
  );

  it("registers Monitoring's monitoring.incident, the one producer's topic so far (MON 5)", async () => {
    expect((await getMgmRuntime()).noticeTopics.ids()).toEqual(["monitoring.incident"]);
  });

  it("every registered topic's producer has an alias equal to its name, which fn_notifying_enqueue's producer check compares", async () => {
    for (const topic of (await getMgmRuntime()).noticeTopics.list()) {
      const producer = getBundledPlugin(topic.plugin);
      expect(producer?.alias, topic.id).toBe(topic.plugin);
    }
  });
});

describe("noticeChannels and the channel CHECKs", () => {
  it.each(["notifying_subscriptions_channel_known", "notifying_deliveries_channel_known"])(
    "%s lists exactly the channels the runtime root registers",
    async (constraint) => {
      const runtime = await getMgmRuntime();
      const { file, names } = newestList(constraint, "channel");
      expect(names, file).toEqual(runtime.noticeChannels.ids());
    }
  );

  it("registers email, the built-in channel", async () => {
    expect((await getMgmRuntime()).noticeChannels.ids()).toEqual(["email"]);
  });
});

function topic(overrides: Partial<NoticeTopic<{ level: number }, { name: string }>> = {}) {
  return {
    // The operations plugin's alias is its name, so it stands in for a producer.
    id: "operations.test-topic",
    title: "Test notices",
    plugin: "operations",
    audience: "staff",
    events: ["opened", "resolved"],
    facts: z.object({ level: z.number() }),
    labels: z.object({ name: z.string() }),
    render: ({ event, facts, labels }) => ({
      subject: `${labels.name} ${event}`,
      body: `Level ${facts.level}.`,
      linkPath: "/",
    }),
    ...overrides,
  } satisfies NoticeTopic<{ level: number }, { name: string }>;
}

describe("NoticeTopicRegistry", () => {
  it("registers a staff topic namespaced by its producer's alias, and unregisters it", () => {
    const registry = new NoticeTopicRegistry();
    const undo = registry.register(topic());
    expect(registry.ids()).toEqual(["operations.test-topic"]);
    expect(registry.get("operations.test-topic")?.plugin).toBe("operations");
    undo();
    expect(registry.ids()).toEqual([]);
  });

  it("refuses a topic whose audience is not staff (RFC #454 § 4.5)", () => {
    expect(() => new NoticeTopicRegistry().register(topic({ audience: "tenant" }))).toThrow(/only "staff" is built/);
  });

  it("refuses a topic not namespaced by its producer's alias", () => {
    // The tenant app's alias is "tenant", not its name.
    expect(() =>
      new NoticeTopicRegistry().register(topic({ id: "tenant-app.notice", plugin: "tenant-app" }))
    ).toThrow(/not namespaced by its producer's alias "tenant"/);
    expect(() => new NoticeTopicRegistry().register(topic({ id: "metering.notice" }))).toThrow(/alias "operations"/);
  });

  it("refuses an id, an event, a title or a plugin of the wrong shape, no event, an event twice and a topic twice", () => {
    const registry = new NoticeTopicRegistry();
    expect(() => registry.register(topic({ id: "operations" }))).toThrow(/alias, a dot and a name/);
    expect(() => registry.register(topic({ id: "Operations.Topic" }))).toThrow(/alias, a dot and a name/);
    expect(() => registry.register(topic({ plugin: "nobody" as never }))).toThrow(/unknown plugin/);
    expect(() => registry.register(topic({ events: [] }))).toThrow(/declares no event/);
    expect(() => registry.register(topic({ events: ["Opened"] }))).toThrow(/wrong shape/);
    expect(() => registry.register(topic({ events: ["opened", "opened"] }))).toThrow(/event twice/);
    expect(() => registry.register(topic({ title: " " }))).toThrow(/title of 1 to 60/);
    expect(() => registry.register(topic({ title: "x".repeat(61) }))).toThrow(/title of 1 to 60/);
    registry.register(topic());
    expect(() => registry.register(topic())).toThrow(/already registered/);
  });

  it("stops the root build when a platform plugin registers a topic it refuses", async () => {
    const root = new Context();
    const Producer = {
      name: "test-producer",
      inject: ["noticeTopics"],
      apply(ctx: Context) {
        ctx.effect(() => ctx.noticeTopics.register(topic({ audience: "tenant" })));
      },
    };
    await expect(loadPlatformPlugins(root, [NoticeTopicsPlugin, Producer])).rejects.toThrow();
  });
});

describe("NoticeChannelRegistry", () => {
  it("registers a channel once, by a lowercase id", () => {
    const registry = new NoticeChannelRegistry();
    const channel = { id: "sms", send: async () => ({ ok: true as const }) };
    const undo = registry.register(channel);
    expect(registry.ids()).toEqual(["sms"]);
    expect(() => registry.register(channel)).toThrow(/already registered/);
    expect(() => registry.register({ ...channel, id: "SMS" })).toThrow(/lowercase/);
    undo();
    expect(registry.has("sms")).toBe(false);
  });
});
