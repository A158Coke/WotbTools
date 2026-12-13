import { describe, expect, it } from 'vitest'
import { bindLoadDiagnostics, createLoadDiagnosticsTracker, getLoadDiagnostics } from './loadDiagnostics.ts'

describe('loadDiagnostics (单次加载精准诊断)', () => {
  it('同路径并发与重试互不覆盖，旧任务迟到的结束不会释放新任务', () => {
    const diag = createLoadDiagnosticsTracker()
    const a = diag.track('terrain', '/same')
    const b = diag.track('terrain', '/same')
    diag.updateBytes(b, 8, 10)
    expect(diag.snapshot().inFlight.map(row => row.loaded)).toEqual([0, 8])
    diag.finish(a)
    expect(diag.snapshot().inFlight[0].loaded).toBe(8)
    diag.reset()
    diag.track('terrain', '/same')
    diag.finish(b)
    expect(diag.snapshot().inFlightCount).toBe(1)
  })

  it('记录在途资产字节进度并在超时时输出精准位置和进度明细', () => {
    let t = 1000
    const diag = createLoadDiagnosticsTracker(() => t)
    diag.setSubstage('map-assets')
    const k1 = diag.track('map.scenery', 'https://assets.wotbtools.com/v/11_9/map/holland/scenery.glb?sig=secret')
    diag.track('map.terrain', 'https://assets.wotbtools.com/v/11_9/map/holland/terrain.u16.bin')
    diag.updateBytes(k1, 14.2 * 1024 * 1024, 53.2 * 1024 * 1024)

    const detail = diag.formatTimeoutDetail('map-assets', 120_000)
    expect(detail).toBe('LOAD_TIMEOUT @ map.scenery: /map/holland/scenery.glb (14.2/53.2 MB, inflight=2, idle=120s)')
    expect(detail).not.toContain('secret')
  })

  it('在途请求全部完成后记录 lastCompleted 并在纯阶段卡死时汇报子阶段与最后完成项', () => {
    let t = 500
    const diag = createLoadDiagnosticsTracker(() => t)
    const key = diag.track('map.scenery', 'https://assets.wotbtools.com/v/11_9/map/holland/scenery.glb')
    t = 1250
    diag.finish(key)
    diag.setSubstage('scenery-build')

    const snap = diag.snapshot()
    expect(snap.inFlightCount).toBe(0)
    expect(snap.lastCompleted).toEqual({ kind: 'map.scenery', url: '/map/holland/scenery.glb', durationMs: 750 })
    expect(diag.formatTimeoutDetail('map-assets', 120_000)).toBe(
      'LOAD_TIMEOUT @ scenery-build (last=/map/holland/scenery.glb, idle=120s)',
    )
  })

  it('reset 清空全部状态且按 AbortSignal 隔离绑定', () => {
    const a = new AbortController()
    const b = new AbortController()
    const diagA = createLoadDiagnosticsTracker(() => 10)
    bindLoadDiagnostics(a.signal, diagA)
    expect(getLoadDiagnostics(a.signal)).toBe(diagA)
    expect(getLoadDiagnostics(b.signal)).toBeNull()
    expect(getLoadDiagnostics(undefined)).toBeNull()

    diagA.track('map.ibl', 'https://assets.wotbtools.com/v/1/map/a/ibl.webp')
    diagA.reset()
    expect(diagA.snapshot()).toMatchObject({ substage: '', inFlightCount: 0, lastCompleted: null })
  })
})
