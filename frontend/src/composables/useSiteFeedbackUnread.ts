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
type PollSlot = { identity: string | null; startedAt: number }
let inFlight: PollSlot | null = null
let rerunPending = false
let generation = 0

async function poll(): Promise<void> {
  const current = ++generation
  const { authenticated, tokenParsed } = useAuth()
  const { isAvailable } = useFeatureGate()
  // 登出或功能不可用：清零；认证初始化中同样视为未登录，等待 watch 触发补拉。
  if (!authenticated.value || !isAvailable(Feature.SITE_FEEDBACK)) {
    unreadCount.value = 0
    // 释放身份槽：离线期间旧请求可能永不返回，不能阻塞同账号重连后的补拉
    inFlight = null
    rerunPending = false
    return
  }
  const identity = tokenParsed.value?.sub ?? 'authenticated'
  // 同一身份已有请求在飞：合并为一次收尾补拉；超过一轮仍挂起则放弃旧槽并重发
  if (inFlight !== null && inFlight.identity === identity) {
    if (Date.now() - inFlight.startedAt < POLL_MS) { rerunPending = true; return }
    // 后端连接挂起且连接态仍 ONLINE：旧请求可能永不收尾，不能让角标永久卡住
    inFlight = null
    rerunPending = false
  }
  const slot: PollSlot = { identity, startedAt: Date.now() }
  inFlight = slot
  try {
    const count = await getMyUnreadCount()
    if (current === generation) unreadCount.value = count
  } catch {
    // best-effort：失败保留旧值，等下一轮或显式 refresh；登出由 watch 清零。
  } finally {
    // 只有仍持有槽位的请求负责收尾补拉；旧身份的迟到响应不得触发新一轮
    if (inFlight === slot) {
      inFlight = null
      if (rerunPending) { rerunPending = false; void poll() }
    }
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
    // 初次 settle：挂载时 connectivity 可能仍未 settle（pending → 清零返回），settle 后必须立即补拉，
    // 不能等 60s 轮询。只跟随 settled 边沿，不跟随每次 connectivity 变化——否则重连会立即发业务
    // 请求，触发 offline/reconnect 浏览器门禁（矩阵期间禁止业务 HTTP）。
    const { settled } = useConnectivity()
    const { isAvailable } = useFeatureGate()
    const stop = watch(
      [authenticated, subject, settled],
      ([value]) => {
        // 作废进行中的旧身份请求，避免 A 的结果在切换后发布
        generation += 1
        unreadCount.value = 0
        // 登出必须释放身份槽：挂起请求可能永不返回，否则同账号重新登录会被它永久卡住
        if (!value) { inFlight = null; rerunPending = false }
        if (value && timer !== null) void poll()
      },
    )
    // 功能不可用（OFFLINE/DEGRADED/SERVICE_UNAVAILABLE 等 ONLINE_REQUIRED 阻断）时立即本地失效：
    // 在途请求可能永不返回，不能等下一次 60s tick 才走 unavailable 分支释放槽。
    // 只做本地失效，不在恢复时主动发请求——offline/reconnect 浏览器门禁禁止矩阵期间业务 HTTP。
    const stopUnavailable = watch(() => isAvailable(Feature.SITE_FEEDBACK), available => {
      if (available) return
      generation += 1
      inFlight = null
      rerunPending = false
      // 与 poll() 的不可用分支同口径：立即清角标，不能留旧计数到下一轮
      unreadCount.value = 0
    })
    stopAuthWatch = () => { stop(); stopUnavailable() }
  }
}

function stop(): void {
  subscribers = Math.max(0, subscribers - 1)
  if (subscribers > 0 || timer === null) return
  clearInterval(timer)
  timer = null
  generation += 1
  inFlight = null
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
