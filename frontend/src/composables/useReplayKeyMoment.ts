import { nextTick, onDeactivated, onScopeDispose, shallowRef, watch } from 'vue'
import { getScrollRoot, scrollRootTo } from '../shared/scrollRoot.js'
import type { useReplayWorkspace } from './useReplayWorkspace.js'
import type { ReplayKeyMomentReceipt, ReplayKeyMomentRequest } from '../replay-local/playback/replayKeyMoment.js'
import type { DataViewMode } from '../types/workspace.js'

type Workspace = ReturnType<typeof useReplayWorkspace>

interface BatchOrigin {
  file: File
  mode: DataViewMode
  scrollTop: number
}

export function useReplayKeyMoment(
  workspace: Workspace,
  openPlayback: () => void,
  returnToData: () => void,
  restoreFocus: (sourceId: string | null) => void,
) {
  const { files, batchRevision, selectionRevision } = workspace.replay.session
  const { activeWorkspaceTab, currentSourceId, currentTargetFile } = workspace
  const request = shallowRef<ReplayKeyMomentRequest | null>(null)
  const result = shallowRef<ReplayKeyMomentReceipt | null>(null)
  const origin = shallowRef<BatchOrigin | null>(null)
  let requestId = 0

  function resetSeek() {
    request.value = null
    result.value = null
  }

  function endVisit() {
    const saved = origin.value
    origin.value = null
    resetSeek()
    return saved
  }

  function sourceFor(file: File): string | null {
    const index = files.value.indexOf(file)
    return index >= 0 ? `r${index}` : null
  }

  function isCurrent(candidate: ReplayKeyMomentRequest) {
    return activeWorkspaceTab.value === 'playback'
      && selectionRevision.value === candidate.selectionRevision
      && currentSourceId.value === candidate.sourceId
      && currentTargetFile.value === candidate.file
  }

  function open({ sourceId, accountId }: { sourceId: string; accountId: number | null }) {
    const cap = activeWorkspaceTab.value
    if (cap !== 'data' && !(cap === 'playback' && origin.value)) return
    if (!workspace.parsedBattles.value.some(row => row.sourceId === sourceId)) return
    const mode = origin.value?.mode ?? workspace.dataViewMode.value
    const scrollTop = origin.value?.scrollTop ?? getScrollRoot()?.scrollTop ?? window.scrollY
    workspace.selectBattle(sourceId)
    const file = currentTargetFile.value
    if (!file || currentSourceId.value !== sourceId) return
    origin.value = { file, mode, scrollTop }
    result.value = null
    request.value = { id: ++requestId, file, sourceId, selectionRevision: selectionRevision.value, accountId, kind: 'death' }
    openPlayback()
  }

  function accept(receipt: ReplayKeyMomentReceipt) {
    if (receipt.request !== request.value || !isCurrent(receipt.request)) return
    result.value = receipt
    if (receipt.status !== 'error') request.value = null
  }

  function fromStart() {
    const receipt = result.value
    if (!receipt || !isCurrent(receipt.request)) return
    result.value = null
    request.value = { ...receipt.request, id: ++requestId, kind: 'start' }
  }

  function returnToBatch() {
    if (origin.value) returnToData()
  }

  watch([selectionRevision, currentTargetFile], resetSeek, { flush: 'sync' })
  watch(batchRevision, endVisit, { flush: 'sync' })
  watch(activeWorkspaceTab, capability => {
    if (capability !== 'playback') resetSeek()
    if (capability !== 'data') return
    const saved = endVisit()
    if (!saved) return
    workspace.setDataViewMode(saved.mode)
    const batch = batchRevision.value
    const visit = requestId
    void nextTick(() => {
      if (activeWorkspaceTab.value !== 'data' || batchRevision.value !== batch || requestId !== visit) return
      if (!scrollRootTo(saved.scrollTop)) window.scrollTo({ top: saved.scrollTop, behavior: 'instant' })
      restoreFocus(sourceFor(saved.file))
    })
  }, { flush: 'sync' })

  function leaveWorkspace() {
    requestId++
    const saved = endVisit()
    if (saved) workspace.setDataViewMode(saved.mode)
  }

  onDeactivated(leaveWorkspace)
  onScopeDispose(leaveWorkspace)

  return { origin, request, result, open, accept, fromStart, returnToBatch }
}
