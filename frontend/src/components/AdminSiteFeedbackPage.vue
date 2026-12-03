<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAdminFeedbackListQuery } from './useAdminFeedbackListQuery.js'
import { useI18n } from 'vue-i18n'
import {
  siteFeedbackReasons, siteFeedbackStatuses, listSiteFeedback, getSiteFeedback, deleteSiteFeedback,
  updateSiteFeedbackStatus, markAdminFeedbackRead,
  type SiteFeedbackStatus,
} from '../api/site-feedback.js'
import { Feature } from '../app/featureCapabilities.js'
import { useAuthIdentity } from '../composables/useAuth.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { apiErrorLabel } from '../utils/display.js'
import { normalizeApiError } from '../utils/http.js'
import { createRevisionGuard } from '../shared/revisionGuard.js'
import { createRequestScope } from '../shared/requestScope.js'
import { authorLabelOf, fmtTime, isDefiniteStatusRejection, lastAuthorReplyIdOf, previewText, reasonLabels, statusOptions } from './adminSiteFeedbackLogic.js'
import { useAdminFeedbackReply } from './useAdminFeedbackReply.js'
import AdminDangerZone from './AdminDangerZone.vue'
import AdminDetailDrawer from './AdminDetailDrawer.vue'
import AdminFilterBar from './AdminFilterBar.vue'
import SegmentedControl from './SegmentedControl.vue'
import AppButton from './AppButton.vue'
import ShowcaseHero from './ShowcaseHero.vue'
import { isRowControlClick, rowOpenTarget } from './adminListRow'
import './admin-list.css'
import { useTableFill } from '../composables/useDesktopFill.js'

type FeedbackPage = Awaited<ReturnType<typeof listSiteFeedback>>
type FeedbackItem = FeedbackPage['items'][number]
type FeedbackDetail = Awaited<ReturnType<typeof getSiteFeedback>>

const { t, te } = useI18n()
const { authenticated, tokenParsed } = useAuthIdentity()
const subject = computed(() => tokenParsed.value?.sub ?? null)
const { requireFeature, availability } = useFeatureGate()
const items = ref<FeedbackItem[]>([]), totalPages = ref(0), totalItems = ref(0)
const { page, reason, requestScroll, filterChanged, removeReasonChip, move } = useAdminFeedbackListQuery(
  'admin-site-feedback:list', siteFeedbackReasons, clearResults, load,
)
const loading = ref(false), error = ref(''), deleting = ref(false)
const selected = ref<FeedbackItem | null>(null), detail = ref<FeedbackDetail | null>(null)
const pageRoot = ref<HTMLElement | null>(null)
const returnFocus = ref<HTMLElement | null>(null)
const dangerZone = ref<InstanceType<typeof AdminDangerZone> | null>(null)
const loaded = ref(false), savingStatus = ref<Record<string, boolean>>({})
const pendingDetailId = ref<FeedbackItem['id'] | null>(null)
let hasLoadedOnce = false
let unmounted = false
/** 账号代次：只用于区分“换账号”与“同账号切抽屉”，后者仍应回填已完成请求的行数据。 */
let identityEpoch = 0
/** 抽屉实例代次：关闭/重开同一条反馈也算新实例；回复错误与已读完成只回填原实例。 */
let drawerGeneration = 0
/** 列表/详情/写操作各自作用域；失效时统一作废并自动登记需要恢复的操作。 */
const listScope = createRequestScope()
const detailScope = createRequestScope()
const mutationScope = createRequestScope()
const requestScopes = [listScope, detailScope, mutationScope]
/** 行与详情各一条修订守卫：同一反馈的所有回读/写入共享同一套失效机制。 */
const rowRevisions = createRevisionGuard()
const detailRevisions = createRevisionGuard()
const {
  replyText, sendingReply, replyError, replyTooLong, replyBlank, sendReply, releaseSlot, reset: resetReply,
} = useAdminFeedbackReply({
  canUse: () => requireFeature(Feature.ADMIN_SITE_FEEDBACK),
  isAlive: () => !unmounted,
  activeId: () => selected.value?.id ?? null,
  dialogToken: () => drawerGeneration,
  sendScope: mutationScope,
  refreshThread: async feedbackId => {
    // 发送成功后的详情刷新走独立 key：断网打断时作用域自动登记，恢复后重读
    const token = detailScope.begin('refresh')
    try {
      if (!detailScope.isCurrent('refresh', token)) return null
      return await loadDetail(feedbackId)
    } finally {
      detailScope.settle('refresh', token)
    }
  },
  reconcileRow: feedbackId => reconcileRow(feedbackId),
  errorText: cause => apiErrorLabel(t, te, cause),
})

