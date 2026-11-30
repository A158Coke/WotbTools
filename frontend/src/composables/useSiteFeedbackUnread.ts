import { computed, readonly, ref, watch } from 'vue'
import { getMyUnreadCount } from '../api/site-feedback.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from './useFeatureGate.js'
import { useAuth } from './useAuth.js'
import { useConnectivity } from './useConnectivity.js'

const POLL_MS = 60_000

const unreadCount = ref(0)
let subscribers = 0
let timer: ReturnType<typeof setInterval> | null = null
let stopAuthWatch: (() => void) | null = null
let inFlight = false
let rerunPending = false
let generation = 0

async function poll(): Promise<void> {
  const current = ++generation
  const { authenticated } = useAuth()
  const { isAvailable } = useFeatureGate()
  // 登出或功能不可用：清零；认证初始化中同样视为未登录，等待 watch 触发补拉。
  if (!authenticated.value || !isAvailable(Feature.SITE_FEEDBACK)) {
    unreadCount.value = 0
    return
  }
  if (inFlight) { rerunPending = true; return }
  inFlight = true
  try {
    const count = await getMyUnreadCount()
    if (current === generation) unreadCount.value = count
  } catch {
    // best-effort：失败保留旧值，等下一轮或显式 refresh；登出由 watch 清零。
  } finally {
    inFlight = false
    if (rerunPending) { rerunPending = false; void poll() }
  }
}

function start(): void {
  subscribers += 1
  if (timer !== null) return
  void poll()
  timer = setInterval(() => { void poll() }, POLL_MS)
  if (stopAuthWatch === null) {
    const { authenticated, tokenParsed } = useAuth()
    // 身份主体：账号在保持登录态下被替换（A→B）也要清零重拉，不能只看 authenticated 布尔
    const subject = computed(() => tokenParsed.value?.sub ?? null)
    // 连接状态：挂载时 connectivity 可能仍未 settle（pending → 清零返回），settle 后必须立即补拉，
    // 不能等 60s 轮询（AppShell 启动 connectivity 时不等待）。
    const { connectivity } = useConnectivity()
    const stop = watch(
      [authenticated, subject, connectivity],
      ([value]) => {
        // 作废进行中的旧身份请求，避免 A/离线时的结果在切换后发布
        generation += 1
        unreadCount.value = 0
        if (value && timer !== null) void poll()
      },
    )
    stopAuthWatch = () => { stop() }
  }
}

function stop(): void {
  subscribers = Math.max(0, subscribers - 1)
  if (subscribers > 0 || timer === null) return
  clearInterval(timer)
  timer = null
  generation += 1
  inFlight = false
  rerunPending = false
  unreadCount.value = 0
}

/** 订阅者的未读角标：登录且站点反馈功能可用时每 60s 轮询一次，登录态变化立即同步。 */
export function useSiteFeedbackUnread() {
  return { unreadCount: readonly(unreadCount), start, stop, refresh: poll }
}

/** 已有订阅在跑时（如线程页标记已读后）手动刷新共享计数；无订阅时是 no-op。 */
export function refreshSiteFeedbackUnread(): void {
  if (timer !== null) void poll()
}
