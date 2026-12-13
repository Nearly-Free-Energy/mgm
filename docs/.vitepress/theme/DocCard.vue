<script setup lang="ts">
import { withBase } from "vitepress";

const props = defineProps<{ title: string; href: string; icon?: string }>();
const external = /^[a-z][a-z0-9+.-]*:/i.test(props.href);
</script>

<template>
  <a class="doc-card" :href="external ? href : withBase(href)" :target="external ? '_blank' : undefined" :rel="external ? 'noreferrer' : undefined">
    <span v-if="icon" class="doc-card-icon" aria-hidden="true">{{ icon }}</span>
    <span class="doc-card-title">{{ title }}</span>
    <span class="doc-card-body"><slot /></span>
  </a>
</template>
