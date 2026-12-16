import { onUnmounted, toRaw } from 'vue'
import { batch } from '../testing/scenarios/batch-parse.js'
import { recordUsage } from './useUsageTelemetry.js'
import { isOfficialDemo } from '../replay-local/demo.js'
import type { Composer } from 'vue-i18n'
import { parseReplayFiles, ReplayEngineUnavailableError } from '../replay-local/parseReplays.js'
import { analyzeReplayBatch } from '../replay-local/analyzeReplays.js'
import { loadTankopedia, markDraws, NoValidReplaysError, type ProcessedDataset, type Tankopedia } from '../replay-local/compute/index.js'
import { downloadBlob } from '../utils/exportReplayPng.js'
import type { TeamNamesInput } from '../replay-local/export/index.js'
import type { ParsedReplayFile } from '../replay-local/parseWorkerProtocol.js'
import type { ReplayResult } from '../types/replay.js'
import type { ReplayAnalysisFailure } from '../types/workspace.js'
import type { useReplaySession } from './useReplaySession.js'

type I18nContext = Pick<Composer, 't'>
type ReplaySession = ReturnType<typeof useReplaySession>

export type AnalyzeResult =
  | { completed: true }
  | { completed: false; reason: 'EMPTY_SELECTION' | 'ALREADY_ACTIVE' | 'SUPERSEDED' | 'ENGINE_UNAVAILABLE' }

function failureOf(error: unknown): ReplayAnalysisFailure {
  if (error instanceof ReplayEngineUnavailableError) return 'ENGINE_UNAVAILABLE'
  if (error instanceof NoValidReplaysError) return 'NO_VALID_REPLAYS'
  return 'UNKNOWN'
}

