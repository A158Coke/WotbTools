<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  siteFeedbackReasons, siteFeedbackStatuses, listSiteFeedback, getSiteFeedback, deleteSiteFeedback,
  updateSiteFeedbackStatus, markAdminFeedbackRead,
  type SiteFeedbackStatus, type SiteFeedbackReason,
} from '../api/site-feedback.js'
import { Feature } from '../app/featureCapabilities.js'
import { useAuthIdentity } from '../composables/useAuth.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { apiErrorLabel } from '../utils/display.js'
import { createRevisionGuard } from '../shared/revisionGuard.js'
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

type FeedbackPage = Awaited<ReturnType<typeof listSiteFeedback>>
type FeedbackItem = FeedbackPage['items'][number]
type FeedbackDetail = Awaited<ReturnType<typeof getSiteFeedback>>

const { t, te } = useI18n()
const { authenticated, tokenParsed } = useAuthIdentity()
/** 账号主体：管理员 A→B 时 ViewHost 保持组件挂载，必须重置抽屉/发送状态。 */
const subject = computed(() => tokenParsed.value?.sub ?? null)
const { requireFeature, availability } = useFeatureGate()
const items = ref<FeedbackItem[]>([]), page = ref(0), totalPages = ref(0), totalItems = ref(0), reason = ref<SiteFeedbackReason | ''>('')
const loading = ref(false), error = ref(''), deleting = ref(false)
const selected = ref<FeedbackItem | null>(null), detail = ref<FeedbackDetail | null>(null)
const pageRoot = ref<HTMLElement | null>(null)
const returnFocus = ref<HTMLElement | null>(null)
const dangerZone = ref<InstanceType<typeof AdminDangerZone> | null>(null)
const loaded = ref(false), savingStatus = ref<Record<string, boolean>>({})
const pendingDetailId = ref<FeedbackItem['id'] | null>(null)
const {
  replyText, sendingReply, replyError, replyTooLong, replyBlank, sendReply, releaseSlot, reset: resetReply,
} = useAdminFeedbackReply({
  canUse: () => requireFeature(Feature.ADMIN_SITE_FEEDBACK),
  isAlive: () => !unmounted,
  activeId: () => selected.value?.id ?? null,
  dialogToken: () => drawerGeneration,
  refreshThread: async feedbackId => {
    // 发送成功后的详情刷新不走 pendingDetailId：标记后断网打断也能在恢复时重读
    detailRefreshPending = true
    const loaded = await loadDetail(feedbackId)
    if (requireFeature(Feature.ADMIN_SITE_FEEDBACK)) detailRefreshPending = false
    return loaded
  },
  reconcileRow: feedbackId => reconcileRow(feedbackId),
  errorText: cause => apiErrorLabel(t, te, cause),
})
let hasLoadedOnce = false
let unmounted = false
let generation = 0
/** 抽屉实例代次：关闭/重开同一条反馈也算新实例；回复错误与已读完成只回填原实例。 */
let drawerGeneration = 0
/** 状态/删除操作的账号代次：切账号或转不可用时作废在途续体。 */
let statusEpoch = 0
let deleteEpoch = 0
/** 行与详情各一条修订守卫：同一反馈的所有回读/写入共享同一套失效机制。 */
const rowRevisions = createRevisionGuard()
const detailRevisions = createRevisionGuard()
/** 列表请求被不可用边沿作废：恢复后按当前页/筛选补拉一次。 */
let listResumePending = false
/** 已读推进在途时被不可用边沿打断：恢复后重读当前详情并补做已读。 */
let detailRecoveryPending = false
/** 发送成功后的详情刷新在途/被打断：恢复后重读，避免已接受回复一直不显示。 */
let detailRefreshPending = false

async function load(): Promise<void> {
  const current = ++generation
  const rowSequenceAtStart = rowRevisions.sequence()
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) {
    loading.value = false
    return
  }
  listResumePending = false
  loading.value = true; error.value = ''
  try {
    const result = await listSiteFeedback(page.value, reason.value)
    if (current !== generation) return
    if (result.page > 0 && result.items.length === 0 && result.page >= result.totalPages) {
      page.value = Math.max(0, result.totalPages - 1)
      await load()
      return
    }
    const previous = items.value
    // 拉列表期间已有行级结果落地（打开详情/回复/后台回查）：保留行级新数据，旧列表不得覆盖，
    // 随后对受影响行重新对账（服务端最新状态）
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
    loaded.value = true; hasLoadedOnce = true
  } catch (cause) { if (current === generation) error.value = apiErrorLabel(t, te, cause) }
  finally { if (current === generation) loading.value = false }
}
function clearResults() { items.value = []; totalPages.value = 0; totalItems.value = 0; loaded.value = false; error.value = '' }
function filterChanged() { page.value = 0; clearResults(); void load() }
function removeReasonChip() { reason.value = ''; filterChanged() }
function move(delta: number) { page.value += delta; clearResults(); void load() }
function reasonChips() {
  return reason.value ? [{ key: 'reason', label: `${t('siteFeedback.filter')}: ${t(`siteFeedback.reasons.${reason.value}`)}` }] : []
}

