import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, effectScope, watch } from 'vue'
import { useReplayWorkspace } from './useReplayWorkspace.js'
import { useReplaySession } from './useReplaySession.js'

const holder = vi.hoisted(() => ({ state: null }))
const parser = vi.hoisted(() => ({ raw: vi.fn(), project: vi.fn() }))
vi.mock('../scene/replaySource.js', () => ({ loadFromLocalFile: parser.raw, playbackParserDiagnostics: () => ({workerRequests: 0, cachedJsonEntries: 0}) }))
vi.mock('../replay-local/playback/index.js', () => ({ parseLocalPlayback: parser.project }))

vi.mock('./useReplay.js', () => ({
  useReplay: () => holder.state,
  chooseInitialResultTab: (result) => {
    if (result?.leagueMode === true) return 'aggregate'
    if (Array.isArray(result?.aggregate) && result.aggregate.length > 0) return 'aggregate'
    if (Array.isArray(result?.battles) && result.battles.length > 0) return 'b0'
    return 'aggregate'
  },
}))

function newReplay() {
  const session = useReplaySession()
  return {
    ...session,
    session,
    updateFiles: vi.fn(),
    analyze: vi.fn(),
  }
}

function makeFiles(n) {
  return Array.from({ length: n }, (_, i) => new File(['x'], `f${i}.wotbreplay`))
}

function battle(sourceId, mapName = 'Lagoon') {
  return { sourceId, mapName, players: [] }
}