async function load(): Promise<void> {
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) {
    listScope.invalidate(); listScope.need('list') // 不可用期间的筛选/翻页/刷新恢复后补拉
    loading.value = false
    return
  }
  const token = listScope.begin('list')
  const rowSequenceAtStart = rowRevisions.sequence()
  loading.value = true; error.value = ''
  try {
    const scrollRequest = requestScroll()
    const result = await listSiteFeedback(page.value, reason.value)
    if (!scrollRequest.current() || !listScope.isCurrent('list', token)) return
    if (result.page > 0 && result.items.length === 0 && result.page >= result.totalPages) {
      page.value = Math.max(0, result.totalPages - 1)
      await load()
      return
    }
    const previous = items.value
    // 拉列表期间已有行级结果落地：保留行级新数据，随后对受影响行重新对账。
    const preserved: string[] = []
    items.value = result.items.map(item => {
      if (rowRevisions.advancedSince(item.id, rowSequenceAtStart)) {
        const local = previous.find(entry => entry.id === item.id)
        if (local) { preserved.push(item.id); return local }
      }
      return item
    })
    totalPages.value = result.totalPages; totalItems.value = result.totalItems
    // 列表整体刷新视为每行的最新代次：刷新前发起、刷新后返回的详情/后台回查不得覆盖新行数据
    for (const item of items.value) rowRevisions.claim(item.id)
    for (const id of preserved) void reconcileRow(id)
    scrollRequest.commit()
    loaded.value = true; hasLoadedOnce = true
  } catch (cause) {
    if (listScope.isCurrent('list', token)) error.value = apiErrorLabel(t, te, cause)
  } finally {
    if (listScope.isCurrent('list', token)) loading.value = false
    listScope.settle('list', token)
  }
}
function clearResults() { items.value = []; totalPages.value = 0; totalItems.value = 0; loaded.value = false; error.value = '' }
function reasonChips() {
  return reason.value ? [{ key: 'reason', label: `${t('siteFeedback.filter')}: ${t(`siteFeedback.reasons.${reason.value}`)}` }] : []
}

