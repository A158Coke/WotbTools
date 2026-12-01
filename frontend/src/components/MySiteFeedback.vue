<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuth } from '../composables/useAuth.js'
import {
  listMyFeedback, getMyFeedbackThread, createMyFeedbackReply, markMyFeedbackRead,
  type MySiteFeedbackItem, type MySiteFeedbackThread, type SiteFeedbackStatus,
  type SiteFeedbackReply, type SiteFeedbackReplyAuthorRole,
} from '../api/site-feedback.js'
import { apiErrorLabel } from '../utils/display.js'
import { Feature } from '../app/featureCapabilities.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { showToast } from '../composables/useToast.js'
import { refreshSiteFeedbackUnread } from '../composables/useSiteFeedbackUnread.js'
import { createRevisionGuard } from '../shared/revisionGuard.js'
import { createRequestScope } from '../shared/requestScope.js'
import { useSiteFeedbackCreatedSequence } from '../shared/siteFeedbackEvents.js'
import { newIdempotencyKey } from '../shared/idempotencyKey.js'
import AppDialog from './AppDialog.vue'

const props = defineProps<{ pageView: string | null }>()
const { t, te } = useI18n()
const { authenticated, tokenParsed } = useAuth()
const { isAvailable } = useFeatureGate()
/** 身份主体：账号在保持登录态下被替换（A→B）时也要重置视图，不能只看 authenticated 布尔。 */
const subject = computed(() => tokenParsed.value?.sub ?? null)

const items = ref<MySiteFeedbackItem[]>([])
const page = ref(0)
/** 游标是否还有下一页：由服务端按 size+1 实取判定，不能用全库 totalPages（删除会让它缩小）。 */
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
const openedId = ref<string | null>(null)
const thread = ref<MySiteFeedbackThread | null>(null)
const threadLoading = ref(false)
const threadError = ref('')
const replyText = ref('')
const sending = ref(false)
const sendError = ref('')
const openedButton = ref<HTMLElement | null>(null)

let dialogEpoch = 0
/** 当前草稿的幂等键：同文本重试复用，换文本/成功后重置。 */
let replyAttempt: { text: string; key: string } | null = null
/** 最近一次列表请求是重建（refresh/首屏）还是追加翻页：断线恢复按原意图重放。 */
let listIntent: { reset: boolean } | null = null
let unmounted = false
/** 列表、线程、发送各自独立代次；失效时统一作废并自动记录需要恢复的操作。 */
const feedScope = createRequestScope()
const threadScope = createRequestScope()
const sendScope = createRequestScope()
/** 行级修订：线程响应写入行后，较早发起、较晚返回的列表响应不得把它写回旧值。 */
const rowRevisions = createRevisionGuard()

onBeforeUnmount(() => {
  unmounted = true
  // 作废在途线程/列表请求：卸载后迟到的线程不得触发已读推进
  feedScope.reset()
  threadScope.reset()
  sendScope.reset()
  openedId.value = null
  thread.value = null
  threadLoading.value = false
})

function reset(): void {
  items.value = []
  page.value = 0
  hasMore.value = false
  error.value = ''
  if (openedId.value !== null) closeThread()
}

/** 作废在途请求并清空视图：旧账号的列表/线程响应不得落到新账号。 */
function resetAll(): void {
  feedScope.reset()
  threadScope.reset()
  sendScope.reset()
  dialogEpoch += 1
  listIntent = null
  threadLoading.value = false
  threadError.value = ''
  // 旧账号的在途回复可能永不返回；发送态属于线程实例，换账号必须释放，
  // 否则新账号的回复输入框会一直保持 disabled。
  sending.value = false
  replyAttempt = null
  reset()
}

/** 取出所有被打断、需要恢复的操作 key。 */
function takeRecovery(): Set<string> {
  return new Set([...feedScope.takePending(), ...threadScope.takePending(), ...sendScope.takePending()])
}

