<script setup lang="ts">
defineProps<{ columns?: 2 | 3 | 4 }>();
</script>

<template>
  <div class="card-grid" :data-columns="columns ?? 3"><slot /></div>
</template>