function applyStatus(id: string, status: SiteFeedbackStatus, options: { claim?: boolean } = {}): void {
  // 写入成功：认领该条目的行/详情修订，作废所有在途旧回读。
  // 已按请求代次校验过的回读（reconcileStatus）不再重复认领。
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
  const epoch = statusEpoch
  try {
    await updateSiteFeedbackStatus(item.id, next)
    if (epoch !== statusEpoch) return
    applyStatus(item.id, next)
    // 写成功后发起权威读：抽屉开着走详情刷新，否则只回填行；不按客户端发起顺序推断快照新旧。
    // applyStatus 在初次详情未落地时已接管一次 loadDetail（pendingDetailId），这里不能再发第二次。
    if (unmounted) return
    if (selected.value?.id === item.id) {
      if (pendingDetailId.value !== item.id) void loadDetail(item.id, { silent: true })
    } else void reconcileRow(item.id)
  } catch (cause) {
    if (epoch !== statusEpoch) return
    if (isDefiniteStatusRejection(cause)) {
      if (!unmounted && (selected.value === null
          || (selected.value.id === item.id && drawerToken === drawerGeneration))) {
        error.value = apiErrorLabel(t, te, cause)
      }
    } else {
      await reconcileStatus(item, drawerToken, epoch)
    }
  } finally {
    if (epoch === statusEpoch) {
      const rest = { ...savingStatus.value }
      delete rest[item.id]
      savingStatus.value = rest
    }
  }
}
async function reconcileStatus(item: FeedbackItem, drawerToken: number = drawerGeneration,
    epoch: number = statusEpoch): Promise<void> {
  const rowToken = rowRevisions.claim(item.id)
  try {
    const result = await getSiteFeedback(item.id)
    if (epoch !== statusEpoch) return
    // 歧义回读只认领行修订：详情修订归详情加载所有。若在这里认领详情，
    // 在途的初次详情会被丢弃且无法清理 pendingDetailId，抽屉永久停在加载态。
    // 所有会落地详情的写入/回读（loadDetail/applyStatus/reconcileRow）都会先认领行修订，
    // 因此行守卫足以判定「期间是否有更新的写入或回读落地」。
    if (!rowRevisions.holds(item.id, rowToken)) return
    applyStatus(item.id, result.status, { claim: false })
  } catch {
    if (epoch === statusEpoch && !unmounted && (selected.value === null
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
  const rowToken = rowRevisions.claim(id)
  const detailToken = detailRevisions.claim(id)
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) {
    // 不可用时不得留下 pendingDetailId（openDetail 已置位），否则抽屉永久停在加载态；
    // 给出 offline 错误，等可用性恢复后由 watch 重试选中详情。
    if (pendingDetailId.value === id && detailRevisions.holds(id, detailToken)) pendingDetailId.value = null
    if (!options.silent && selected.value?.id === id) error.value = t('siteFeedback.offline')
    return null
  }
  error.value = ''
  try {
    const result = await getSiteFeedback(id)
    // 详情/行各自只接受未被更新请求或写入取代的结果
    if (!detailRevisions.holds(id, detailToken)) return null
    if (rowRevisions.holds(id, rowToken)) applyDetailToRow(result)
    // 详情对象只回填当前打开的抽屉；关闭期间的刷新只同步列表行
    if (selected.value?.id === result.id) detail.value = result
    return result
  } catch (cause) {
    if (!options.silent && selected.value?.id === id && detailRevisions.holds(id, detailToken)) error.value = apiErrorLabel(t, te, cause)
    return null
  } finally {
    if (pendingDetailId.value === id && detailRevisions.holds(id, detailToken)) pendingDetailId.value = null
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
  // 已读推进可能悬挂在 POST/回读上：不可用边沿保留此标记，恢复后重读详情补做
  detailRecoveryPending = true
  // 已读完成归属发起时的抽屉实例：关闭重开同一条后，旧实例不得认领新抽屉的详情代次
  const drawerToken = drawerGeneration
  try {
    await markAdminFeedbackRead(authoritative.id, lastReplyId)
    // 读位置只推进到 lastReplyId：POST 期间新到的作者回复仍服务端未读。
    // 仍是同一个抽屉实例：走共代次守卫的前台刷新，完整应用权威 status/replyCount/unread。
    // 已关闭/切走/重开：只后台回填列表行，绝不能抢占/作废其他入口的前台加载代次。
    if (!unmounted && selected.value?.id === authoritative.id && drawerToken === drawerGeneration) {
      await loadDetail(authoritative.id, { silent: true })
    } else {
      await reconcileRow(authoritative.id)
    }
    if (requireFeature(Feature.ADMIN_SITE_FEEDBACK)) detailRecoveryPending = false
  } catch {
    // 已读标记 best-effort：失败保留未读角标，下次打开重试；断网期间则等恢复补做
    if (requireFeature(Feature.ADMIN_SITE_FEEDBACK)) detailRecoveryPending = false
  }
}

async function openDetail(item: FeedbackItem, event?: Event) {
  drawerGeneration += 1
  resetReply()
  detailRecoveryPending = false
  detailRefreshPending = false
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
  detailRecoveryPending = false
  detailRefreshPending = false
  if (selected.value) detailRevisions.claim(selected.value.id)
  selected.value = null; detail.value = null; pendingDetailId.value = null
}
/** 恢复后重读选中详情并补做已读（不可用可能打断了 GET 或已读推进）。 */
function recoverSelectedDetail(): void {
  const target = selected.value
  if (!target) return
  detailRecoveryPending = false
  detailRefreshPending = false
  void loadDetail(target.id).then(loaded => {
    if (loaded && !unmounted && selected.value?.id === loaded.id) void markRowRead(loaded)
  })
}
async function remove() {
  const target = selected.value
  if (deleting.value || !target || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  deleting.value = true; error.value = ''
  const epoch = deleteEpoch
  try {
    await deleteSiteFeedback(target.id)
    if (epoch !== deleteEpoch) return
    returnFocus.value = pageRoot.value
    deleting.value = false
    closeDetail()
    await load()
  } catch (cause) {
    if (epoch === deleteEpoch) error.value = apiErrorLabel(t, te, cause)
  }
  finally { if (epoch === deleteEpoch) deleting.value = false }
}
onMounted(load)
/** 账号替换：作废在途列表/详情/发送，清掉抽屉与草稿，按新管理员重载。 */
function resetForAccount(): void {
  generation += 1
  drawerGeneration += 1
  resetReply()
  statusEpoch += 1
  deleteEpoch += 1
  listResumePending = false
  detailRecoveryPending = false
  detailRefreshPending = false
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
    // 列表 GET/写操作可能永不返回：作废在途续体并释放控件，恢复后才能重新发起
    generation += 1
    if (loading.value) listResumePending = true
    loading.value = false
    statusEpoch += 1
    deleteEpoch += 1
    savingStatus.value = {}
    deleting.value = false
    // 作废在途发送并释放输入框；草稿与幂等键保留，恢复后重试同文本复用同一 key
    releaseSlot(true)
    if (pendingDetailId.value !== null) {
      detailRevisions.claim(pendingDetailId.value)
      pendingDetailId.value = null
    }
    return
  }
  // 初次加载或被作废的分页/筛选请求都按当前页与筛选补拉一次
  if (!loading.value && (listResumePending || !hasLoadedOnce)) {
    listResumePending = false
    void load()
  }
  // 恢复后补拉未加载出的详情，或重读被打断的已读推进
  if (selected.value && pendingDetailId.value === null
      && (detail.value === null || detailRecoveryPending || detailRefreshPending)) recoverSelectedDetail()
})
onBeforeUnmount(() => {
  unmounted = true
  generation++
  drawerGeneration += 1
  releaseSlot(true)
  statusEpoch += 1
  deleteEpoch += 1
  listResumePending = false
  detailRecoveryPending = false
  detailRefreshPending = false
  // 作废在途详情：卸载后迟到的详情不得触发已读推进或回填已关闭的抽屉
  if (selected.value) detailRevisions.claim(selected.value.id)
  selected.value = null
  detail.value = null
  pendingDetailId.value = null
})
</script>

<template>
  <section ref="pageRoot" class="feedback-admin admin-page" tabindex="-1" :aria-label="$t('siteFeedback.adminTitle')">
    <ShowcaseHero compact section="admin" :kicker="$t('siteFeedback.adminKicker')" :title="$t('siteFeedback.adminTitle')">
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
    <p v-if="error && !selected" class="admin-list-status is-error" role="alert">{{ error }}</p>
    <p v-if="loading" class="admin-list-empty" role="status">{{ $t('siteFeedback.loading') }}</p>
    <p v-else-if="loaded && !items.length" class="admin-list-empty">{{ $t('siteFeedback.empty') }}</p>
    <div v-if="items.length" class="admin-list-table-wrap">
      <table class="admin-list-table">
        <thead><tr><th>{{ $t('siteFeedback.created') }}</th><th>{{ $t('siteFeedback.author') }}</th><th>{{ $t('siteFeedback.filter') }}</th><th>{{ $t('siteFeedback.comment') }}</th><th>{{ $t('siteFeedback.page') }}</th><th>{{ $t('siteFeedback.statusLabel') }}</th></tr></thead>
        <tbody>
          <tr v-for="item in items" :key="item.id" class="is-clickable" :class="{ 'is-active': selected?.id === item.id }" @click="onRowClick(item, $event)">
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
