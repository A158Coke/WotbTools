import { readonly, ref } from 'vue'
import { getMyUnreadCount } from '../api/site-feedback.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from './useFeatureGate.js'
import { useAuth } from './useAuth.js'

const POLL_MS = 60_000

const unreadCount = ref(0)
let subscribers = 0
let timer: ReturnType<typeof setInterval> | null = null
let polling = false
let generation = 0

async function poll(): Promise<void> {
  const current = ++generation
  const { authenticated } = useAuth()
  const { isAvailable } = useFeatureGate()
  if (!authenticated.value || !isAvailable(Feature.SITE_FEEDBACK)) {
    unreadCount.value = 0
    return
  }
  if (polling) return
  polling = true
  try {
    const count = await getMyUnreadCount()
    if (current === generation) unreadCount.value = count
  } catch {
    // best-effort：轮询失败保留旧值，不打扰用户
    if (current === generation) unreadCount.value = 0
  } finally { polling = false }
}

function start(): void {
  subscribers += 1
  if (timer !== null) return
  void poll()
  timer = setInterval(() => { void poll() }, POLL_MS)
}

function stop(): void {
  subscribers = Math.max(0, subscribers - 1)
  if (subscribers > 0 || timer === null) return
  clearInterval(timer)
  timer = null
  generation += 1
  polling = false
  unreadCount.value = 0
}

/** 订阅者的未读角标：登录且站点反馈功能可用时每 60s 轮询一次。 */
export function useSiteFeedbackUnread() {
  return { unreadCount: readonly(unreadCount), start, stop, refresh: poll }
}

/** 已在别处订阅轮询时（如线程页标记已读后）手动刷新共享计数。 */
export function refreshSiteFeedbackUnread(): void {
  if (timer !== null) void poll()
}
