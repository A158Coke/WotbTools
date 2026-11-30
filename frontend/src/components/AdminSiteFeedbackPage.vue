<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  siteFeedbackReasons, siteFeedbackStatuses, listSiteFeedback, getSiteFeedback, deleteSiteFeedback,
  updateSiteFeedbackStatus, createAdminFeedbackReply, markAdminFeedbackRead,
  type SiteFeedbackStatus, type SiteFeedbackReason,
} from '../api/site-feedback.js'
import { Feature } from '../app/featureCapabilities.js'
import { useAuth } from '../composables/useAuth.js'
import { useFeatureGate } from '../composables/useFeatureGate.js'
import { apiErrorLabel } from '../utils/display.js'
import { normalizeApiError } from '../utils/http.js'
import { createRevisionGuard } from '../shared/revisionGuard.js'
import { newIdempotencyKey } from '../shared/idempotencyKey.js'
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
const { authenticated, tokenParsed } = useAuth()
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
const replyText = ref(''), sendingReply = ref(false), replyError = ref('')
/** 与契约/后端 UserText.isStorable 一致：按 Unicode 码点计数（emoji 不被算成两个）。 */
const replyTooLong = computed(() => [...replyText.value].length > 4000)
const replyBlank = computed(() => replyText.value.trim() === '')
let hasLoadedOnce = false
let blockedInitialLoad = false
let unmounted = false
let generation = 0
/** 抽屉实例代次：关闭/重开同一条反馈也算新实例；回复错误与已读完成只回填原实例。 */
let drawerGeneration = 0
/** 回复发送代次：切换抽屉即释放发送态，旧请求不得解除新抽屉的发送态。 */
let replySendGeneration = 0
/** 当前草稿的幂等键：同文本重试复用，换文本/成功后重置。 */
let replyAttempt: { text: string; key: string } | null = null
/** 行与详情各一条修订守卫：同一反馈的所有回读/写入共享同一套失效机制。 */
const rowRevisions = createRevisionGuard()
const detailRevisions = createRevisionGuard()

function isDefiniteStatusRejection(cause: unknown): boolean {
  const status = normalizeApiError(cause).status
  return status !== null && status >= 400 && status < 500
}

