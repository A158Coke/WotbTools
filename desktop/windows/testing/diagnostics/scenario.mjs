import { validateScenario } from '../contracts.mjs'
import { proof } from '../scenarios/proof.mjs'
import scenarios from '../scenarios/registry.cjs'
import { observations } from './records.mjs'
import { systemValues } from './statistics.mjs'

function metrics(samples, batch) {
  const result = {}
  for (const key of ['privateCommitBytes', 'workingSetBytes', 'gpuDedicatedBytes', 'gpuSharedBytes']) {
    const values = samples.map(sample => sample[key]).filter(Number.isFinite)
    const skip = batch && key.startsWith('gpu')
    result[key] = {
      count: skip ? null : values.length,
      reason: skip ? 'not-applicable' : values.length < 3 ? 'insufficient-samples' : null,
      first: skip ? null : values[0] ?? null, last: skip ? null : values.at(-1) ?? null,
      peak: !skip && values.length ? Math.max(...values) : null,
    }
  }
  return result
}

function summarize(entry, samples, offsets, batch) {
  const { target, rows, terminal } = entry
  const start = rows[0], end = rows.find(r => r.event === 'subject.terminal')
  const at = name => rows.find(r => r.event === name)?.payload
  const window = rows.find(r => r.event.endsWith('.window'))
  const frame = rows.find(r => ['armor.frame', 'map.visual'].includes(r.event))
  const from = frame ?? start, to = window ?? end
  const slice = to && Number.isFinite(offsets.renderer) ? samples.filter(sample =>
    sample.at >= from.producerMonoMs + offsets.renderer && sample.at <= to.producerMonoMs + offsets.renderer) : []
  return {
    subjectId: target.id, selectionId: start.selectionId, attempt: start.attempt, sessionEpoch: start.sessionEpoch,
    rendererEpoch: start.rendererEpoch, terminal: terminal ?? 'unresolved', reason: end?.payload.reason ?? null,
    sourceId: at('input.started')?.sourceId ?? null, source: at('input.started')?.source ?? null,
    participation: at('batch.finalized')?.participation ?? null, durationMs: end ? end.producerMonoMs - start.producerMonoMs : null,
    expected: target, metrics: metrics(slice, batch),
    stages: rows.map(r => ({ event: r.event, side: r.side, ms: r.producerMonoMs - start.producerMonoMs, ...r.payload })),
  }
}