function applyStatus(id: string, status: SiteFeedbackStatus, options: { claim?: boolean } = {}): void {
  // 写入成功认领行/详情修订作废旧回读；已按代次校验的回读（reconcileStatus）不再重复认领。
  if (options.claim !== false) {
    rowRevisions.claim(id)
    detailRevisions.claim(id)
  }
  const target = items.value.find(entry => entry.id === id)
  if (target) target.status = status
  if (selected.value && selected.value.id === id) selected.value = { ...selected.value, status }
  if (detail.value && detail.value.id === id) detail.value = { ...detail.value, status }
  else if (pendingDetailId.value === id && selected.value?.id === id) void loadDetail(id)
}
async function changeStatus(item: FeedbackItem, next: SiteFeedbackStatus): Promise<void> {
  if (next === item.status || savingStatus.value[item.id] || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  savingStatus.value = { ...savingStatus.value, [item.id]: true }
  error.value = ''
  // 写入失败归属发起时的抽屉实例：A 的失败不得显示在已切到的 B 上（列表级无抽屉时仍显示）
  const drawerToken = drawerGeneration
  const key = `status:${item.id}`
  const token = mutationScope.begin(key)
  try {
    await updateSiteFeedbackStatus(item.id, next)
    if (!mutationScope.isCurrent(key, token)) return
    applyStatus(item.id, next)
    // 写成功后发起权威读：抽屉开着走详情刷新，否则只回填行；初次详情未落地时 applyStatus 已接管。
    if (unmounted) return
    if (selected.value?.id === item.id) {
      if (pendingDetailId.value !== item.id) void loadDetail(item.id, { silent: true })
    } else void reconcileRow(item.id)
  } catch (cause) {
    if (!mutationScope.isCurrent(key, token)) return
    if (isDefiniteStatusRejection(cause)) {
      if (!unmounted && (selected.value === null
          || (selected.value.id === item.id && drawerToken === drawerGeneration))) {
        error.value = apiErrorLabel(t, te, cause)
      }
    } else {
      await reconcileStatus(item, drawerToken, key, token)
    }
  } finally {
    if (mutationScope.isCurrent(key, token)) {
      const rest = { ...savingStatus.value }
      delete rest[item.id]
      savingStatus.value = rest
    }
    mutationScope.settle(key, token)
  }
}
async function reconcileStatus(item: FeedbackItem, drawerToken: number, key: string,
    token: number): Promise<void> {
  const rowToken = rowRevisions.claim(item.id)
  try {
    const result = await getSiteFeedback(item.id)
    if (!mutationScope.isCurrent(key, token)) return
    // 歧义回读只认领行修订：所有会落地详情的写入/回读都会先认领行修订，足以判定新旧。
    if (!rowRevisions.holds(item.id, rowToken)) return
    applyStatus(item.id, result.status, { claim: false })
  } catch {
    if (mutationScope.isCurrent(key, token) && !unmounted && (selected.value === null
        || (selected.value.id === item.id && drawerToken === drawerGeneration))) {
      error.value = t('siteFeedback.statusUnconfirmed')
    }
  }
}

/** 详情是权威：同步列表行的状态/回复数/未读数（列表可能早于详情，作者回复会改变三者）。 */
function applyDetailToRow(detail: FeedbackDetail): void {
  const target = items.value.find(entry => entry.id === detail.id)
  if (!target) return
  target.status = detail.status
  target.replyCount = detail.replyCount
  target.unreadAuthorReplies = detail.unreadAuthorReplies
}

/** 后台回填列表行：不占用详情修订、不回填抽屉，避免作废其他条目的前台加载。 */
async function reconcileRow(id: FeedbackItem['id']): Promise<void> {
  if (unmounted) return
  const token = rowRevisions.claim(id)
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  try {
    const result = await getSiteFeedback(id)
    if (!rowRevisions.holds(id, token)) return
    applyDetailToRow(result)
  } catch { /* best-effort：失败保留旧行数据 */ }
}

/** 加载详情；返回最终展示的 detail，失败或被更新的请求取代时返回 null。 */
async function loadDetail(id: FeedbackItem['id'], options: { silent?: boolean } = {}): Promise<FeedbackDetail | null> {
  if (unmounted) return null
  const token = detailScope.begin('load')
  const rowToken = rowRevisions.claim(id)
  const detailToken = detailRevisions.claim(id)
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) {
    // 不可用时清掉 pendingDetailId 并给 offline 错误，等恢复后由 watch 重试选中详情。
    if (pendingDetailId.value === id && detailRevisions.holds(id, detailToken)) pendingDetailId.value = null
    if (!options.silent && selected.value?.id === id) error.value = t('siteFeedback.offline')
    detailScope.settle('load', token)
    return null
  }
  error.value = ''
  try {
    const result = await getSiteFeedback(id)
    // 详情/行各自只接受未被更新请求、写入或失效作用域取代的结果
    if (!detailScope.isCurrent('load', token) || !detailRevisions.holds(id, detailToken)) return null
    if (rowRevisions.holds(id, rowToken)) applyDetailToRow(result)
    // 详情对象只回填当前打开的抽屉；关闭期间的刷新只同步列表行
    if (selected.value?.id === result.id) detail.value = result
    return result
  } catch (cause) {
    const owned = detailScope.isCurrent('load', token)
      && selected.value?.id === id && detailRevisions.holds(id, detailToken)
    // DELETE 已提交但响应丢失：关闭抽屉并刷新列表，不能留下永久 404 抽屉
    if (normalizeApiError(cause).status === 404 && owned) { closeDetail(); void load() }
    else if (owned && !options.silent) error.value = apiErrorLabel(t, te, cause)
    return null
  } finally {
    if (pendingDetailId.value === id && detailRevisions.holds(id, detailToken)) pendingDetailId.value = null
    detailScope.settle('load', token)
  }
}

function lastAuthorReplyId(detail: FeedbackDetail): string | null {
  return lastAuthorReplyIdOf(detail)
}