describe('useReplayWorkspace', () => {
  it('withdraws canonical while reading without dispatching a stale projection', async () => {
    const ws = useReplayWorkspace()
    const [a,b] = makeFiles(2)
    holder.state.session.replaceSelection([a])
    const read = Promise.withResolvers()
    const arrayBuffer = vi.spyOn(a, 'arrayBuffer').mockReturnValueOnce(read.promise)
    const discarded = expect(ws.playbackSession.loadCanonical(a)).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(arrayBuffer).toHaveBeenCalledOnce())
    holder.state.session.replaceSelection([b])
    read.resolve(new ArrayBuffer(1))
    await discarded
    expect(parser.project).not.toHaveBeenCalled()
  })

  it('does not launch canonical when the file changes as soon as scene becomes ready', async () => {
    const ws = useReplayWorkspace()
    const [a, b] = makeFiles(2)
    holder.state.session.replaceSelection([a])
    const state = ws.playbackSession.getState(a)
    const stop = watch(() => state.sceneState, readiness => {
      if (readiness === 'ready') holder.state.session.replaceSelection([b])
    }, { flush: 'sync' })
    try {
      await expect(ws.playbackSession.loadScene(a)).rejects.toMatchObject({name:'AbortError'})
      expect(parser.project).not.toHaveBeenCalled()
      expect(state).toMatchObject({sceneState:'idle', scenePlayback:null, canonicalState:'idle'})
      expect(ws.playbackSession.diagnostics()).toMatchObject({heavyEntries:0, scenePending:0, canonicalPending:0, canonicalWorkerRequests:0})
    } finally { stop() }
  })

  it('isolates the new A from late digest and failure of A1 after A → B → A', async () => {
    const ws = useReplayWorkspace()
    const [a,b] = makeFiles(2)
    holder.state.session.replaceSelection([a])
    let staleDigest
    const stale = Promise.withResolvers()
    parser.raw.mockImplementationOnce((_file, _signal, _observer, onDigest) => {
      staleDigest = onDigest
      return stale.promise
    })
    const discarded = expect(ws.playbackSession.loadScene(a)).rejects.toBeTruthy()
    await vi.waitFor(() => expect(staleDigest).toBeTypeOf('function'))
    holder.state.session.replaceSelection([b])
    holder.state.session.replaceSelection([a])
    parser.raw.mockImplementationOnce(async (_file, _signal, _observer, onDigest) => {
      onDigest('new A')
      return {vehicles: []}
    })
    const scene = await ws.playbackSession.loadScene(a)
    staleDigest('stale A')
    stale.reject(Error('late A'))
    await discarded
    expect(ws.playbackSession.getState(a)).toMatchObject({replayDigest: 'new A', scenePlayback: scene, sceneError: null, sceneState: 'ready'})
    await ws.playbackSession.loadCanonical(a)
  })

  it('keeps the active file hot across panes, releases completed entries on selection, clear and disposal', async () => {
    const scope = effectScope()
    const ws = scope.run(() => useReplayWorkspace())
    const files = makeFiles(16)
    holder.state.session.replaceSelection(files)
    holder.state.session.commitReadyResult({battles: files.map((_,i) => battle('r' + i))})
    const states = files.map(file => ws.playbackSession.getState(file))
    for (const index of [...files.keys(), 0]) {
      ws.selectBattle('r' + index)
      const file = files[index]
      await ws.playbackSession.loadScene(file)
      await ws.playbackSession.loadCanonical(file)
      expect(states.filter(s => s.scenePlayback || s.canonical)).toEqual([states[index]])
      expect(ws.playbackSession.getState(file)).toBe(states[index])
      expect(ws.replayBatch.value).toHaveLength(16)
    }
    expect(parser.raw).toHaveBeenCalledTimes(17)
    holder.state.session.replaceSelection([])
    expect(states.every(s => !s.scenePlayback && !s.canonical)).toBe(true)
    holder.state.session.replaceSelection([files[0]])
    await ws.playbackSession.loadScene(files[0])
    await ws.playbackSession.loadCanonical(files[0])
    scope.stop()
    expect(states[0]).toMatchObject({scenePlayback: null, canonical: null, sceneState: 'idle', canonicalState: 'idle'})
    await expect(ws.playbackSession.loadScene(files[0])).rejects.toMatchObject({name: 'AbortError'})
  })

  it('opens local 2D without starting network-dependent scene parsing', async () => {
    const ws = useReplayWorkspace()
    const file = makeFiles(1)[0]
    const canonical = await ws.playbackSession.loadCanonical(file)
    expect(canonical.dataset).toBeTruthy()
    expect(parser.raw).not.toHaveBeenCalled()
    expect(ws.playbackSession.getState(file).sceneState).toBe('idle')
  })

  it('withdraws only the cancelled scene consumer, preserving shared canonical and the event stream', async () => {
    const ws = useReplayWorkspace()
    const [file] = makeFiles(1)
    const canonical = await ws.playbackSession.loadCanonical(file)
    const read = Promise.withResolvers()
    let parserSignal
    parser.raw.mockImplementationOnce((_file, signal) => { parserSignal = signal; return read.promise })
    const controller = new AbortController()
    const scene = ws.playbackSession.loadScene(file, {signal: controller.signal})
    const stream = ws.playbackSession.loadScene(file)
    await vi.waitFor(() => expect(parserSignal).toBeDefined())
    const cancelled = expect(scene).rejects.toMatchObject({name: 'AbortError'})
    controller.abort()
    await cancelled
    expect(parserSignal.aborted).toBe(false)
    read.resolve({vehicles: []})
    await stream
    ws.playbackSession.invalidateScene(file)
    expect(await ws.playbackSession.loadCanonical(file)).toBe(canonical)
    const only = new AbortController()
    const tail = Promise.withResolvers()
    parser.raw.mockImplementationOnce((_file, signal) => { parserSignal = signal; return tail.promise })
    const abandoned = expect(ws.playbackSession.loadScene(file, {signal: only.signal})).rejects.toMatchObject({name: 'AbortError'})
    await vi.waitFor(() => expect(parser.raw).toHaveBeenCalledTimes(2))
    only.abort()
    await abandoned
    expect(parserSignal.aborted).toBe(true)
    expect(ws.playbackSession.getState(file)).toMatchObject({sceneState:'idle',canonicalState:'ready',canonical})
    tail.resolve({vehicles: ['stale']})
  })


  it('canonical is ready while a concurrently requested scene is still waiting on assets', async () => {
    const ws = useReplayWorkspace()
    const file = makeFiles(1)[0]
    let finishScene
    parser.raw.mockImplementationOnce(() => new Promise(resolve => { finishScene = resolve }))
    const scene = ws.playbackSession.loadScene(file)
    await vi.waitFor(() => expect(finishScene).toBeTypeOf('function'))
    const canonical = await ws.playbackSession.loadCanonical(file)
    expect(canonical).toBeTruthy()
    expect(ws.playbackSession.getState(file).sceneState).toBe('loading')
    expect(ws.playbackSession.getState(file).canonicalState).toBe('ready')
    finishScene({ vehicles: [] })
    await scene
    expect(await ws.playbackSession.loadCanonical(file)).toBe(canonical)
    expect(parser.project).toHaveBeenCalledTimes(1)
  })

  it('scene readiness resolves while canonical stays pending; each readiness caches concurrent consumers', async () => {
    const ws = useReplayWorkspace()
    const file = makeFiles(1)[0]
    let finish
    parser.project.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const scene = ws.playbackSession.loadScene(file)
    expect(ws.playbackSession.loadScene(file)).toBe(scene)
    const canonical = ws.playbackSession.loadCanonical(file)
    expect(ws.playbackSession.loadCanonical(file)).toBe(canonical)
    const raw = await scene
    const state = ws.playbackSession.getState(file)
    expect(state.scenePlayback).toBe(raw)
    expect(state.sceneState).toBe('ready')
    expect(state.canonicalState).toBe('loading')
    expect(state.canonical).toBeNull()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(parser.raw).toHaveBeenCalledTimes(1)
    expect(parser.project).toHaveBeenCalledTimes(1)
    expect(parser.project.mock.calls[0][0]).toBeInstanceOf(Uint8Array)
    finish({ dataset: { vehicles: [] }, clock: { startRaw: 42 }, reloadTelemetry: null })
    expect(await canonical).toBe(state.canonical)
    expect(state.canonicalState).toBe('ready')
    expect(await ws.playbackSession.loadScene(file)).toBe(raw)
    expect(await ws.playbackSession.loadCanonical(file)).toBe(state.canonical)
    expect(parser.raw).toHaveBeenCalledTimes(1)
    expect(parser.project).toHaveBeenCalledTimes(1)
  })

  it('scene-only request starts canonical in the background without blocking raw readiness', async () => {
    const ws = useReplayWorkspace()
    const file = makeFiles(1)[0]
    let finish
    parser.project.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await ws.playbackSession.loadScene(file)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(ws.playbackSession.getState(file).sceneState).toBe('ready')
    expect(ws.playbackSession.getState(file).canonicalState).toBe('loading')
    finish({ dataset: { vehicles: [] }, clock: null })
    await ws.playbackSession.loadCanonical(file)
  })

  it('canonical failure preserves scene, and canonical retry updates the same state without decoding again', async () => {
    const ws = useReplayWorkspace()
    const file = makeFiles(1)[0]
    parser.project.mockRejectedValueOnce(new Error('AI unavailable'))
    const raw = await ws.playbackSession.loadScene(file)
    expect(await ws.playbackSession.loadCanonical(file)).toBeNull()
    expect(parser.project.mock.calls[0][1].playback).toBe(raw)
    const state = ws.playbackSession.getState(file)
    expect(state.sceneState).toBe('ready')
    expect(state.canonicalState).toBe('error')
    expect(state.canonicalError.message).toBe('AI unavailable')
    expect(await ws.playbackSession.loadCanonical(file)).toBeNull()
    expect(parser.project).toHaveBeenCalledTimes(1)
    ws.playbackSession.invalidateCanonical(file)
    const retry = ws.playbackSession.loadCanonical(file)
    expect(ws.playbackSession.getState(file)).toBe(state)
    expect(await ws.playbackSession.loadScene(file)).toBe(raw)
    expect(await retry).toBeTruthy()
    expect(state.canonicalError).toBeNull()
    expect(parser.raw).toHaveBeenCalledTimes(1)
    expect(parser.project).toHaveBeenCalledTimes(2)
  })

  it('selection change aborts pending scene parsing; explicit whole-session retry can recover raw failure', async () => {
    const ws = useReplayWorkspace()
    const [file, next] = makeFiles(2)
    holder.state.session.replaceSelection([file])
    let signal
    parser.raw.mockImplementationOnce((_file, abortSignal) => new Promise((_resolve, reject) => {
      signal = abortSignal
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')))
    }))
    const old = ws.playbackSession.loadScene(file)
    await vi.waitFor(() => expect(signal).toBeDefined())
    const rejected = expect(old).rejects.toMatchObject({ name: 'AbortError' })
    holder.state.session.replaceSelection([next])
    await rejected
    expect(signal.aborted).toBe(true)
    expect(await ws.playbackSession.loadCanonical(next)).toBeTruthy()
    holder.state.session.replaceSelection([file])
    parser.raw.mockRejectedValueOnce(new Error('raw failed'))
    await expect(ws.playbackSession.loadScene(file)).rejects.toThrow('raw failed')
    expect(ws.playbackSession.getState(file).sceneState).toBe('error')
    ws.playbackSession.invalidate(file)
    expect(await ws.playbackSession.loadCanonical(file)).toBeTruthy()
  })

  it('late canonical A cannot publish after switching to ready B', async () => {
    const ws = useReplayWorkspace()
    const [a, b] = makeFiles(2)
    holder.state.session.replaceSelection([a, b])
    holder.state.session.commitReadyResult({ battles: [battle('r0'), battle('r1')] })
    await nextTick()
    let finishA
    parser.project.mockImplementationOnce(() => new Promise(resolve => { finishA = resolve }))
    const old = ws.playbackSession.loadCanonical(a)
    const discarded = expect(old).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(finishA).toBeTypeOf('function'))
    const stateA = ws.playbackSession.getState(a)
    ws.selectBattle('r1')
    const canonicalB = await ws.playbackSession.loadCanonical(b)
    finishA({ dataset: { vehicles: ['old A'] }, clock: null })
    await discarded
    expect(stateA.canonical).toBeNull()
    expect(ws.playbackSession.getState(b).canonical).toBe(canonicalB)
    expect(holder.state.session.currentTargetFile.value).toBe(b)
    holder.state.session.replaceSelection([a])
    await ws.playbackSession.loadScene(a)
    expect(await ws.playbackSession.loadCanonical(a)).toBeTruthy()
    expect(parser.raw).toHaveBeenCalledTimes(1)
    expect(parser.project).toHaveBeenCalledTimes(3)
  })

  it('battle switching aborts scene A and late A cannot overwrite cached scene B', async () => {
    const ws = useReplayWorkspace()
    const [a, b] = makeFiles(2)
    holder.state.session.replaceSelection([a, b])
    holder.state.session.commitReadyResult({ battles: [battle('r0'), battle('r1')] })
    await nextTick()
    let finishA, signalA
    parser.raw.mockImplementationOnce((_file, signal) => {
      signalA = signal
      return new Promise(resolve => { finishA = resolve })
    })
    const old = ws.playbackSession.loadScene(a)
    const discarded = expect(old).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(finishA).toBeTypeOf('function'))
    ws.selectBattle('r1')
    expect(signalA.aborted).toBe(true)
    const sceneB = await ws.playbackSession.loadScene(b)
    finishA({ vehicles: ['stale A'] })
    await discarded
    expect(ws.playbackSession.getState(a).scenePlayback).toBeNull()
    expect(ws.playbackSession.getState(b).scenePlayback).toBe(sceneB)
    expect(await ws.playbackSession.loadScene(b)).toBe(sceneB)
    expect(parser.raw).toHaveBeenCalledTimes(2)
    await ws.playbackSession.loadCanonical(b)
  })

  it('workspace disposal withdraws pending canonical without pretending to abort the projection', async () => {
    const scope = effectScope()
    const ws = scope.run(() => useReplayWorkspace())
    const file = makeFiles(1)[0]
    let finish
    parser.project.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const task = ws.playbackSession.loadCanonical(file)
    const discarded = expect(task).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    scope.stop()
    finish({ dataset: { vehicles: ['stale'] } })
    await discarded
    expect(ws.playbackSession.getState(file).canonical).toBeNull()
  })

  beforeEach(() => {
    holder.state = newReplay()
    parser.raw.mockReset().mockResolvedValue({ vehicles: [] })
    parser.project.mockReset().mockImplementation(async (_file, { playback }) => ({ dataset: { vehicles: [] }, clock: { startRaw: 42 }, reloadTelemetry: null }))
  })

  it('暴露权威字段（replayBatch / parsedBattles / currentBattleId / dataViewMode / activeWorkspaceTab）', async () => {
    const ws = useReplayWorkspace('data')
    expect(ws.replay).toBe(holder.state)
    expect(ws.replayBatch.value).toBe(holder.state.files.value)
    expect(ws.parsedBattles.value).toEqual([])
    expect(ws.currentBattleId.value).toBe(null)
    expect(ws.dataViewMode.value).toBe('SUMMARY')
    expect(ws.activeWorkspaceTab.value).toBe('data')
  })

  it('单文件未解析时 currentTargetBattleId 回退 r0；多文件未选则 null', async () => {
    holder.state.files.value = makeFiles(1)
    const ws = useReplayWorkspace('data')
    expect(ws.currentTargetBattleId.value).toBe('r0')
    expect(ws.currentTargetFile.value).toBe(holder.state.files.value[0])

    holder.state.files.value = makeFiles(2)
    expect(ws.currentTargetBattleId.value).toBe(null)
    expect(ws.currentTargetFile.value).toBe(null)
  })

  it('selectBattle 设 currentBattleId + dataViewMode=SINGLE；setDataViewMode(SUMMARY) 不改当前场次（Workspace selection 契约）', async () => {
    holder.state.files.value = makeFiles(2)
    holder.state.resp.value = { leagueMode: false, aggregate: [{ a: 1 }], battles: [battle('r0'), battle('r1')] }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')
    ws.selectBattle('r1')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r1')
    expect(ws.currentBattleIndex.value).toBe(1)
    expect(ws.dataViewMode.value).toBe('SINGLE')

    ws.setDataViewMode('SUMMARY')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r1')
    expect(ws.dataViewMode.value).toBe('SUMMARY')
    expect(ws.currentTargetBattleId.value).toBe('r1')
  })

  it('READY 初始化用 resp.battles[0].sourceId（禁止硬编码 r0）', async () => {
    holder.state.files.value = makeFiles(4)
    holder.state.resp.value = { leagueMode: false, aggregate: [], battles: [battle('r3')] }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r3')
    expect(ws.currentBattleIndex.value).toBe(0)
    expect(ws.currentBattle.value?.sourceId).toBe('r3')
    expect(ws.dataViewMode.value).toBe('SINGLE')
  })

  it('单 replay（即使 aggregate 有数据）默认 dataViewMode=SINGLE，直接单场结果', async () => {
    holder.state.files.value = makeFiles(1)
    holder.state.resp.value = { leagueMode: false, aggregate: [{ a: 1 }], battles: [battle('r0')] }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')
    expect(ws.dataViewMode.value).toBe('SINGLE')
    expect(ws.currentBattleIndex.value).toBe(0)
  })

  it('多场默认 SUMMARY + 第一场；无有效 battle 回 SUMMARY + null', async () => {
    holder.state.files.value = makeFiles(3)
    holder.state.resp.value = { leagueMode: false, aggregate: [{ a: 1 }], battles: [battle('r0'), battle('r1'), battle('r2')] }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')
    expect(ws.dataViewMode.value).toBe('SUMMARY')

    holder.state.resp.value = { leagueMode: false, aggregate: [], battles: [] }
    await nextTick()
    expect(ws.currentBattleId.value).toBe(null)
    expect(ws.dataViewMode.value).toBe('SUMMARY')
  })

  it('边界：r0 failed、r1/r2 valid → 初始必须选 r1（sourceId 是唯一 identity）', async () => {
    holder.state.files.value = makeFiles(3)
    holder.state.resp.value = {
      leagueMode: false,
      aggregate: [{ a: 1 }],
      battles: [battle('r1'), battle('r2')], // r0 failed，不在 resp.battles
    }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r1')
    expect(ws.currentBattle.value?.sourceId).toBe('r1')
    expect(ws.currentBattleIndex.value).toBe(0)
    expect(ws.currentTargetFile.value).toBe(holder.state.files.value[1])
  })

  it('边界：r1 duplicate、valid=r0/r2 → 选第二个有效 battle 得 sourceId r2、files[2]、parsedBattles index 1', async () => {
    holder.state.files.value = makeFiles(3)
    holder.state.resp.value = {
      leagueMode: false,
      aggregate: [{ a: 1 }],
      battles: [battle('r0'), battle('r2')], // r1 duplicate 移除
    }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')
    expect(ws.currentBattleIndex.value).toBe(0)

    ws.selectBattle('r2')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r2')
    expect(ws.currentBattleIndex.value).toBe(1)
    expect(ws.currentBattle.value?.sourceId).toBe('r2')
    expect(ws.currentTargetFile.value).toBe(holder.state.files.value[2])
  })

  it('回归：选 #8 → SUMMARY → AI/Playback 仍消费 #8（Workspace selection 契约）', async () => {
    holder.state.files.value = makeFiles(9)
    holder.state.resp.value = {
      leagueMode: false,
      aggregate: [{ a: 1 }],
      battles: Array.from({ length: 9 }, (_, i) => battle(`r${i}`)),
    }
    const ws = useReplayWorkspace('data')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')

    ws.selectBattle('r7')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r7')
    expect(ws.currentBattleIndex.value).toBe(7)
    ws.setDataViewMode('SUMMARY')
    await nextTick()
    expect(ws.dataViewMode.value).toBe('SUMMARY')
    expect(ws.currentBattleId.value).toBe('r7')
    expect(ws.currentTargetBattleId.value).toBe('r7')
    expect(ws.currentSourceId.value).toBe('r7')
    expect(ws.currentTargetFile.value).toBe(holder.state.files.value[7])
  })

  it('selection replacement 后重算 currentBattleId=null 并回 SUMMARY', async () => {
    holder.state.files.value = makeFiles(1)
    holder.state.resp.value = { leagueMode: false, aggregate: [{ a: 1 }], battles: [battle('r0')] }
    const ws = useReplayWorkspace('data')
    await nextTick()
    ws.selectBattle('r0')
    await nextTick()
    expect(ws.currentBattleId.value).toBe('r0')
    holder.state.session.replaceSelection(holder.state.files.value)
    await nextTick()
    expect(ws.currentBattleId.value).toBe(null)
    expect(ws.dataViewMode.value).toBe('SUMMARY')
  })

  it('setDataViewMode(SUMMARY) 不改当前场次；setDataViewMode(SINGLE) 无选中时回退第一场 sourceId', async () => {
    holder.state.files.value = makeFiles(3)
    holder.state.resp.value = {
      leagueMode: false,
      aggregate: [{ a: 1 }],
      battles: [battle('r0'), battle('r2')], // r1 duplicate 移除
    }
    const ws = useReplayWorkspace('data')
    await nextTick()
    ws.selectBattle('r2')
    ws.setDataViewMode('SUMMARY')
    expect(ws.currentBattleId.value).toBe('r2')
    ws.currentBattleId.value = null
    ws.setDataViewMode('SINGLE')
    expect(ws.currentBattleId.value).toBe('r0')
  })
})