export async function analyzeScenario(dir, manifest, requestDetail) {
  const { task, runId, build } = manifest
  const batch = task.scenario === 'batch-parse'
  if (task.files?.some(file => Object.hasOwn(file, 'path'))) throw new Error('private-input-in-manifest')
  const files = task.files?.map(file => ({ ...file, path: 'private' }))
  validateScenario({ ...task, ...(files && { files }), internalBuild: 'private', runRoot: 'private' })
  if (task.schemaVersion !== 2 || !/^[a-f0-9-]{36}$/.test(runId)) throw new Error('invalid-manifest')
  const evidence = proof(task), requests = new Map(), samples = [], clocks = {}, gaps = []
  let terminal, interaction, sampler, closed, gone, hit = false, gapCount = 0, renderer = null, cleanupAt
  const gap = detail => { gapCount++; if (gaps.length < 32) gaps.push(detail) }
  const visibility = { minimized: 0, hidden: 0 }
  for await (const row of observations(dir, manifest, gap)) {
    const { event, producer, payload: p } = row
    if (event === 'diagnostic.gap') gap({ reason: 'diagnostic-gap', producer })
    if (producer === 'renderer') {
      evidence.accept(row)
      if (evidence.invalid) continue
      if (p.renderer) renderer = p.renderer
      if (event === 'heartbeat' && p.visibility === 'hidden') visibility.hidden++
      if (event === 'cleanup.disposed') cleanupAt = row.observedMonoMs
    } else if (producer === 'supervisor') {
      if (event === 'clock.mapping' && ['host', 'windows', 'renderer'].includes(p.producer)) clocks[p.producer] = p.offsetMs
      if (event === 'interaction.finished') interaction = p.outcome
      if (event === 'run.finished') terminal = p
      if (event === 'worker.gone' || event === 'host.gone') gone = p
    } else if (producer === 'windows') {
      if (event === 'sampler.finished') sampler = true
      if (event === 'process.sample') samples.push({ at: row.producerMonoMs + clocks.windows, ...systemValues(p) })
    } else if (producer === 'host') {
      if (event === 'heartbeat' && p.minimized) visibility.minimized++
      if (event === 'host.closing') closed = p.pending === 0 && !p.lost
      if (event === 'fault.hit') {
        const fault = task.fault
        if (hit || !fault || fault.kind !== p.kind || fault.assetPath !== p.safeRelativePath ||
            fault.selectionId !== row.selectionId || fault.attempt !== row.attempt ||
            (fault.side ?? null) !== row.side || evidence.attempts.get(row.sessionEpoch)?.target.id !== row.subjectId) {
          gap({ reason: 'wrong-fault-owner' })
        }
        hit = true
      }
      if (event.startsWith('request.') && p.requestId) {
        const detail = requestDetail(row)
        if (detail.requestId) requests.set(detail.requestId, { ...detail, subjectId: row.subjectId, side: row.side })
      }
    }
  }
  const verdict = evidence.result(true)
  const targets = scenarios.subjects(task)
  const entries = [...evidence.attempts.values()].map(e => summarize(e, samples, clocks, batch))
  for (const target of targets) {
    if (!evidence.latest.has(target.id)) entries.push({ subjectId: target.id, terminal: 'unresolved', expected: target, stages: [] })
  }
  const count = state => entries.filter(e => e.terminal === state).length
  const cleanup = !!(terminal?.cleanup && sampler && closed && gone?.reason === 'job-closed' && gone.exitCode === 0)
  const execution = terminal?.outcome ?? 'incomplete-evidence'
  const checked = ['completed', 'completed-degraded'].includes(execution) || terminal?.reason === 'subject-failed'
  if (!terminal) gap({ reason: 'missing-terminal' })
  if (checked) {
    if (!cleanup || !samples.length || (task.fault && !hit)) gap({ reason: 'missing-runtime-evidence' })
    if ([...requests.values()].some(r => r.outcome === 'pending')) gap({ reason: 'request-not-settled' })
    if (verdict.outcome !== execution || verdict.code !== terminal.code) gap({ reason: verdict.reason ?? 'proof-mismatch' })
    if (task.controlMode === 'ui' && interaction !== 'passed') gap({ reason: 'missing-ui-verdict' })
  }
  const outcome = gapCount && checked ? 'incomplete-evidence' : execution
  return {
    schemaVersion: 2, runId, scenario: task.scenario, controlMode: task.controlMode, synthetic: !!(task.fixture || task.fault),
    build: { source: build.source, modified: build.modified, packageSha256: build.packageSha256,
      electronVersion: build.electronVersion, wasmSha256: build.wasmSha256 },
    mode: task.mode, viewport: task.viewport, sampleMs: task.sampleMs, quality: task.quality, cachePolicy: task.cachePolicy,
    assets: task.assets, from: task.from, to: task.to, fixture: task.fixture, renderer, visibility,
    execution, outcome, validation: gapCount || !checked ? 'unverified' : interaction ?? (verdict.code ? 'failed' : 'passed'),
    reason: gaps[0]?.reason ?? terminal?.reason ?? null, gapCount, gaps, cleanup, faultHit: hit,
    terminalCount: entries.length - count('unresolved'), succeededCount: count('ready'), failedCount: count('failed'),
    cancelledCount: count('cancelled'), unresolvedCount: count('unresolved'),
    sampling: { processTree: metrics(samples, batch), afterStop: metrics(samples.filter(s => s.at >= cleanupAt), batch),
      fps: 'not-applicable', workerHeap: batch || task.from ? 'unavailable' : 'not-applicable', clocks },
    entries, requests: [...requests.values()],
  }
}