/** 已读推进到本次详情里最后一条作者回复；其后的新回复保持未读。 */
async function markRowRead(authoritative: FeedbackDetail): Promise<void> {
  if (unmounted) return
  const lastReplyId = lastAuthorReplyId(authoritative)
  // 以详情响应的权威未读数判定：列表缓存可能早于详情（作者在两步之间发了回复）
  if (authoritative.unreadAuthorReplies <= 0 || lastReplyId === null) return
  const token = detailScope.begin('read')
  // 已读完成归属发起时的抽屉实例：关闭重开同一条后，旧实例不得认领新抽屉的详情代次
  const drawerToken = drawerGeneration
  const identityToken = identityEpoch
  try {
    await markAdminFeedbackRead(authoritative.id, lastReplyId)
    // 换账号：旧账号的已读续体不得回填新账号视图
    if (identityToken !== identityEpoch) return
    // 读位置只推进到 lastReplyId；同抽屉且代次有效才前台刷新，否则只后台回填行。
    if (!unmounted && selected.value?.id === authoritative.id && drawerToken === drawerGeneration
        && detailScope.isCurrent('read', token)) {
      await loadDetail(authoritative.id, { silent: true })
    } else {
      await reconcileRow(authoritative.id)
    }
  } catch {
    // 已读标记 best-effort：失败保留未读角标，下次打开重试；断网期间等作用域恢复补做
  } finally {
    detailScope.settle('read', token)
  }
}

