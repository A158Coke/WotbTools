<script setup>
import { ref, watch } from 'vue'

defineOptions({ name: 'RecorderReticle' })

const props = defineProps({
  suppressed: Boolean,
})

const root = ref(null)
const center = ref(null)
const circle = ref(null)
const halo = ref(null)
let active = false

function syncDisplay() {
  if (root.value) root.value.style.display = active && !props.suppressed ? 'block' : 'none'
}
function place(node, point) {
  if (!node) return
  node.style.display = point ? '' : 'none'
  if (!point) return
  node.setAttribute('cx', String(point.x))
  node.setAttribute('cy', String(point.y))
}
// 装填进度：只取「仍在装填」的弹；多弹夹取最接近完成的一发（下一发可用进度）。
function reloadProgress(states) {
  if (!Array.isArray(states) || states.length === 0) return null
  let best = null
  for (const shell of states) {
    if (!shell || shell.state !== 'loading') continue
    const progress = Math.max(0, Math.min(1, Number(shell.progress) || 0))
    best = best === null ? progress : Math.max(best, progress)
  }
  return best
}
// 绿色瞄准环本身就是装填指示：装填中按进度画成从 12 点顺时针的弧，
// 无装填中弹种（满弹 / 空弹 / 无装填数据）时恢复完整圆环。
function placeRing(gun, radius, progress) {
  place(circle.value, gun)
  if (!circle.value || !gun) return
  circle.value.setAttribute('r', String(radius))
  const circumference = 2 * Math.PI * radius
  if (progress === null) {
    circle.value.removeAttribute('stroke-dasharray')
    circle.value.removeAttribute('stroke-dashoffset')
    circle.value.removeAttribute('transform')
    return
  }
  circle.value.setAttribute('stroke-dasharray', String(circumference))
  circle.value.setAttribute('stroke-dashoffset', String(circumference * (1 - progress)))
  circle.value.setAttribute('transform', `rotate(-90 ${gun.x} ${gun.y})`)
}
function update(aim, gun, radius, reload = null) {
  if (!root.value) return
  active = true
  place(center.value, aim)
  place(halo.value, gun)
  halo.value?.setAttribute('r', String(radius))
  placeRing(gun, radius, reloadProgress(reload))
  syncDisplay()
}
function hide() {
  active = false
  syncDisplay()
}
watch(() => props.suppressed, syncDisplay)

defineExpose({ update, hide })
</script>

<template>
  <div ref="root" class="recorder-reticle" data-testid="recorder-reticle" aria-hidden="true">
    <svg class="reticle-svg" width="1" height="1">
      <circle ref="halo" class="reticle-halo" r="24" />
      <circle ref="circle" class="reticle-circle" r="24" />
      <circle ref="center" class="reticle-center" r="2" />
    </svg>
  </div>
</template>

<style scoped>
.recorder-reticle {
  position: absolute;
  top: 0;
  left: 0;
  z-index: var(--pb-z-hud);
  display: none;
  pointer-events: none;
}
.reticle-svg { position: absolute; top: 0; left: 0; overflow: visible; }
.reticle-halo { fill: none; stroke: var(--pb-reticle-outline); stroke-width: 3.5; }
.reticle-circle { fill: none; stroke: var(--pb-reticle-ink); stroke-width: 1.5; }
.reticle-center { fill: var(--pb-reticle-ink); stroke: var(--pb-reticle-outline); stroke-width: 1; }
</style>
