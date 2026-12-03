import { onScopeDispose, shallowRef } from 'vue'
import { loadTankIconCrops } from '../scene/agentData.js'
import { tankIconCropTransform } from '../utils/tankIconCrop.js'

const ICON_BOX_ASPECT = 8 / 5

export function useTankCoverCrop() {
  const iconCrops = shallowRef<Awaited<ReturnType<typeof loadTankIconCrops>>>(null)
  let disposed = false
  let sawImage = false
  onScopeDispose(() => { disposed = true })

  const initial = loadTankIconCrops().then(crops => { iconCrops.value = crops })
  async function onIconLoaded() {
    // Retry once when both the first image and the failed metadata request have settled.
    if (sawImage) return
    sawImage = true
    await initial
    if (!disposed && !iconCrops.value) iconCrops.value = await loadTankIconCrops()
  }

  function iconCropStyle(id: string | number) {
    const crop = iconCrops.value?.[String(id)]
    if (!crop) return null
    const transform = tankIconCropTransform(crop, ICON_BOX_ASPECT)
    return transform ? { transform } : null
  }

  return { iconCropStyle, onIconLoaded }
}