export function scenarioRows(run) {
  return run.entries.map(item => ({
    schemaVersion: 2, runId: run.runId, scenario: run.scenario, subjectId: item.subjectId,
    selectionId: item.selectionId, rendererEpoch: item.rendererEpoch, sessionEpoch: item.sessionEpoch, attempt: item.attempt,
    sourceId: item.sourceId, source: item.source, terminal: item.terminal, reason: item.reason,
    participation: item.participation, durationMs: item.durationMs, cleanup: run.cleanup,
    expected: JSON.stringify(item.expected), stages: JSON.stringify(item.stages), metrics: JSON.stringify(item.metrics),
  }))
}

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function scenarioHtml(run) {
  const { entries, requests, ...summary } = run
  const json = value => '<pre>' + escape(JSON.stringify(value, null, 2)) + '</pre>'
  const pairs = data => Object.entries(data).map(([key, value]) => {
    const label = typeof value === 'number' && !Number.isInteger(value) ? value.toFixed(2) : value ?? '—'
    return '<span><small>' + escape(key) + '</small> ' + escape(label) + '</span>'
  }).join(' ')
  const stages = item => item.stages.map(({ event, ms, side, ...data }) =>
    `<li><b>${escape(event)} ${escape(side ?? '')}</b><time>+${ms.toFixed(1)} ms</time><div>${pairs(data)}</div></li>`).join('')
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Windows · ${escape(run.scenario)}</title>
<style>body{font:15px/1.55 system-ui;margin:2rem auto;padding:0 1rem;max-width:72rem;color:#193248;overflow-wrap:anywhere}
pre{white-space:pre-wrap;font-size:13px}article,details{border-top:1px solid #ccd8de;padding:1rem 0}
summary{cursor:pointer;color:#135579}small{color:#526b7c}h1,h2{margin:.3em 0}h1{font-size:1.7rem}
ol{list-style:none;padding:0}li{display:grid;grid-template-columns:12rem 7rem 1fr;gap:1rem;padding:.6rem}
li:nth-child(odd){background:#f1f6f8}time{font-variant-numeric:tabular-nums}span{display:inline-block;margin-right:.7rem;max-width:100%}
article.failed h2,article.cancelled h2{color:#9c4017}article.ready h2{color:#146758}
@media(max-width:700px){li{grid-template-columns:1fr auto;gap:.25rem}li div{grid-column:1/-1}}</style>
<h1>${escape(run.scenario)} · ${escape(run.outcome)}</h1>
<p>验证 ${escape(run.validation)} · 清理 ${run.cleanup ? '已确认' : '未确认'} · 缺口 ${run.gapCount} · ${escape(run.reason ?? '无异常')}</p>
<p>成功 ${run.succeededCount}　失败 ${run.failedCount}　取消 ${run.cancelledCount}　未结算 ${run.unresolvedCount}（逐次尝试）</p>
<small>${run.synthetic ? '含受控输入或故障' : '产品输入'} · 耗时单位 ms · 内存单位 Byte，按共享进程树统计 · — 和 null 表示缺值</small>
<p>${escape(run.assets?.datasetId ?? (run.from ? run.from.dataset + ' → ' + run.to.dataset : 'WASM ' + run.build.wasmSha256))}
 · ${escape(run.renderer ?? (run.scenario === 'batch-parse' ? '不涉及渲染' : '未采集渲染器'))}</p>
<details><summary>构建、身份、时钟与资源</summary>${json(summary)}</details>
${entries.map(item => `<article class="${item.terminal}"><h2>${escape(item.subjectId)} · ${escape(item.terminal)} · #${item.attempt ?? '—'}</h2>
<strong>${escape(item.reason ?? item.participation ?? '')}</strong><p>${pairs(item.expected)}</p>
<ol>${stages(item)}</ol>
<details><summary>观察窗口资源</summary>${json(item.metrics ?? 'unavailable')}</details></article>`).join('')}
<details><summary>资产请求（${requests.length}）</summary>${json(requests)}</details></html>`
}