export function useLocalReplayAnalysis(session: ReplaySession, { t }: I18nContext) {
  const { files, selectionRevision, loading, error, resp, analysis, analysisActive, replaceSelection, commitReadyResult } = session

  let inFlight: AbortController | null = null
  const parsedByFile = new WeakMap<File, ParsedReplayFile>()
  let lastTankopedia: Tankopedia | null = null
  let lastDataset: { dataset: ProcessedDataset; tankopedia: Tankopedia } | null = null
  let committedFiles: File[] = []

  function abortInFlight() {
    inFlight?.abort()
    inFlight = null
  }

  function resetAnalysis(): void {
    abortInFlight()
    lastDataset = null
  }

  function updateFiles(next: File[]): void {
    resetAnalysis()
    replaceSelection(next)
  }

  function updateDemoFile(file: File): void {
    if (!isOfficialDemo(file)) throw new Error('Unverified official replay')
    resetAnalysis()
    session.replaceDemoSelection(file)
  }

  async function analyze(): Promise<AnalyzeResult> {
    if (!files.value.length) {
      error.value = t('replay.no_files')
      return { completed: false, reason: 'EMPTY_SELECTION' }
    }
    if (analysisActive.value) return { completed: false, reason: 'ALREADY_ACTIVE' }
    for (const file of files.value.map(item => toRaw(item))) {
      if (!parsedByFile.get(file)?.result) parsedByFile.delete(file)
    }
    return run(false)
  }

  async function changeFiles(next: File[]): Promise<AnalyzeResult> {
    abortInFlight()
    const moved = files.value.some((file, index) => toRaw(file) !== toRaw(next[index]))
    session.changeSelection(next)
    if (moved && resp.value && files.value.some(file => !parsedByFile.has(toRaw(file)))) realignResult()
    return run(!!resp.value)
  }

  function parsedPrefix(selection: File[]): File[] {
    const firstMissing = selection.findIndex(file => !parsedByFile.has(file))
    return firstMissing < 0 ? selection : selection.slice(0, firstMissing)
  }

  function commitResult(selection: File[], tankopedia: Tankopedia): void {
    const { dataset, preview } = analyzeReplayBatch(selection.map(file => parsedByFile.get(file) as ParsedReplayFile), tankopedia)
    committedFiles = selection
    lastDataset = { dataset, tankopedia }
    commitReadyResult(markDraws(preview, dataset) as unknown as ReplayResult)
  }

  function realignResult(): void {
    const parsed = parsedPrefix(files.value.map(file => toRaw(file)))
    try {
      if (!lastTankopedia) throw new NoValidReplaysError()
      commitResult(parsed, lastTankopedia)
    } catch {
      resp.value = null
    }
  }

  async function run(keepResult: boolean): Promise<AnalyzeResult> {
    const revision = selectionRevision.value
    const selection = files.value.map(file => toRaw(file))
    const missing = selection.filter(file => !parsedByFile.has(file))
    const controller = new AbortController()
    const operations = missing.map(() => {
      let id: string | undefined
      try { id = crypto.randomUUID() } catch { /* Unsupported telemetry cannot break parsing. */ }
      return { id, settled: false }
    })
    const settle = (index: number, outcome: 'success' | 'failure' | 'cancelled',
      errorCode?: 'PARSE_FAILED' | 'RESOURCE_UNAVAILABLE' | 'UNKNOWN') => {
      const operation = operations[index]
      if (!operation || operation.settled) return
      operation.settled = true
      if (!operation.id) return
      recordUsage({ event: 'replay_parse', feature: 'replay_parse', operation_id: operation.id, outcome,
        ...(errorCode ? { error_code: errorCode, error_id: operation.id } : {}) })
    }
    operations.forEach(operation => {
      if (operation.id) recordUsage({ event: 'replay_parse', feature: 'replay_parse',
        operation_id: operation.id, outcome: 'start' })
    })
    controller.signal.addEventListener('abort', () => operations.forEach((_, index) => settle(index, 'cancelled')), { once: true })
    inFlight = controller
    error.value = ''
    if (!keepResult) {
      loading.value = true
      resp.value = null
    }
    analysis.value = { phase: 'parsing', done: 0, total: missing.length, failure: null }
    const stale = () => controller.signal.aborted || selectionRevision.value !== revision
    let observer: Awaited<ReturnType<NonNullable<typeof batch>['start']>> | undefined
    let committed: ProcessedDataset | null = null

    try {
      if (import.meta.env.MODE === 'windows-testing' && batch) observer = await batch.start(selection, parsedByFile)
      if (stale()) return { completed: false, reason: 'SUPERSEDED' }
      let tankopedia = lastTankopedia
      if (missing.length || !tankopedia) {
        // A failed dependency must stop just this parser without turning the primary error into SUPERSEDED.
        const parser = new AbortController()
        const abortParser = () => parser.abort()
        controller.signal.addEventListener('abort', abortParser, { once: true })
        const parsing = missing.length ? parseReplayFiles(missing, {
          signal: parser.signal, observer,
          onFile: (index, file) => {
            if (parser.signal.aborted || stale()) return
            parsedByFile.set(missing[index], file)
            settle(index, file.result ? 'success' : 'failure', file.result ? undefined : 'PARSE_FAILED')
          },
          onProgress: (done, total) => {
            if (!parser.signal.aborted && !stale()) analysis.value = { phase: 'parsing', done, total, failure: null }
          },
        }) : Promise.resolve([])
        let parsed: ParsedReplayFile[], loaded: Tankopedia
        try {
          const at = observer ? performance.now() : 0
          const dependency = loadTankopedia()
          if (observer) void dependency.then(() => observer?.dependency(performance.now() - at), () => {})
          ;[parsed, loaded] = await Promise.all([parsing, dependency])
        } catch (error) {
          parser.abort()
          await parsing.catch(() => {})
          throw error
        } finally {
          controller.signal.removeEventListener('abort', abortParser)
        }
        if (stale()) return { completed: false, reason: 'SUPERSEDED' }
        parsed.forEach((file, index) => parsedByFile.set(missing[index], file))
        tankopedia = loaded
        lastTankopedia = loaded
        parsed.forEach((file, index) => settle(index, file.result ? 'success' : 'failure', file.result ? undefined : 'PARSE_FAILED'))
      }
      commitResult(selection, tankopedia)
      committed = lastDataset?.dataset ?? null
      analysis.value = { phase: 'ready', done: selection.length, total: selection.length, failure: null }
      return { completed: true }
    } catch (e) {
      if (stale()) return { completed: false, reason: 'SUPERSEDED' }
      const failure = failureOf(e)
      operations.forEach((_, index) => settle(index, 'failure', failure === 'ENGINE_UNAVAILABLE' ? 'RESOURCE_UNAVAILABLE' : 'UNKNOWN'))
      if (failure === 'UNKNOWN') console.error('[replay-local] analysis failed', e)
      if (keepResult && failure === 'ENGINE_UNAVAILABLE') {
        const retained = parsedPrefix(selection)
        session.changeSelection(retained)
        if (retained.length !== committedFiles.length || retained.some((file, index) => file !== committedFiles[index])) realignResult()
        if (resp.value) {
          error.value = t('replay.analysis.engine_unavailable')
          analysis.value = { phase: 'ready', done: 0, total: 0, failure: null }
          return { completed: false, reason: 'ENGINE_UNAVAILABLE' }
        }
      }
      resp.value = null
      analysis.value = { phase: 'failed', done: analysis.value.done, total: selection.length, failure }
      return failure === 'ENGINE_UNAVAILABLE' ? { completed: false, reason: 'ENGINE_UNAVAILABLE' } : { completed: true }
    } finally {
      observer?.complete(analysis.value, committed, stale())
      if (inFlight === controller) inFlight = null
      if (selectionRevision.value === revision) loading.value = false
    }
  }

  function cancel(): void {
    if (!analysisActive.value) return
    abortInFlight()
    loading.value = false
    analysis.value = { ...analysis.value, phase: 'cancelled' }
  }

  async function exportExcel(mode: 'aggregate' | 'each', teamNames?: TeamNamesInput): Promise<void> {
    if (!lastDataset) throw new Error('no analysis result to export')
    const { dataset, tankopedia } = lastDataset
    const { exportAggregateXlsx, exportEachZip } = await import('../replay-local/export/index.js')
    const options = { teamNames }
    const file = mode === 'each'
      ? await exportEachZip(dataset, tankopedia, options)
      : await exportAggregateXlsx(dataset, tankopedia, options)
    await downloadBlob(file.blob, file.filename)
  }

  onUnmounted(abortInFlight)

  return {
    updateFiles,
    changeFiles,
    updateDemoFile,
    analyze,
    cancel,
    exportExcel,
  }
}