it('诊断订阅共享相同 Promise，失效后忽略迟到事件', async () => {
  holder.state = newReplay()
  const ws = useReplayWorkspace()
  const file = makeFiles(1)[0]
  let report, finish
  parser.raw.mockImplementationOnce((_file, _signal, observer) => {
    report = observer
    return new Promise(resolve => { finish = resolve })
  })
  const first = [], second = []
  const task = ws.playbackSession.loadScene(file, e => first.push(e))
  expect(ws.playbackSession.loadScene(file, e => second.push(e))).toBe(task)
  await vi.waitFor(() => expect(report).toBeTypeOf('function'))
  report({ stage: 'test', durationMs: 2 })
  expect(first).toContainEqual({ stage: 'test', durationMs: 2 })
  expect(second).toContainEqual({ stage: 'workspace.cache', status: 'shared-inflight' })
  expect(second).toContainEqual({ stage: 'test', durationMs: 2 })
  ws.playbackSession.invalidate(file)
  report({ stage: 'late', durationMs: 3 })
  expect(first.some(e => e.stage === 'late')).toBe(false)
  finish({ vehicles: [] })
  await expect(task).rejects.toMatchObject({ name: 'AbortError' })
})


it('无诊断请求在途时，后续带诊断的共享订阅者仍可实时收到后续诊断事件（不报 timing 不可用）', async () => {
  holder.state = newReplay()
  const ws = useReplayWorkspace()
  const file = makeFiles(1)[0]
  parser.raw.mockReset().mockResolvedValueOnce({ vehicles: [] })
  await ws.playbackSession.loadScene(file, () => {})
  ws.playbackSession.invalidate(file)
  let finish, report
  parser.raw.mockImplementationOnce((_file, _signal, observer) => {
    report = observer
    return new Promise(resolve => { finish = resolve })
  })
  const task = ws.playbackSession.loadScene(file)
  const events = []
  expect(ws.playbackSession.loadScene(file, event => events.push(event))).toBe(task)
  expect(events).toContainEqual({ stage: 'workspace.cache', status: 'shared-inflight' })
  expect(events.some(e => e.stage === 'workspace.inflightTiming')).toBe(false)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  report({ stage: 'first.parse', durationMs: 12 })
  expect(events).toContainEqual({ stage: 'first.parse', durationMs: 12 })
  finish({ vehicles: [] })
  await task
})