onMounted(() => {
  if (authenticated.value && isAvailable(Feature.SITE_FEEDBACK)) void load(true)
})
watch([authenticated, subject], ([value]) => {
  resetAll()
  if (value && isAvailable(Feature.SITE_FEEDBACK)) void load(true)
})
// 全局反馈弹窗创建成功：联系页常驻的列表立即重读，无需用户手动刷新
watch(useSiteFeedbackCreatedSequence(), () => {
  if (authenticated.value && isAvailable(Feature.SITE_FEEDBACK)) void load(true)
})
// SITE_FEEDBACK 是 ONLINE_REQUIRED：不可用时作废全部在途操作并自动登记恢复；
// 恢复后按登记的 key 补拉，不再为每种操作单独维护恢复标记。
watch(() => isAvailable(Feature.SITE_FEEDBACK), available => {
  if (!available) {
    feedScope.invalidate()
    threadScope.invalidate()
    sendScope.invalidate()
    loading.value = false
    threadLoading.value = false
    // 在途回复可能永不返回：释放发送态；草稿与幂等键保留，重试同文本复用同一 key
    sending.value = false
    return
  }
  if (!authenticated.value) return
  const pending = takeRecovery()
  // 列表与线程是独立恢复分支：同时被打断时两者都要补做
  if (pending.has('list')) void load(listIntent?.reset ?? true)
  else if (items.value.length === 0 && !loading.value) void load(true)
  if (openedId.value !== null && !threadLoading.value
      && (pending.has('thread') || pending.has('send') || thread.value === null)) {
    void loadThread(openedId.value)
  }
})

const replyTooLong = computed(() => [...replyText.value].length > 4000)
const canSend = computed(() => replyText.value.trim() !== '' && !replyTooLong.value && !sending.value)

async function load(reset: boolean): Promise<void> {
  // 功能不可用（OFFLINE/DEGRADED/SERVICE_UNAVAILABLE/权限未就绪）时 fail-closed：
  // 不发起 listMyFeedback，等可用性 watch 恢复后补拉。
  if (!isAvailable(Feature.SITE_FEEDBACK)) {
    feedScope.invalidate()
    // 不可用期间的手动刷新/翻页：恢复后按原意图补拉
    feedScope.need('list')
    listIntent = { reset }
    loading.value = false
    return
  }
  const token = feedScope.begin('list')
  const rowSequenceAtStart = rowRevisions.sequence()
  // 列表为空时「加载更多」等同首屏重建，避免用不存在的尾 id 发游标请求
  const rebuild = reset || items.value.length === 0
  const target = rebuild ? 0 : page.value + 1
  listIntent = { reset: rebuild }
  loading.value = true
  error.value = ''
  try {
    if (rebuild) {
      const result = await listMyFeedback(0)
      if (!feedScope.isCurrent('list', token)) return
      applyListSnapshot(result.items, rowSequenceAtStart)
      page.value = result.page
      hasMore.value = result.hasMore
      return
    }
    // 继续翻页用 id 游标而不是 OFFSET：以已加载最后一条为界，新插入的更高 id 不会移动边界，
    // 删除也不会把后续行前移，因此返回页可以安全拼接（防御性去重，正常不会命中）。
    const lastId = items.value[items.value.length - 1]?.id
    const result = await listMyFeedback(target, lastId)
    if (!feedScope.isCurrent('list', token)) return
    const known = new Set(items.value.map(entry => entry.id))
    const additions = result.items.filter(entry => !known.has(entry.id))
    items.value = [...items.value, ...additions]
    for (const entry of additions) rowRevisions.claim(entry.id)
    page.value = result.page
    hasMore.value = result.hasMore
  } catch (cause) {
    if (feedScope.isCurrent('list', token)) error.value = apiErrorLabel(t, te, cause)
  } finally {
    if (feedScope.isCurrent('list', token)) loading.value = false
    feedScope.settle('list', token)
  }
}

/** 用一份服务端列表快照替换列表；期间线程响应已更新的行保留本地值并重新对账。 */
function applyListSnapshot(snapshot: MySiteFeedbackItem[], rowSequenceAtStart: number): void {
  const previous = items.value
  const preserved: MySiteFeedbackItem['id'][] = []
  items.value = snapshot.map(item => {
    if (rowRevisions.advancedSince(item.id, rowSequenceAtStart)) {
      const local = previous.find(entry => entry.id === item.id)
      if (local) { preserved.push(item.id); return local }
    }
    return item
  })
  for (const item of snapshot) rowRevisions.claim(item.id)
  // 保留行不采信任何一方：列表查询可能已观察到比线程响应更新的快照，
  // 用权威线程回读重新校准（对齐管理员列表保留后的行对账）。
  for (const id of preserved) void reconcileThreadRow(id)
}

/** 列表返回后对账：被保留下来的行以权威线程重新校准（列表快照可能更新，也可能更旧）。 */
async function reconcileThreadRow(id: MySiteFeedbackItem['id']): Promise<void> {
  if (unmounted || !isAvailable(Feature.SITE_FEEDBACK)) return
  const token = rowRevisions.claim(id)
  try {
    const value = await getMyFeedbackThread(id)
    if (!rowRevisions.holds(id, token)) return
    applyThreadToRow(id, value)
  } catch { /* best-effort：失败保留当前行 */ }
}