async function load(): Promise<void> {
  const current = ++generation
  const rowSequenceAtStart = rowRevisions.sequence()
  if (!requireFeature(Feature.ADMIN_SITE_FEEDBACK)) {
    if (!hasLoadedOnce) blockedInitialLoad = true
    loading.value = false
    return
  }
  blockedInitialLoad = false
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
function previewText(value: string | null) {
  const chars = [...(value || '')]
  return chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : (value || '—')
}
function reasonLabels(codes: readonly SiteFeedbackReason[]) {
  return codes.map(code => t(`siteFeedback.reasons.${code}`)).join(', ')
}
function fmtTime(value: string) { return new Date(value).toLocaleString() }
function reasonChips() {
  return reason.value ? [{ key: 'reason', label: `${t('siteFeedback.filter')}: ${t(`siteFeedback.reasons.${reason.value}`)}` }] : []
}

function statusOptions(id: string) {
  return siteFeedbackStatuses.map(value => ({ value, label: t('siteFeedback.status.' + value), disabled: !!savingStatus.value[id] }))
}

function authorLabel(item: { hasAuthor: boolean; authorDisplayName: string | null; authorUsername: string | null }): string {
  if (!item.hasAuthor) return t('siteFeedback.anonymous')
  return item.authorDisplayName || item.authorUsername || t('siteFeedback.anonymous')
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
async function sendReply(): Promise<void> {
  const target = selected.value
  // 空白仅用于判定「是否为空」；提交保留原始文本（含首尾空白/缩进），与契约承诺和渲染一致
  if (!target || replyBlank.value || sendingReply.value || replyTooLong.value
      || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  sendingReply.value = true
  replyError.value = ''
  const replyTargetId = target.id
  // 失败归属发起时的对话框实例：仅比较反馈 ID 会把「关闭后重开同一条」的旧错误放回来
  const dialogToken = drawerGeneration
  const sendToken = ++replySendGeneration
  const text = replyText.value
  // 同一次发送的失败重试复用 key；换草稿内容才换 key。服务端按键幂等。
  const attempt = replyAttempt && replyAttempt.text === text
    ? replyAttempt
    : { text, key: newIdempotencyKey() }
  replyAttempt = attempt
  try {
    await createAdminFeedbackReply(replyTargetId, text, attempt.key)
    if (!unmounted && selected.value?.id === replyTargetId && dialogToken === drawerGeneration
        && sendToken === replySendGeneration) {
      // 只有仍拥有当前抽屉/发送的所有权才清输入框：A 晚到时不得清掉 B 的新草稿
      replyAttempt = null
      replyText.value = ''
      // 幂等回放与首发成功都只回读权威详情：本地 +1 会让丢失 201 后的重试多算一条，
      // 且回读失败时错误计数无法被纠正。
      await loadDetail(replyTargetId)
    } else {
      // 已切走/关闭/重开：不做本地 +1/REPLIED（可能覆盖更新的行数据），也不认领新抽屉的详情代次，
      // 直接回读服务端校准列表行
      await reconcileRow(replyTargetId)
    }
  } catch (cause) {
    // 失败也只在发起它的对话框实例仍有效时显示，避免把 A 的失败写进 B 或重开的 A
    if (!unmounted && selected.value?.id === replyTargetId && dialogToken === drawerGeneration
        && sendToken === replySendGeneration) {
      replyError.value = apiErrorLabel(t, te, cause)
    }
  }
  finally {
    // 只有仍持有发送所有权的请求才能解除发送态（后一次发送可能已开始）
    if (sendToken === replySendGeneration) sendingReply.value = false
  }
}

async function changeStatus(item: FeedbackItem, next: SiteFeedbackStatus): Promise<void> {
  if (next === item.status || savingStatus.value[item.id] || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  savingStatus.value = { ...savingStatus.value, [item.id]: true }
  error.value = ''
  // 写入失败归属发起时的抽屉实例：A 的失败不得显示在已切到的 B 上（列表级无抽屉时仍显示）
  const drawerToken = drawerGeneration
  try {
    await updateSiteFeedbackStatus(item.id, next)
    applyStatus(item.id, next)
    // 写成功后发起权威读：抽屉开着走详情刷新，否则只回填行。
    // 不用客户端发起顺序推断快照新旧——PATCH 提交后的读才是"实际序列化"后的状态。
    // applyStatus 在初次详情仍未落地时已接管一次 loadDetail（pendingDetailId 分支），
    // 这里不能再发第二次：双重认领会丢弃两个成功响应且 winner 静默失败时抽屉永久加载。
    if (unmounted) return
    if (selected.value?.id === item.id) {
      if (pendingDetailId.value !== item.id) void loadDetail(item.id, { silent: true })
    } else void reconcileRow(item.id)
  } catch (cause) {
    if (isDefiniteStatusRejection(cause)) {
      if (!unmounted && (selected.value === null
          || (selected.value.id === item.id && drawerToken === drawerGeneration))) {
        error.value = apiErrorLabel(t, te, cause)
      }
    } else {
      await reconcileStatus(item, drawerToken)
    }
  } finally {
    const rest = { ...savingStatus.value }
    delete rest[item.id]
    savingStatus.value = rest
  }
}
async function reconcileStatus(item: FeedbackItem, drawerToken: number = drawerGeneration): Promise<void> {
  const rowToken = rowRevisions.claim(item.id)
  try {
    const result = await getSiteFeedback(item.id)
    // 歧义回读只认领行修订：详情修订归详情加载所有。若在这里认领详情，
    // 在途的初次详情会被丢弃且无法清理 pendingDetailId，抽屉永久停在加载态。
    // 所有会落地详情的写入/回读（loadDetail/applyStatus/reconcileRow）都会先认领行修订，
    // 因此行守卫足以判定「期间是否有更新的写入或回读落地」。
    if (!rowRevisions.holds(item.id, rowToken)) return
    applyStatus(item.id, result.status, { claim: false })
  } catch {
    if (!unmounted && (selected.value === null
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
  for (let index = detail.replies.length - 1; index >= 0; index -= 1) {
    const reply = detail.replies[index]
    if (reply.authorRole === 'AUTHOR') return reply.id
  }
  return null
}

/** 已读推进到本次详情里最后一条作者回复；其后的新回复保持未读。 */
async function markRowRead(authoritative: FeedbackDetail): Promise<void> {
  if (unmounted) return
  const lastReplyId = lastAuthorReplyId(authoritative)
  // 以详情响应的权威未读数判定：列表缓存可能早于详情（作者在两步之间发了回复）
  if (authoritative.unreadAuthorReplies <= 0 || lastReplyId === null) return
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
  } catch {
    // 已读标记 best-effort：失败保留未读角标，下次打开重试
  }
}

async function openDetail(item: FeedbackItem, event?: Event) {
  drawerGeneration += 1
  replySendGeneration += 1
  sendingReply.value = false
  replyAttempt = null
  returnFocus.value = event ? rowOpenTarget(event) : null
  selected.value = item; detail.value = null; deleting.value = false
  replyText.value = ''; replyError.value = ''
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
  replySendGeneration += 1
  sendingReply.value = false
  replyAttempt = null
  if (selected.value) detailRevisions.claim(selected.value.id)
  selected.value = null; detail.value = null; pendingDetailId.value = null
}
async function remove() {
  const target = selected.value
  if (deleting.value || !target || !requireFeature(Feature.ADMIN_SITE_FEEDBACK)) return
  deleting.value = true; error.value = ''
  try {
    await deleteSiteFeedback(target.id)
    returnFocus.value = pageRoot.value
    deleting.value = false
    closeDetail()
    await load()
  } catch (cause) { error.value = apiErrorLabel(t, te, cause) }
  finally { deleting.value = false }
}
onMounted(load)
/** 账号替换：作废在途列表/详情/发送，清掉抽屉与草稿，按新管理员重载。 */
function resetForAccount(): void {
  generation += 1
  drawerGeneration += 1
  replySendGeneration += 1
  savingStatus.value = {}
  replyText.value = ''
  replyError.value = ''
  sendingReply.value = false
  replyAttempt = null
  pendingDetailId.value = null
  selected.value = null
  detail.value = null
  error.value = ''
  items.value = []
  hasLoadedOnce = false
  blockedInitialLoad = false
}
watch([authenticated, subject], ([value]) => {
  resetForAccount()
  if (value) void load()
})
watch(() => availability(Feature.ADMIN_SITE_FEEDBACK).available, available => {
  if (!available) {
    // 详情 GET 可能永不返回：作废并清 pending，恢复后才能重新发起
    if (pendingDetailId.value !== null) {
      detailRevisions.claim(pendingDetailId.value)
      pendingDetailId.value = null
    }
    return
  }
  if (blockedInitialLoad && !hasLoadedOnce && !loading.value) void load()
  // 恢复后补拉已打开但未加载出详情的抽屉（不可用期间 pending 已被清理）
  else if (selected.value && detail.value === null && pendingDetailId.value === null) {
    void loadDetail(selected.value.id)
  }
})
onBeforeUnmount(() => {
  unmounted = true
  generation++
  drawerGeneration += 1
  replySendGeneration += 1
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
            <td :data-label="$t('siteFeedback.author')">{{ authorLabel(item) }}</td>
            <td :data-label="$t('siteFeedback.filter')">{{ reasonLabels(item.reasonCodes) }}</td>
            <td class="is-wrap" :data-label="$t('siteFeedback.comment')">
              {{ previewText(item.feedbackText) }}
              <span v-if="item.unreadAuthorReplies > 0" class="feedback-unread-chip" data-testid="feedback-unread-chip">{{ item.unreadAuthorReplies }}</span>
              <span v-if="item.replyCount > 0" class="admin-list-muted"> · {{ $t('siteFeedback.replyCount', { count: item.replyCount }) }}</span>
            </td>
            <td :data-label="$t('siteFeedback.page')">{{ item.pageView || '—' }}</td>
            <td class="feedback-status-cell" :data-label="$t('siteFeedback.statusLabel')">
              <SegmentedControl :model-value="item.status" :options="statusOptions(item.id)" wrap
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
            <dt>{{ $t('siteFeedback.author') }}</dt><dd>{{ authorLabel(selected) }}</dd>
            <dt>{{ $t('siteFeedback.page') }}</dt><dd>{{ selected.pageView || '—' }}</dd>
            <dt>{{ $t('siteFeedback.filter') }}</dt><dd>{{ reasonLabels(selected.reasonCodes) }}</dd>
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
                <span class="feedback-thread-role">{{ reply.authorRole === 'ADMIN' ? $t('siteFeedback.threadAdminLabel') : authorLabel(detail) }}</span>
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
