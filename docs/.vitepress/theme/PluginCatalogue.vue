<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { withBase } from "vitepress";
import { data as plugins } from "./plugins.data";

type State = "all" | "on" | "off";

const category = ref<string>("all");
const state = ref<State>("all");
const query = ref("");
const search = ref<HTMLInputElement | null>(null);

const categories = computed(() => [...new Set(plugins.map((plugin) => plugin.category))]);

const shown = computed(() => {
  const words = query.value.trim().toLowerCase();
  return plugins.filter((plugin) => {
    if (category.value !== "all" && plugin.category !== category.value) return false;
    if (state.value === "on" && !plugin.enabledByDefault) return false;
    if (state.value === "off" && plugin.enabledByDefault) return false;
    if (!words) return true;
    return [plugin.displayName, plugin.summary, plugin.description, ...plugin.provides]
      .join(" ")
      .toLowerCase()
      .includes(words);
  });
});

function reset() {
  category.value = "all";
  state.value = "all";
  query.value = "";
  // The button that called this leaves the page with the empty state, so
  // focus goes to the first filter rather than being lost.
  void nextTick(() => search.value?.focus());
}
</script>

<template>
  <div class="plugin-catalogue">
    <form class="plugin-filters" role="search" aria-label="Filter the plugins" @submit.prevent>
      <label class="plugin-filter">
        <span>Find a plugin</span>
        <input ref="search" v-model="query" type="search" placeholder="Name or what it provides" />
      </label>
      <label class="plugin-filter">
        <span>Category</span>
        <select v-model="category">
          <option value="all">All categories</option>
          <option v-for="name in categories" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label class="plugin-filter">
        <span>For a new organization</span>
        <select v-model="state">
          <option value="all">On or off</option>
          <option value="on">On</option>
          <option value="off">Off until turned on</option>
        </select>
      </label>
    </form>

    <p class="plugin-count" aria-live="polite">
      Showing {{ shown.length }} of {{ plugins.length }} bundled plugins.
    </p>

    <ul v-if="shown.length" class="plugin-list">
      <li v-for="plugin in shown" :key="plugin.name">
        <a class="plugin-card" :href="withBase(plugin.url)">
          <span class="plugin-card-head">
            <span class="plugin-card-title">{{ plugin.displayName }}</span>
            <span class="plugin-card-version">{{ plugin.version }}</span>
          </span>
          <span class="plugin-card-summary">{{ plugin.summary }}</span>
          <span class="plugin-badges">
            <span class="plugin-badge" data-tone="category">{{ plugin.category }}</span>
            <span v-if="plugin.core" class="plugin-badge" data-tone="core">Always on</span>
            <span v-else-if="plugin.enabledByDefault" class="plugin-badge" data-tone="on">On by default</span>
            <span v-else class="plugin-badge" data-tone="off">Off until turned on</span>
            <span v-if="plugin.outbound" class="plugin-badge" data-tone="outbound">Sends data to a third party</span>
          </span>
          <span v-if="plugin.dependencies.length" class="plugin-card-needs">
            Needs {{ plugin.dependencies.map((d) => d.displayName).join(", ") }}
          </span>
        </a>
      </li>
    </ul>
    <p v-else class="plugin-empty">
      No bundled plugin matches. <button type="button" @click="reset">Clear the filters</button>
    </p>
  </div>
</template>
