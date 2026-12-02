<script setup lang="ts">
// 纯展示的加载外壳，无运行逻辑。
</script>

<template>
  <div class="replay3d-loading" role="status" aria-live="polite" aria-busy="true" data-pane-ready="true" data-pane-placeholder="true" data-testid="replay3d-loading">
    <span class="replay3d-loading-spinner" aria-hidden="true"></span>
    <span>{{ $t('agentReplay.initializing_scene') }}</span>
  </div>
</template>

<style scoped>
.replay3d-loading {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: var(--space-3);
  min-block-size: var(--pb-workspace-fallback-h);
  position: relative;
  overflow: hidden;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: linear-gradient(135deg, var(--color-surface-1), var(--color-surface-2));
  color: var(--color-text-secondary);
  font: var(--type-body);
}
.replay3d-loading-spinner {
  inline-size: 1.25rem;
  block-size: 1.25rem;
  border: 2px solid currentColor;
  border-inline-end-color: transparent;
  border-radius: var(--radius-full);
  corner-shape: round;
  animation: replay3d-loading-spin .8s linear infinite;
}
@keyframes replay3d-loading-spin { to { transform: rotate(1turn); } }
@media (width < 768px) and (orientation: portrait) {
  .replay3d-loading {
    inline-size: calc(100% - 2 * (var(--space-2) + 1px));
    block-size: auto;
    min-block-size: 0;
    aspect-ratio: 1;
    margin-inline: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .replay3d-loading-spinner { animation: none; }
}
</style>
