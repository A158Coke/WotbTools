<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ summaryClass?: string }>()
const emit = defineEmits<{ open: [] }>()
const expanded = ref(false)

function syncOpen(event: Event) {
  const open = (event.currentTarget as HTMLDetailsElement).open
  if (expanded.value === open) return
  expanded.value = open
  if (open) emit('open')
}
</script>

<template>
  <details @toggle="syncOpen">
    <summary :class="summaryClass"><slot name="summary" /></summary>
    <slot v-if="expanded" />
  </details>
</template>