it('workspace ready 缓存显式标记未执行阶段，不重新读取或解析', async () => {
  holder.state = newReplay()
  const ws = useReplayWorkspace()
  const file = makeFiles(1)[0]
  parser.raw.mockReset().mockResolvedValueOnce({ vehicles: [] })
  const task = ws.playbackSession.loadScene(file)
  await task
  await ws.playbackSession.loadCanonical(file)
  const read = vi.spyOn(file, 'arrayBuffer')
  const events = []
  expect(ws.playbackSession.loadScene(file, e => events.push(e))).toBe(task)
  expect(events).toContainEqual({ stage: 'workspace.cache', status: 'hit' })
  for (const stage of ['file.arrayBuffer', 'replay.digest', 'json.cache', 'first.worker.roundtrip', 'first.wasm.ready', 'first.parse', 'pitchLimits.wait', 'second.worker.roundtrip', 'second.wasm.ready', 'second.parse', 'json.parse', 'validation', 'enrichment']) {
    expect(events).toContainEqual({ stage, status: 'skipped' })
  }
  expect(read).not.toHaveBeenCalled()
  expect(parser.raw).toHaveBeenCalledTimes(1)
  read.mockRestore()
})


it('workspace ready 缓存把解析时算出的真实输入摘要交给迟到的诊断订阅', async () => {
  holder.state = newReplay()
  const ws = useReplayWorkspace()
  const file = makeFiles(1)[0]
  parser.raw.mockReset().mockImplementationOnce(async (_file, _signal, _observer, onDigest) => {
    onDigest?.('a'.repeat(64))
    return { vehicles: [] }
  })
  await ws.playbackSession.loadScene(file)
  const events = []
  await ws.playbackSession.loadScene(file, e => events.push(e))
  expect(events).toContainEqual({ stage: 'workspace.cache', status: 'hit' })
  expect(events).toContainEqual({ stage: 'replay.identity', digest: 'a'.repeat(64) })
  expect(parser.raw).toHaveBeenCalledTimes(1)
})
