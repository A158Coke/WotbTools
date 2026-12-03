// node summarize.mjs [文件名前缀]。原始文件保留每轮的制品、运行时、处理条件与失败详情。
import { createHash } from 'node:crypto'
import { cell, fmt, readCaptures } from './analyze.mjs'
import { validatePairingIdentity } from './runtime-capture.mjs'

const runtimes = ['edge', 'chrome', 'tauri', 'electron']

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function groupCaptures(captures) {
  const groups = new Map()
  const unpaired = []
  for (const capture of captures) {
    const { run, outcome } = capture
    if (outcome !== 'completed') {
      unpaired.push(capture)
      continue
    }
    let key
    try {
      if (run.schemaVersion !== 2 || !run.runId || !runtimes.includes(run.runtime) ||
          !Number.isInteger(run.repetition) || run.repetition < 1 || !['score', 'diagnostic'].includes(run.captureMode) ||
          !/^[a-f0-9]{64}$/i.test(run.actualArtifactSha256 ?? '')) throw new Error('缺少采集身份、轮次、模式或制品摘要')
      const identity = validatePairingIdentity(run.pairingIdentity, run.mainContext, run.servedEntry)
      if (identity.scenario !== run.scenario || identity.rate !== run.rate || identity.captureMode !== run.captureMode) {
        throw new Error('原始场景、CPU 节流或采集模式与配对身份不符')
      }
      if (!Number.isFinite(run.raf?.wallDurationMs)) throw new Error('缺少采集壁钟')
      key = createHash('sha256').update(canonicalJson({
        invariants: identity, mode: run.captureMode, scenario: run.scenario, rate: run.rate,
      })).digest('hex')
    } catch (error) {
      unpaired.push({ ...capture, outcome: 'invalid-identity', detail: error.message })
      continue
    }
    if (!groups.has(key)) groups.set(key, new Map())
    const blocks = groups.get(key)
    if (!blocks.has(run.repetition)) blocks.set(run.repetition, [])
    blocks.get(run.repetition).push(capture)
  }
  return { groups, unpaired }
}

function nearestRank(values, percentile) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * percentile) - 1]
}

function table(rows) {
  const header = ['原始文件', '运行时', '版本', '制品 SHA-256', '模式', '轮次', '结果', 'rAF n', '回调 FPS',
    '1% Low', 'p50', 'p95', 'p99', 'max', '>100ms', '>200ms', '地形构建数', '构建 p50 ms', '交换 p95 ms', '模式 / geometries', '详情']
  const lines = [header, header.map(() => '---')]
  for (const { file, run, metrics, outcome, detail } of rows) {
    const events = run.captureEvents?.filter(e => e.stage === 'terrain-build')
    const buildMs = events?.map(e => e.adaptiveMs + e.assemblyMs + e.normalsMs + e.boundsMs)
    const modes = events && [...new Set(events.map(e => e.mode ?? 'sync'))].join('/')
    lines.push([file, run.runtime, run.product, run.actualArtifactSha256, run.captureMode, run.repetition, outcome, metrics?.n,
      ...['callbackFps', 'onePercentLow', 'p50', 'p95', 'p99', 'max'].map(k => fmt(metrics?.[k])),
      ...[100, 200].map(t => metrics?.longFrames.find(x => x.threshold === t).count),
      events?.length, fmt(nearestRank(buildMs ?? [], 0.5)), fmt(nearestRank(events?.map(e => e.swapMs) ?? [], 0.95)),
      [modes, run.resources?.geometries].filter(x => x != null && x !== '').join(' / '), detail])
  }
  return lines.map(row => '| ' + row.map(cell).join(' | ') + ' |').join('\n')
}

export function summarize(captures) {
  const { groups, unpaired } = groupCaptures(captures)
  const output = []
  for (const [key, blocks] of groups) {
    for (const [repetition, rows] of [...blocks].sort(([a], [b]) => a - b)) {
      const { scenario, captureMode, rate } = rows[0].run
      const counts = runtimes.map(runtime => `${runtime}=${rows.filter(r => r.run.runtime === runtime).length}`)
      output.push(`### ${cell(scenario)} · CPU ${cell(rate)}× · ${captureMode} · 第 ${repetition} 轮`, '',
        `配对摘要 \`${key}\`。该区组的记录数为 ${counts.join('，')}。`, '', table(rows), '')
    }
  }
  if (unpaired.length) output.push('### 未配对记录', '', table(unpaired), '')
  return output.join('\n')
}

if (import.meta.main) console.log(summarize(readCaptures('out', process.argv[2])))