async function openThread(item: MySiteFeedbackItem, event: Event): Promise<void> {
  dialogEpoch += 1
  openedButton.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  openedId.value = item.id
  void loadThread(item.id)
}

async function loadThread(id: string): Promise<void> {
  if (unmounted) return
  // 缓存列表可离线展示，但每次打开详情都是新的业务请求：不可用时 fail-closed
  if (!isAvailable(Feature.SITE_FEEDBACK)) {
    threadLoading.value = false
    threadError.value = t('siteFeedback.offline')
    return
  }
  const token = threadScope.begin('thread')
  threadLoading.value = true
  threadError.value = ''
  try {
    const value = await getMyFeedbackThread(id)
    // 详情成功加载且仍停留在该线程时才推进已读；位置取本次响应里最后一条管理员回复，
    // 读请求与响应之间新到的回复不会被误清。
    if (!threadScope.isCurrent('thread', token) || openedId.value !== id) return
    thread.value = value
    // 线程响应是权威：即使没有管理员回复，也要把状态/回复数/未读回写到列表行
    applyThreadToRow(id, value)
    // GET 在途期间功能已不可用：展示已拿到的快照，但不再发已读 POST / 回读 GET
    if (!isAvailable(Feature.SITE_FEEDBACK)) return
    const lastAdminReplyId = lastReplyIdOfRole(value.replies, 'ADMIN')
    if (lastAdminReplyId !== null) {
      await markMyFeedbackRead(id, lastAdminReplyId)
      if (!threadScope.isCurrent('thread', token) || openedId.value !== id) return
      if (!isAvailable(Feature.SITE_FEEDBACK)) return
      // 读位置只推进到 lastAdminReplyId：POST 期间新到的管理员回复仍服务端未读。
      // 回读权威线程，不能本地清零（本列表无轮询，清零会隐藏新回复）。
      const refreshed = await getMyFeedbackThread(id)
      if (!threadScope.isCurrent('thread', token) || openedId.value !== id) return
      thread.value = refreshed
      applyThreadToRow(id, refreshed)
      refreshSiteFeedbackUnread()
    }
  } catch (cause) {
    if (threadScope.isCurrent('thread', token)) threadError.value = apiErrorLabel(t, te, cause)
  } finally {
    if (threadScope.isCurrent('thread', token)) threadLoading.value = false
    threadScope.settle('thread', token)
  }
}

function applyThreadToRow(id: string, value: MySiteFeedbackThread): void {
  // 线程响应是行的最新权威：认领修订，作废更早发起的列表响应
  rowRevisions.claim(id)
  items.value = items.value.map(item => item.id === id
    ? { ...item, status: value.status, replyCount: value.replies.length, unreadCount: value.unreadCount }
    : item)
}

function lastReplyIdOfRole(replies: SiteFeedbackReply[], role: SiteFeedbackReplyAuthorRole): string | null {
  for (let index = replies.length - 1; index >= 0; index -= 1) {
    if (replies[index]?.authorRole === role) return replies[index]?.id ?? null
  }
  return null
}

function closeThread(): void {
  openedId.value = null
  thread.value = null
  replyText.value = ''
  sendError.value = ''
  // 关闭线程即作废线程/发送操作并丢弃恢复需求：在途 POST 可能永不返回，
  // 不能锁住下一条线程的输入框。
  threadScope.reset()
  sendScope.reset()
  dialogEpoch += 1
  sending.value = false
  replyAttempt = null
  openedButton.value?.focus()
  openedButton.value = null
}

