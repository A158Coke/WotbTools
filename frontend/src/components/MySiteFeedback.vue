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
import { showToast } from '../composables/useToast.js'
import { refreshSiteFeedbackUnread } from '../composables/useSiteFeedbackUnread.js'
import { createRevisionGuard } from '../shared/revisionGuard.js'
import AppDialog from './AppDialog.vue'

const props = defineProps<{ pageView: string | null }>()
const { t, te } = useI18n()
const { authenticated, tokenParsed } = useAuth()
/** 身份主体：账号在保持登录态下被替换（A→B）时也要重置视图，不能只看 authenticated 布尔。 */
const subject = computed(() => tokenParsed.value?.sub ?? null)

const items = ref<MySiteFeedbackItem[]>([])
const page = ref(0)
const totalPages = ref(0)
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

let generation = 0
let threadGeneration = 0
let unmounted = false
/** 行级修订：线程响应写入行后，较早发起、较晚返回的列表响应不得把它写回旧值。 */
const rowRevisions = createRevisionGuard()

onBeforeUnmount(() => {
  unmounted = true
  // 作废在途线程/列表请求：卸载后迟到的线程不得触发已读推进
  generation += 1
  threadGeneration += 1
  openedId.value = null
  thread.value = null
  threadLoading.value = false
})

function reset(): void {
  items.value = []
  page.value = 0
  totalPages.value = 0
  error.value = ''
  if (openedId.value !== null) closeThread()
}

/** 作废两代在途请求并清空视图：旧账号的列表/线程响应不得落到新账号。 */
function resetAll(): void {
  generation += 1
  threadGeneration += 1
  threadLoading.value = false
  threadError.value = ''
  // 旧账号的在途回复可能永不返回；发送态属于线程实例，换账号必须释放，
  // 否则新账号的回复输入框会一直保持 disabled
  sending.value = false
  reset()
}

onMounted(() => { if (authenticated.value) void load(true) })
watch([authenticated, subject], ([value]) => {
  resetAll()
  if (value) void load(true)
})

const replyTooLong = computed(() => [...replyText.value].length > 4000)
const canSend = computed(() => replyText.value.trim() !== '' && !replyTooLong.value && !sending.value)

async function load(reset: boolean): Promise<void> {
  const current = ++generation
  const rowSequenceAtStart = rowRevisions.sequence()
  const target = reset ? 0 : page.value + 1
  loading.value = true
  error.value = ''
  try {
    if (reset) {
      const result = await listMyFeedback(0)
      if (current !== generation) return
      applyListSnapshot(result.items, rowSequenceAtStart)
      page.value = result.page
      totalPages.value = result.totalPages
      return
    }
    // 继续翻页不 append：OFFSET 分页在插入/删除后会移动页边界，直接拼接会重复旧边界行
    // 或永久漏行（同页提交新反馈后点「加载更多」即可触发）。从第 0 页重建到目标页并
    // 按 id 去重，本轮不信任上一次的页边界。
    const collected: MySiteFeedbackItem[] = []
    const seen = new Set<string>()
    let lastPage = 0
    let lastTotalPages = 0
    for (let index = 0; index <= target; index += 1) {
      const result = await listMyFeedback(index)
      if (current !== generation) return
      for (const item of result.items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        collected.push(item)
      }
      lastPage = result.page
      lastTotalPages = result.totalPages
      if (index + 1 >= result.totalPages) break
    }
    applyListSnapshot(collected, rowSequenceAtStart)
    page.value = lastPage
    totalPages.value = lastTotalPages
  } catch (cause) { if (current === generation) error.value = apiErrorLabel(t, te, cause) }
  finally { if (current === generation) loading.value = false }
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
  if (unmounted) return
  const token = rowRevisions.claim(id)
  try {
    const value = await getMyFeedbackThread(id)
    if (!rowRevisions.holds(id, token)) return
    applyThreadToRow(id, value)
  } catch { /* best-effort：失败保留当前行 */ }
}

async function openThread(item: MySiteFeedbackItem, event: Event): Promise<void> {
  openedButton.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  openedId.value = item.id
  void loadThread(item.id)
}

async function loadThread(id: string): Promise<void> {
  if (unmounted) return
  const current = ++threadGeneration
  threadLoading.value = true
  threadError.value = ''
  try {
    const value = await getMyFeedbackThread(id)
    // 详情成功加载且仍停留在该线程时才推进已读；位置取本次响应里最后一条管理员回复，
    // 读请求与响应之间新到的回复不会被误清。
    if (current !== threadGeneration || openedId.value !== id) return
    thread.value = value
    // 线程响应是权威：即使没有管理员回复，也要把状态/回复数/未读回写到列表行
    applyThreadToRow(id, value)
    const lastAdminReplyId = lastReplyIdOfRole(value.replies, 'ADMIN')
    if (lastAdminReplyId !== null) {
      await markMyFeedbackRead(id, lastAdminReplyId)
      if (current !== threadGeneration || openedId.value !== id) return
      // 读位置只推进到 lastAdminReplyId：POST 期间新到的管理员回复仍服务端未读。
      // 回读权威线程，不能本地清零（本列表无轮询，清零会隐藏新回复）。
      const refreshed = await getMyFeedbackThread(id)
      if (current !== threadGeneration || openedId.value !== id) return
      thread.value = refreshed
      applyThreadToRow(id, refreshed)
      refreshSiteFeedbackUnread()
    }
  } catch (cause) { if (current === threadGeneration) threadError.value = apiErrorLabel(t, te, cause) }
  finally { if (current === threadGeneration) threadLoading.value = false }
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
  openedButton.value?.focus()
  openedButton.value = null
}

async function sendReply(): Promise<void> {
  const id = openedId.value
  if (!id || !canSend.value) return
  sending.value = true
  sendError.value = ''
  // 回复失败只在发起该回复的对话框实例仍有效时显示（关闭重开/切走/卸载后丢弃）
  const dialogToken = threadGeneration
  // 空白仅用于判定「是否为空」；提交保留原始文本（含首尾空白/缩进）
  const text = replyText.value
  try {
    await createMyFeedbackReply(id, text)
    // POST 成功即发送成功：清空输入并提示，后续刷新失败不回滚也不报发送错误。
    replyText.value = ''
    showToast({ id: 'site-feedback-reply', tone: 'success', titleKey: 'siteFeedback.thread.replySent' })
    try {
      // 先确认仍停留在本条线程且仍是发起回复的那个对话框实例：
      // 关闭重开同一条会推进 threadGeneration，旧实例不得认领新代际（会作废新对话的加载）
      if (unmounted || openedId.value !== id || dialogToken !== threadGeneration) return
      // 认领最新一代线程状态：期间再次加载时，迟到的旧快照不得覆盖新结果
      const current = ++threadGeneration
      const value = await getMyFeedbackThread(id)
      if (current !== threadGeneration || openedId.value !== id) return
      thread.value = value
      // 列表行以权威线程响应为准（status/replyCount/unreadCount），不用本地推算。
      applyThreadToRow(id, value)
    } catch { /* 刷新失败保留原列表行；发送本身已成功 */ }
  } catch (cause) {
    if (!unmounted && openedId.value === id && dialogToken === threadGeneration) {
      sendError.value = apiErrorLabel(t, te, cause)
    }
  }
  finally { sending.value = false }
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
    <div v-if="page + 1 < totalPages" class="my-feedback-more">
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
