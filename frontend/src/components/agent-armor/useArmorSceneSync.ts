import type { LocationQuery, RouteLocationNormalizedLoaded } from 'vue-router'
import { armorTankSetupQuery, TOP_ARMOR_CONFIG } from '../../shared/armorTankSetupQuery.js'
import type { ArmorTankSide } from '../../shared/armorTankSetupQuery.js'

const SCENE_QUERY_KEYS = [
  'tank', 'shooter', 'shot', 'world', 'heatmap', 'az', 'h', 'd', 'quality', 'move', 'rel', 'clean', 'debug',
  'upgrade', 'abilities', 'supgrade', 'sabilities',
]

type ReplaceQuery = (mutate: (query: LocationQuery) => void) => Promise<unknown>

/**
 * 装甲查看器的 URL 同步：只有场景键变化才销毁重建 viewer；场景内换车
 * （target/shooter）只写回 URL 并让路由 watcher 跳过这一次重建。
 */
export function useArmorSceneSync(route: RouteLocationNormalizedLoaded, replaceQuery: ReplaceQuery) {
  let lastSignature: string | null = null
  let selectionSyncing = false

  const signature = (query: LocationQuery = route.query): string =>
    SCENE_QUERY_KEYS.map((key) => `${key}=${query[key] ?? ''}`).join('&')

  /** viewer 建好后记下当前签名，作为下一次重建判定的基准。 */
  function markBuilt(): void {
    lastSignature = signature()
  }

  /** 路由变化是否需要重建；换车同步触发的这一次必须复用一个已建好的 viewer。 */
  function shouldRebuild(hasViewer: boolean): boolean {
    if (selectionSyncing) {
      lastSignature = signature()
      return false
    }
    return !hasViewer || signature() !== lastSignature
  }

  /** 场景内换车不走重建；URL 仍要立即同步 target/shooter，否则刷新/分享会回到旧车。 */
  function syncSelection(targetId: unknown, shooterId: unknown, changedSide?: ArmorTankSide): void {
    const target = Number(targetId) || null
    const shooter = Number(shooterId) || target
    const routeTarget = Number(route.query.tank) || null
    const routeShooter = Number(route.query.shooter) || routeTarget
    if (!target || (!changedSide && target === routeTarget && shooter === routeShooter)) return
    selectionSyncing = true
    void replaceQuery((query) => {
      query.tank = String(target)
      const explicitReplayShooter = query.shot && (query.shooter || changedSide === 'shooter')
      if (shooter && (shooter !== target || explicitReplayShooter)) query.shooter = String(shooter)
      else delete query.shooter
      if (changedSide) {
        const { clear, config, upgrade } = armorTankSetupQuery[changedSide]
        for (const key of clear) delete query[key]
        query[upgrade] = 'top'
        if (query.shot) query[config] = TOP_ARMOR_CONFIG
      }
      lastSignature = signature(query)
    }).finally(() => { selectionSyncing = false })
  }

  return { markBuilt, shouldRebuild, syncSelection }
}