async function sendReply(): Promise<void> {
  const id = openedId.value
  if (!id || !canSend.value) return
  // 发送是新的业务请求：不可用时 fail-closed，保留草稿
  if (!isAvailable(Feature.SITE_FEEDBACK)) {
    sendError.value = t('siteFeedback.offline')
    return
  }
  const token = sendScope.begin('send')
  sending.value = true
  sendError.value = ''
  // 回复结果只在发起该次发送仍持有所有权（同一账号/对话框实例）时回填。
  const dialogToken = dialogEpoch
  const text = replyText.value
  // 同一次发送的失败重试复用 key；换草稿内容才换 key。服务端按键幂等，丢失 201 后重试不会重复入库。
  const attempt = replyAttempt && replyAttempt.text === text
    ? replyAttempt
    : { text, key: newIdempotencyKey() }
  replyAttempt = attempt
  try {
    await createMyFeedbackReply(id, text, attempt.key)
    // POST 成功即发送成功：清空输入并提示，后续刷新失败不回滚也不报发送错误。
    if (!ownsComposer(token, id, dialogToken)) return
    // POST 已成功：立即释放输入框，后续线程回读即使挂起/失败也不影响继续发送
    sending.value = false
    replyAttempt = null
    replyText.value = ''
    showToast({ id: 'site-feedback-reply', tone: 'success', titleKey: 'siteFeedback.thread.replySent' })
    // 发送后的刷新走线程作用域：若此时断网，作用域会把 thread 登记为恢复项。
    const refreshToken = threadScope.begin('thread')
    try {
      if (unmounted || openedId.value !== id || dialogToken !== dialogEpoch
          || !threadScope.isCurrent('thread', refreshToken)) return
      // POST 期间功能不可用：不再发起后续线程回读
      if (!isAvailable(Feature.SITE_FEEDBACK)) return
      const value = await getMyFeedbackThread(id)
      if (unmounted || openedId.value !== id || dialogToken !== dialogEpoch
          || !threadScope.isCurrent('thread', refreshToken)) return
      thread.value = value
      // 列表行以权威线程响应为准（status/replyCount/unreadCount），不用本地推算。
      applyThreadToRow(id, value)
    } catch {
      /* 刷新失败保留原列表行；发送本身已成功 */
    } finally {
      threadScope.settle('thread', refreshToken)
    }
  } catch (cause) {
    if (ownsComposer(token, id, dialogToken)) {
      sendError.value = apiErrorLabel(t, te, cause)
    }
  }
  finally {
    // 只有仍持有发送所有权的请求才能解除发送态（后一次发送可能已开始）
    if (sendScope.isCurrent('send', token)) sending.value = false
    sendScope.settle('send', token)
  }
}

/** 该次发送是否仍拥有当前账号/对话框实例的输入框。 */
function ownsComposer(token: number, id: string, dialogToken: number): boolean {
  return sendScope.isCurrent('send', token) && !unmounted
    && openedId.value === id && dialogToken === dialogEpoch
}

function preview(item: MySiteFeedbackItem): string {
  const chars = [...(item.feedbackText || '')]
  return chars.length > 80 ? `${chars.slice(0, 80).join('')}…` : (item.feedbackText || item.reasonCodes.map(code => t(`siteFeedback.reasons.${code}`)).join('、'))
}
function fmtTime(value: string): string { return new Date(value).toLocaleString() }
function statusLabel(status: SiteFeedbackStatus): string { return t(`siteFeedback.status.${status}`) }
</script>