async function openDetail(item: FeedbackItem, event?: Event) {
  drawerGeneration += 1
  resetReply()
  detailScope.reset()
  returnFocus.value = event ? rowOpenTarget(event) : null
  selected.value = item; detail.value = null; deleting.value = false
  dangerZone.value?.reset()
  pendingDetailId.value = item.id
  // 仅在详情成功加载且仍停留在该条时推进已读；GET 失败不清未读
  const loaded = await loadDetail(item.id)
  if (!unmounted && loaded && selected.value?.id === item.id) void markRowRead(loaded)
}
function onRowClick(item: FeedbackItem, event: Event) { if (!isRowControlClick(event)) void openDetail(item, event) }
function closeDetail() {
  if (deleting.value) return
  drawerGeneration += 1
  releaseSlot()
  detailScope.reset()
  if (selected.value) detailRevisions.claim(selected.value.id)
  selected.value = null; detail.value = null; pendingDetailId.value = null
}
/** 恢复后重读选中详情并补做已读（不可用可能打断了 GET、已读推进或发送后刷新）。 */
function recoverSelectedDetail(): void {
  const target = selected.value
  if (!target) return
  void loadDetail(target.id).then(loaded => {
    if (loaded && !unmounted && selected.value?.id === loaded.id) void markRowRead(loaded)
  })
}
async function remove() {
  const target = selected.value
  if (deleting.value || !target || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  deleting.value = true; error.value = ''
  const token = mutationScope.begin('delete')
  try {
    await deleteSiteFeedback(target.id)
    if (!mutationScope.isCurrent('delete', token)) return
    returnFocus.value = pageRoot.value
    deleting.value = false
    closeDetail()
    await load()
  } catch (cause) {
    if (mutationScope.isCurrent('delete', token)) error.value = apiErrorLabel(t, te, cause)
  }
  finally {
    if (mutationScope.isCurrent('delete', token)) deleting.value = false
    mutationScope.settle('delete', token)
  }
}
onMounted(load)
/** 账号替换：作废在途列表/详情/发送，清掉抽屉与草稿，按新管理员重载。 */
function resetForAccount(): void {
  identityEpoch += 1
  drawerGeneration += 1
  resetReply()
  for (const scope of requestScopes) scope.reset()
  savingStatus.value = {}
  deleting.value = false
  pendingDetailId.value = null
  selected.value = null
  detail.value = null
  error.value = ''
  items.value = []
  hasLoadedOnce = false
}
watch([authenticated, subject], ([value]) => {
  resetForAccount()
  if (value) void load()
})
watch(() => availability(Feature.ADMIN_SITE_FEEDBACK).available, available => {
  if (!available) {
    // 列表/详情/写操作/发送可能永不返回：统一作废并自动登记恢复，释放所有控件
    for (const scope of requestScopes) scope.invalidate()
    loading.value = false
    savingStatus.value = {}
    deleting.value = false
    // 在途发送释放输入框；草稿与幂等键保留，恢复后重试同文本复用同一 key
    releaseSlot(true, true)
    if (pendingDetailId.value !== null) {
      detailRevisions.claim(pendingDetailId.value)
      pendingDetailId.value = null
    }
    return
  }
  if (!authenticated.value) return
  const pending = new Set(requestScopes.flatMap(scope => [...scope.takePending()]))
  const mutationPending = [...pending].some(key => key === 'delete' || key === 'send' || key.startsWith('status:'))
  // 初次加载、被打断的分页/筛选、以及结果不明的写操作，都按当前页与筛选补拉
  if (!loading.value && (pending.has('list') || !hasLoadedOnce || mutationPending)) void load()
  // 详情 GET、已读推进、发送后刷新或任何写操作被打断：重读选中详情并补做已读
  if (selected.value && pendingDetailId.value === null
      && (detail.value === null || mutationPending
          || pending.has('load') || pending.has('read') || pending.has('refresh'))) {
    recoverSelectedDetail()
  }
})
onBeforeUnmount(() => {
  unmounted = true
  identityEpoch += 1
  drawerGeneration += 1
  releaseSlot(true, true)
  for (const scope of requestScopes) scope.reset()
  // 作废在途详情：卸载后迟到的详情不得触发已读推进或回填已关闭的抽屉
  if (selected.value) detailRevisions.claim(selected.value.id)
  selected.value = null
  detail.value = null
  pendingDetailId.value = null
})
const { desktop: fill, mode } = useTableFill(pageRoot, 'admin-site-feedback:list')
</script>

<template>
  <section ref="pageRoot" class="feedback-admin admin-page" :data-scroll-mode="mode" :class="{ 'page-fill': mode === 'pane' }" tabindex="-1" :aria-label="$t('siteFeedback.adminTitle')">
    <ShowcaseHero :height-mode="fill ? 'content' : 'showcase'" compact section="admin" :kicker="$t('siteFeedback.adminKicker')" :title="$t('siteFeedback.adminTitle')">
      <template #actions>
        <AppButton size="sm" :disabled="loading" @click="load">{{ $t('siteFeedback.refresh') }}</AppButton>
      </template>
    </ShowcaseHero>
    <AdminFilterBar :chips="reasonChips()" @remove="removeReasonChip">
      <label class="admin-list-field">
        <span>{{ $t('siteFeedback.filter') }}</span>
        <select v-model="reason" class="admin-list-input" data-testid="feedback-reason-filter" @change="filterChanged">
          <option value="">{{ $t('siteFeedback.all') }}</option>
          <option v-for="item in siteFeedbackReasons" :key="item" :value="item">{{ $t(`siteFeedback.reasons.${item}`) }}</option>
        </select>
      </label>
    </AdminFilterBar>
    <div class="admin-list-table-wrap" data-scroll-id="admin-site-feedback:list">
      <p v-if="error && !selected" class="admin-list-status is-error" role="alert">{{ error }}</p>
      <p v-if="loading" class="admin-list-empty" role="status">{{ $t('siteFeedback.loading') }}</p>
      <p v-else-if="loaded && !items.length" class="admin-list-empty">{{ $t('siteFeedback.empty') }}</p>
      <table v-if="items.length" class="admin-list-table">
        <thead><tr><th>{{ $t('siteFeedback.created') }}</th><th>{{ $t('siteFeedback.author') }}</th><th>{{ $t('siteFeedback.filter') }}</th><th>{{ $t('siteFeedback.comment') }}</th><th>{{ $t('siteFeedback.page') }}</th><th>{{ $t('siteFeedback.statusLabel') }}</th></tr></thead>
        <tbody>
          <tr v-for="item in items" :key="item.id" :data-scroll-anchor="item.id" class="is-clickable" :class="{ 'is-active': selected?.id === item.id }" @click="onRowClick(item, $event)">
            <td class="cell-primary"><button type="button" class="admin-list-open" data-testid="feedback-row-open" @click="openDetail(item, $event)">{{ fmtTime(item.createdAt) }}</button></td>
            <td :data-label="$t('siteFeedback.author')">{{ authorLabelOf(t, item) }}</td>
            <td :data-label="$t('siteFeedback.filter')">{{ reasonLabels(t, item.reasonCodes) }}</td>
            <td class="is-wrap" :data-label="$t('siteFeedback.comment')">
              {{ previewText(item.feedbackText) }}
              <span v-if="item.unreadAuthorReplies > 0" class="feedback-unread-chip" data-testid="feedback-unread-chip">{{ item.unreadAuthorReplies }}</span>
              <span v-if="item.replyCount > 0" class="admin-list-muted"> · {{ $t('siteFeedback.replyCount', { count: item.replyCount }) }}</span>
            </td>
            <td :data-label="$t('siteFeedback.page')">{{ item.pageView || '—' }}</td>
            <td class="feedback-status-cell" :data-label="$t('siteFeedback.statusLabel')">
              <SegmentedControl :model-value="item.status" :options="statusOptions(t, siteFeedbackStatuses, !!savingStatus[item.id])" wrap
                :ariaLabel="$t('siteFeedback.statusLabel')" @update:model-value="changeStatus(item, $event)" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="loaded || page > 0" class="admin-list-pagination">
      <span v-if="loaded">{{ page + 1 }} / {{ Math.max(totalPages, 1) }} · {{ totalItems }}</span>
      <span v-else>{{ page + 1 }}</span>
      <div class="admin-list-pagination-controls">
        <AppButton size="sm" :disabled="loading || page === 0" @click="move(-1)">{{ $t('siteFeedback.previous') }}</AppButton>
        <AppButton size="sm" :disabled="!loaded || loading || page + 1 >= totalPages" @click="move(1)">{{ $t('siteFeedback.next') }}</AppButton>
      </div>
    </div>

    <AdminDetailDrawer :open="!!selected" :title="$t('siteFeedback.detail')" :return-focus-to="returnFocus" @close="closeDetail">
      <template v-if="selected">
        <section class="admin-list-section">
          <dl class="admin-list-dl">
            <dt>{{ $t('siteFeedback.created') }}</dt><dd>{{ fmtTime(selected.createdAt) }}</dd>
            <dt>{{ $t('siteFeedback.author') }}</dt><dd>{{ authorLabelOf(t, selected) }}</dd>
            <dt>{{ $t('siteFeedback.page') }}</dt><dd>{{ selected.pageView || '—' }}</dd>
            <dt>{{ $t('siteFeedback.filter') }}</dt><dd>{{ reasonLabels(t, selected.reasonCodes) }}</dd>
          </dl>
        </section>
        <p v-if="!detail && !error" class="admin-list-muted" role="status">{{ $t('siteFeedback.loading') }}</p>
        <template v-if="detail">
          <p class="admin-list-muted" data-testid="feedback-detail-status">{{ $t('siteFeedback.statusLabel') }}: {{ $t('siteFeedback.status.' + detail.status) }}</p>
          <section class="admin-list-section"><h3 class="admin-list-section-title">{{ $t('siteFeedback.comment') }}</h3><pre class="admin-list-pre">{{ detail.feedbackText || '—' }}</pre></section>
          <section v-if="detail.replies.length" class="admin-list-section" data-testid="feedback-thread">
            <h3 class="admin-list-section-title">{{ $t('siteFeedback.threadTitle') }}</h3>
            <ol class="feedback-thread-list">
              <li v-for="reply in detail.replies" :key="reply.id" class="feedback-thread-item" :class="reply.authorRole === 'ADMIN' ? 'is-admin' : 'is-author'">
                <span class="feedback-thread-role">{{ reply.authorRole === 'ADMIN' ? $t('siteFeedback.threadAdminLabel') : authorLabelOf(t, detail) }}</span>
                <pre class="admin-list-pre feedback-thread-body">{{ reply.body }}</pre>
                <time class="admin-list-muted">{{ fmtTime(reply.createdAt) }}</time>
              </li>
            </ol>
          </section>
          <section v-if="detail.hasAuthor" class="admin-list-section" data-testid="feedback-reply-form">
            <h3 class="admin-list-section-title">{{ $t('siteFeedback.replyPrompt') }}</h3>
            <label class="admin-list-field">
              <span>{{ $t('siteFeedback.reply') }}</span>
              <textarea v-model="replyText" rows="3" class="admin-list-input" data-testid="feedback-reply-input"
                :disabled="sendingReply" :placeholder="$t('siteFeedback.replyPlaceholder')" />
            </label>
            <p v-if="replyTooLong" class="admin-list-error" role="alert">{{ $t('siteFeedback.tooLong') }}</p>
            <p v-if="replyError" class="admin-list-error" role="alert">{{ replyError }}</p>
            <AppButton size="sm" data-testid="feedback-reply-send" :disabled="sendingReply || replyBlank || replyTooLong" @click="sendReply">
              {{ $t('siteFeedback.replySend') }}
            </AppButton>
          </section>
          <p v-else class="admin-list-muted" data-testid="feedback-anonymous-hint">{{ $t('siteFeedback.anonymousHint') }}</p>
        </template>
      </template>
      <template #footer>
        <p v-if="error && selected" class="admin-list-error" role="alert">{{ error }}</p>
        <AdminDangerZone
          ref="dangerZone"
          :action-label="$t('siteFeedback.delete')"
          :hint="$t('siteFeedback.deleteHint')"
          :message="$t('siteFeedback.deleteConfirm')"
          :busy="deleting"
          @confirm="remove"
        />
      </template>
    </AdminDetailDrawer>
  </section>
</template>
