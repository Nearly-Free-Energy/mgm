/**
 * The root registries' topics and channels, for Notifying's surface (NTF 3,
 * #470): the subscriptions page lists the registered topics on the
 * registered channels, and the notifying.delivery watcher names a topic by
 * its title. Read from the runtime root at call time, never at module load,
 * since the root loads the plugin that contributes the surface; the
 * operations plugin's assistant reads its model provider the same way
 * (../operations/assisted-model.ts). It hands out ids, titles and producers
 * only: no renderer and no channel to send through.
 */
import "server-only";

import type { MgmPluginName } from "@/lib/plugins/bundled";
import { getMgmRuntime } from "@/lib/runtime/root";

export type RegisteredTopic = { id: string; title: string; plugin: MgmPluginName };

export async function registeredTopics(): Promise<RegisteredTopic[]> {
  const runtime = await getMgmRuntime();
  return runtime.noticeTopics.list().map((t) => ({ id: t.id, title: t.title, plugin: t.plugin }));
}

export async function registeredChannels(): Promise<string[]> {
  return (await getMgmRuntime()).noticeChannels.ids();
}