<template>
  <section v-if="authenticated" class="my-feedback" data-testid="my-site-feedback">
    <div class="my-feedback-head">
      <h2 data-testid="my-feedback-title">{{ $t('siteFeedback.mine.title') }}</h2>
      <button type="button" class="my-feedback-refresh" data-testid="my-feedback-refresh" :disabled="loading" @click="load(true)">
        {{ $t('siteFeedback.refresh') }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!loading && items.length === 0" class="my-feedback-empty" data-testid="my-feedback-empty">
      {{ $t('siteFeedback.mine.empty') }}
    </p>
    <ul v-else class="my-feedback-list">
      <li v-for="item in items" :key="item.id">
        <button type="button" class="my-feedback-row" :data-testid="`my-feedback-row-${item.id}`" @click="openThread(item, $event)">
          <span class="my-feedback-main">
            <span class="my-feedback-summary">{{ preview(item) }}</span>
            <span class="my-feedback-meta">
              <span class="my-feedback-status" :class="`is-${item.status.toLowerCase()}`">{{ statusLabel(item.status) }}</span>
              <time>{{ fmtTime(item.createdAt) }}</time>
              <span v-if="item.replyCount > 0">{{ $t('siteFeedback.mine.replyCount', { count: item.replyCount }) }}</span>
            </span>
          </span>
          <span v-if="item.unreadCount > 0" class="my-feedback-unread" data-testid="my-feedback-unread">
            {{ item.unreadCount }}
          </span>
        </button>
      </li>
    </ul>
    <div v-if="hasMore" class="my-feedback-more">
      <button type="button" data-testid="my-feedback-more" :disabled="loading" @click="load(false)">
        {{ $t('siteFeedback.mine.loadMore') }}
      </button>
    </div>
    <p v-if="loading" role="status">{{ $t('siteFeedback.loading') }}</p>

    <AppDialog :open="openedId !== null" :title="$t('siteFeedback.mine.threadTitle')" size="lg" @close="closeThread">
      <template v-if="thread">
        <p class="my-thread-original" data-testid="my-thread-original">{{ thread.feedbackText || thread.reasonCodes.map(code => $t(`siteFeedback.reasons.${code}`)).join('、') }}</p>
        <ol class="my-thread-replies" data-testid="my-thread-replies">
          <li v-for="reply in thread.replies" :key="reply.id" class="my-thread-reply" :class="reply.authorRole === 'ADMIN' ? 'is-admin' : 'is-author'">
            <span class="my-thread-role">{{ reply.authorRole === 'ADMIN' ? $t('siteFeedback.thread.adminLabel') : $t('siteFeedback.thread.authorLabel') }}</span>
            <p class="my-thread-body">{{ reply.body }}</p>
            <time class="my-thread-time">{{ fmtTime(reply.createdAt) }}</time>
          </li>
        </ol>
        <p v-if="thread.replies.length === 0" class="my-thread-empty">{{ $t('siteFeedback.thread.empty') }}</p>
        <label class="my-thread-label" for="my-thread-reply-input">{{ $t('siteFeedback.thread.replyPrompt') }}</label>
        <textarea id="my-thread-reply-input" v-model="replyText" rows="3" :disabled="sending" data-testid="my-thread-reply-input" />
        <p v-if="replyTooLong" role="alert">{{ $t('siteFeedback.tooLong') }}</p>
        <p v-if="sendError" role="alert">{{ sendError }}</p>
        <div class="my-thread-actions">
          <button type="button" :disabled="!canSend" data-testid="my-thread-send" @click="sendReply">
            {{ $t('siteFeedback.thread.send') }}
          </button>
        </div>
      </template>
      <p v-else-if="threadError" role="alert">{{ threadError }}</p>
      <p v-else role="status">{{ $t('siteFeedback.loading') }}</p>
    </AppDialog>
  </section>
</template>

<style scoped>
.my-feedback { margin: var(--space-6) 0; }
.my-feedback-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); }
.my-feedback-head h2 { margin: 0; }
.my-feedback-refresh, .my-feedback-more button { padding: var(--space-1) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: transparent; color: inherit; cursor: pointer; font: inherit; }
.my-feedback-refresh:disabled, .my-feedback-more button:disabled { opacity: 0.6; cursor: default; }
.my-feedback-empty { color: var(--color-text-muted); }
.my-feedback-list { list-style: none; margin: var(--space-3) 0 0; padding: 0; display: grid; gap: var(--space-2); }
.my-feedback-row { display: flex; align-items: center; gap: var(--space-3); width: 100%; padding: var(--space-3) var(--space-4); border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-1); color: inherit; font: inherit; text-align: left; cursor: pointer; }
.my-feedback-main { display: grid; gap: var(--space-1); min-width: 0; flex: 1; }
.my-feedback-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.my-feedback-meta { display: flex; flex-wrap: wrap; gap: var(--space-2); color: var(--color-text-muted); font: var(--type-caption); }
.my-feedback-status { padding: 0 var(--space-2); border-radius: var(--radius-full, 999px); border: 1px solid var(--color-border); }
.my-feedback-status.is-replied { border-color: var(--color-accent); color: var(--color-accent-text); }
.my-feedback-status.is-pending { color: inherit; }
.my-feedback-status.is-fixed, .my-feedback-status.is-closed { color: var(--color-text-muted); }
.my-feedback-unread { min-width: 1.5em; padding: 0 var(--space-2); border-radius: var(--radius-full, 999px); background: var(--color-accent); color: var(--color-on-accent); text-align: center; font-weight: 600; }
.my-feedback-more { margin-top: var(--space-3); text-align: center; }
.my-thread-original { padding: var(--space-3) var(--space-4); border-left: 3px solid var(--color-accent); background: var(--color-surface-1); }
.my-thread-replies { list-style: none; margin: var(--space-3) 0; padding: 0; display: grid; gap: var(--space-2); }
.my-thread-reply { display: grid; gap: var(--space-1); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-surface-1); }
.my-thread-reply.is-admin { border-left: 3px solid var(--color-accent); }
.my-thread-reply.is-author { border-left: 3px solid var(--color-border); }
.my-thread-role { font: var(--type-caption); color: var(--color-text-muted); }
.my-thread-body { margin: 0; white-space: pre-wrap; }
.my-thread-time { font: var(--type-caption); color: var(--color-text-muted); }
.my-thread-empty { color: var(--color-text-muted); }
.my-thread-label { display: block; margin: var(--space-3) 0 var(--space-1); }
.my-thread-label + textarea { display: block; width: 100%; box-sizing: border-box; }
.my-thread-actions { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
.my-thread-actions button { padding: var(--space-2) var(--space-4); border: 1px solid var(--color-accent); border-radius: var(--radius-md); background: transparent; color: var(--color-accent-text); font: inherit; cursor: pointer; }
.my-thread-actions button:disabled { opacity: 0.5; cursor: default; }
</style>
