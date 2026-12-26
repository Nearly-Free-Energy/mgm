<script setup lang="ts">
import { computed } from "vue";
import { useData, withBase } from "vitepress";
import { data as plugins } from "./plugins.data";

const { frontmatter } = useData();
const plugin = computed(() => plugins.find((entry) => entry.name === frontmatter.value.plugin));
const urlOf = (name: string) => withBase(plugins.find((entry) => entry.name === name)?.url ?? "/plugins/");
</script>

<template>
  <div v-if="plugin" class="plugin-facts">
    <p class="plugin-facts-description">{{ plugin.description }}</p>
    <dl>
      <div>
        <dt>Category</dt>
        <dd>{{ plugin.category }}</dd>
      </div>
      <div>
        <dt>Version</dt>
        <dd>{{ plugin.version }}</dd>
      </div>
      <div>
        <dt>For a new organization</dt>
        <dd v-if="plugin.core">Always on. It cannot be turned off.</dd>
        <dd v-else-if="plugin.enabledByDefault">On, until someone turns it off.</dd>
        <dd v-else>Off, until someone turns it on for that organization.</dd>
      </div>
      <div>
        <dt>Needs</dt>
        <dd v-if="plugin.dependencies.length">
          <template v-for="(needed, index) in plugin.dependencies" :key="needed.name">
            <a :href="urlOf(needed.name)">{{ needed.displayName }}</a><span v-if="index < plugin.dependencies.length - 1">, </span>
          </template>
        </dd>
        <dd v-else>No other plugin.</dd>
      </div>
      <div>
        <dt>Needed by</dt>
        <dd v-if="plugin.dependents.length">
          <template v-for="(other, index) in plugin.dependents" :key="other.name">
            <a :href="urlOf(other.name)">{{ other.displayName }}</a><span v-if="index < plugin.dependents.length - 1">, </span>
          </template>
        </dd>
        <dd v-else>No other plugin.</dd>
      </div>
      <div>
        <dt>Capabilities it provides</dt>
        <dd v-if="plugin.provides.length">{{ plugin.provides.join(", ") }}</dd>
        <dd v-else>None of its own. It works through what other plugins provide.</dd>
      </div>
      <div>
        <dt>Data sent to a third party</dt>
        <dd>{{ plugin.outbound ?? "None. See the page below for the systems it reaches." }}</dd>
      </div>
      <div>
        <dt>Tables it owns</dt>
        <dd v-if="plugin.tables.length"><code v-for="table in plugin.tables" :key="table">{{ table }}</code></dd>
        <dd v-else>None of its own.</dd>
      </div>
      <div>
        <dt>Identifier</dt>
        <dd><code>{{ plugin.name }}</code></dd>
      </div>
    </dl>
    <p class="plugin-facts-source">
      These facts are read from MGM's plugin catalog
      (<a href="https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts" target="_blank" rel="noreferrer"><code>src/lib/plugins/bundled.ts</code></a>)
      when the site is built.
    </p>
  </div>
</template>
