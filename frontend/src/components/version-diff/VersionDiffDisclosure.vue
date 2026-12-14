<script setup lang="ts">
defineProps<{ summaryClass?: string }>()
const emit = defineEmits<{ open: [] }>()
const expanded = defineModel<boolean>('expanded', { default: false })

function syncOpen(event: Event) {
  const open = (event.currentTarget as HTMLDetailsElement).open
  if (expanded.value === open) return
  expanded.value = open
  if (open) emit('open')
}
</script>

<template>
  <details :open="expanded" @toggle="syncOpen">
    <summary :class="summaryClass"><slot name="summary" /></summary>
    <slot v-if="expanded" />
  </details>
</template>
