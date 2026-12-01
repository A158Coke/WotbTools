import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const algorithmVersion = 'raf-nearest-rank-v1'
const thresholdsMs = [16.7, 33.3, 50, 100, 200, 400]
export const fmt = value => Number.isFinite(value) ? value.toFixed(1) : '—'

// 仅使用实际完成的回调间隔。末尾卡顿、无效时间戳均不能在报告中静默裁掉。
export function rafMetrics(timestamps, wallDurationMs) {
  if (!Array.isArray(timestamps) || timestamps.length < 2 || !timestamps.every(Number.isFinite)) {
    throw new Error('缺少有效 rAF 时间戳')
  }
  const intervals = timestamps.slice(1).map((t, i) => t - timestamps[i])
  if (intervals.some(dt => dt <= 0)) throw new Error('rAF 时间戳必须严格递增')
  const observedMs = timestamps.at(-1) - timestamps[0]
  if (wallDurationMs != null && (!Number.isFinite(wallDurationMs) || wallDurationMs <= 0 || wallDurationMs + 1 < observedMs)) {
    throw new Error('采集壁钟不足以覆盖 rAF 间隔')
  }
  const sorted = intervals.sort((a, b) => a - b)
  const n = sorted.length
  const rank = p => sorted[Math.ceil(p * n) - 1]
  const slowest = sorted.slice(-Math.ceil(n * 0.01))
  const longFrames = thresholdsMs.map(threshold => {
    const count = sorted.filter(dt => dt > threshold).length
    return { threshold, count, perMinute: wallDurationMs == null ? null : count * 60000 / wallDurationMs }
  })
  return {
    n, callbackFps: 1000 * n / observedMs, onePercentLow: 1000 * slowest.length / slowest.reduce((a, b) => a + b, 0),
    p50: rank(0.5), p95: rank(0.95), p99: rank(0.99), max: sorted.at(-1), longFrames,
  }
}

// 同目录还包含 coverage 数组、CPU profile 等旁路产物。按内容识别 run，
// 带 profile 的 run 自身也需要保留。损坏的 JSON 单列为采集失败。
export function readCaptures(directory, prefix = '') {
  const captures = []
  for (const file of readdirSync(directory).filter(f => f.startsWith(prefix) && f.endsWith('.json')).sort()) {
    let run
    try {
      run = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    } catch (error) {
      captures.push({ file, run: {}, outcome: 'instrumentation-failure', detail: error.message })
      continue
    }
    if (!run || !(run.raf || run.scenario || run.stopReason)) continue
    const outcome = run.stopReason ?? (run.schemaVersion === 2 ? 'invalid-identity' : 'legacy')
    if (outcome !== 'completed' && outcome !== 'legacy') {
      captures.push({ file, run, outcome, detail: run.error?.message ?? run.error })
      continue
    }
    try {
      const metrics = rafMetrics(run.raf?.ts, run.raf?.wallDurationMs)
      captures.push({ file, run, outcome, metrics })
    } catch (error) {
      captures.push({ file, run, outcome: 'instrumentation-failure', detail: error.message })
    }
  }
  return captures
}

export function cell(value) {
  return String(value ?? '—').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
}

function reports(captures) {
  const summary = [
    `rAF 回调间隔（ms），算法 \`${algorithmVersion}\`。长帧列为次数 / 每壁钟分钟次数。缺少采集壁钟时只报告次数。`,
    '',
    ['运行', '运行时', '模式', '结果', 'CPU 节流', 'n', '回调 FPS', '1% Low', 'p50', 'p95', 'p99', 'max',
      ...thresholdsMs.map(t => '>' + t + 'ms'), 'longtask 数/总ms/最大ms', '采集 CPU p50/p95/max', '地形重建/检查', 'DPR', '装甲帧', '详情'],
  ]
  summary.push(summary.at(-1).map(() => '---'))
  const long = []
  for (const { file, run, outcome, metrics, detail } of captures) {
    const c = run.frameStat
    const lt = run.raf?.lt
    const tasks = Array.isArray(lt) ? lt.map(entry => entry[1]) : null
    summary.push([file, run.runtime ?? run.product, run.captureMode, outcome, run.rate, metrics?.n,
      ...['callbackFps', 'onePercentLow', 'p50', 'p95', 'p99', 'max'].map(k => fmt(metrics?.[k])),
      ...thresholdsMs.map((_, i) => metrics ? `${metrics.longFrames[i].count} / ${fmt(metrics.longFrames[i].perMinute)}` : '—'),
      tasks && `${tasks.length} / ${fmt(tasks.reduce((a, b) => a + b, 0))} / ${fmt(Math.max(0, ...tasks))}`,
      c && [c.cpu_p50, c.cpu_p95, c.cpu_max].map(fmt).join(' / '),
      c && `${c.rebuilds} / ${c.checks}`, c && `${c.dprMin}–${c.dprMax}`, c?.armorCallFrames, detail])
    const frames = run.frames?.filter(frame => frame.frameIntervalMs >= 100) ?? []
    if (frames.length) {
      long.push('', `### ${cell(file)}（${frames.length} 个 ≥100ms 帧，共 ${run.frames.length} 帧）`, '',
        '| 回放秒 | 帧间隔 | CPU 帧 | tick | camera | update | terrainChk | render | armor | 重建累计 |',
        '|---|---|---|---|---|---|---|---|---|---|')
      for (const f of frames.slice(0, 12)) {
        long.push('| ' + [f.t, f.frameIntervalMs, f.cpuFrameMs, f.tickMs, f.cameraMs, f.updateMs,
          f.terrainCheckInclusiveMs, f.renderMs, f.armorMs, f.terrainRebuilds].map(fmt).join(' | ') + ' |')
      }
    }
  }
  const md = summary.map(row => Array.isArray(row) ? '| ' + row.map(cell).join(' | ') + ' |' : row)
  return { summary: md.join('\n') + '\n', long: long.join('\n') + '\n' }
}

if (import.meta.main) {
  const { summary, long } = reports(readCaptures('out', process.argv[2]))
  writeFileSync('summary-table.md', summary)
  writeFileSync('longframes.md', long)
  console.log(summary)
}
