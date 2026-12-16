const labels = {
  completed: '正常完成', 'completed-degraded': '完成 · 有降级', failed: '执行失败', cancelled: '已取消',
  stalled: '停滞', crashed: '进程异常退出', 'incomplete-evidence': '证据不足',
  foreground: '前台', background: '后台', offscreen: '无窗口',
  single: '单场对照', 'quick-switch': '快速切场', 'full-playback': '完整连播', manual: '交互验证',
  headers: '等待响应头', body: '正文传输', complete: '已接收',
  'playback.progress': '播放中', 'playback.started': '启动播放', 'playback.ended': '自然到尾',
  'selection.finished': '观察完成', 'replay-read': '读取回放', 'replay-parse': '解析回放',
  'map-resolve': '定位地图', 'map-assets': '加载地图', 'scenery-build': '组装场景',
  'vehicle-models': '加载车模', 'shader-prepare': '准备着色器', 'first-frame': '等待首帧',
  'headers-pending': '响应头停滞', 'body-stalled': '正文停滞', 'process-exit': '渲染进程退出',
  'missing-metric': '计数器缺失', minimize: '最小化', 'fail-once': '首次加载失败',
  'load-deadline': '加载超时', 'playback-idle': '播放没有推进', 'renderer-gone': '渲染进程退出',
  'missing-capability': '缺少必要指标', 'user-stop': '用户停止',
  privateCommitBytes: '进程树私有提交', workingSetBytes: '进程树工作集', gpuDedicatedBytes: 'GPU 专用归属',
  gpuSharedBytes: 'GPU 共享归属', jsHeapUsedBytes: 'JS 堆', textures: '纹理数', geometries: '几何体数',
}
const esc = value => String(value ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const num = (value, scale = 1, digits = 1) => Number.isFinite(value) ? (value / scale).toFixed(digits) : '—'
const mb = value => num(value, 1048576)
const label = value => esc(Object.hasOwn(labels, value) ? labels[value] : value)
const runTitle = run => label(run.fault ?? run.scenario) + ' · ' + label(run.settings.mode)
const badge = value => `<span class="tag ${value === 'completed' ? 'ok' : value === 'completed-degraded' ? 'warn' : 'fail'}">${label(value)}</span>`
const table = (heads, rows) => `<div class="scroll"><table><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead>
<tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
const styles = `
:root{--ink:#182e33;--muted:#52686c;--paper:#fff;--border:#dce3df;--accent:#00675c;--wash:#e6f4ef;--warn:#844509;--fail:#a82e26}
*{box-sizing:border-box}body{margin:0;background:#f1f4f1;color:var(--ink);font:15px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,.head{max-width:1240px;margin:auto;padding:24px clamp(14px,3.5vw,44px)}header{background:#143136;color:white;border-top:5px solid #4ad6ad}
header p{color:#c7dad9;margin:5px 0 0}.kicker{letter-spacing:.14em;color:#84e2c6;font-size:12px;font-weight:700}h1{font-size:clamp(24px,3vw,34px);margin:8px 0;line-height:1.3}
h2,h3,h4{line-height:1.4;margin:0 0 10px}h2{font-size:23px}h3{margin-top:24px;font-size:18px}h4{margin-top:18px}
p{margin:8px 0;color:var(--muted)}code{font:13px/1.4 Consolas,monospace;overflow-wrap:anywhere}
article{background:var(--paper);border:1px solid var(--border);border-radius:12px;padding:clamp(14px,2.4vw,28px);margin-bottom:22px}
.flex,nav{display:flex;flex-wrap:wrap;align-items:center;gap:10px}nav{margin:0 0 18px}a{color:var(--accent);text-underline-offset:3px}
nav a{background:white;padding:5px 11px;border:1px solid var(--border);border-radius:6px;text-decoration:none}
.tag{display:inline-block;border-radius:5px;padding:3px 9px;font-size:13px;font-weight:600;vertical-align:middle}.ok{background:var(--wash);color:var(--accent)}.warn{background:#fff1d9;color:var(--warn)}.fail{background:#ffebe9;color:var(--fail)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin:18px 0}.grid div{padding:12px 16px;background:#f2f6f5;border-left:3px solid #288a78}
.grid small{color:var(--muted)}.grid b{display:block;overflow-wrap:anywhere;font-size:clamp(17px,1.65vw,21px)}
.scroll{overflow:auto;max-height:420px;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:14px;white-space:nowrap;text-align:right}
th,td{padding:10px 12px;border-bottom:1px solid var(--border)}th{background:#edf3f1;color:#354e51;position:sticky;top:0;z-index:1}td:first-child,th:first-child{text-align:left}tr:hover{background:#f5faf7}
details{border-top:1px solid var(--border);padding:12px 0}summary{cursor:pointer;color:var(--accent);font-weight:600}
summary:focus-visible,a:focus-visible{outline:3px solid #16887b;outline-offset:4px}.notice{background:#fff6e7;color:#744308;padding:12px 15px;margin:12px 0}
.track{height:9px;background:#e7efec;min-width:150px;border-radius:3px;overflow:hidden}.track i{display:block;height:100%;background:#14786d}
dl{display:grid;grid-template-columns:minmax(90px,1fr) 5fr;gap:8px 18px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}footer{color:var(--muted);font-size:13px;padding:4px 0 30px}
@media(max-width:600px){.grid{grid-template-columns:1fr 1fr;gap:8px}.grid div{padding:9px}main{padding:14px 9px}dl{grid-template-columns:1fr;gap:4px}dd{margin-bottom:8px}}
@media print{body{background:white}header{background:white;color:var(--ink)}nav{display:none}.scroll{max-height:none;overflow:visible}table{font-size:10px;white-space:normal}th,td{padding:4px}}
`

function requestTable(rows) {
  return table(['资源', '场次', '路径', '尝试', '阶段', '已收 / 总字节', '最后进度 ms', '结果'], rows.map(r => [
    `<code>${esc(r.safeRelativePath)}</code>`, esc(r.selectionId), esc(r.transport), esc(r.transportAttempt),
    label(r.phase), esc(r.loadedBytes) + ' / ' + esc(r.totalBytes), num(r.lastProgressAt - r.startedAt), esc(r.reason ?? r.outcome),
  ]))
}

function track(value, max) {
  return `<div class="track"><i style="width:${num(max > 0 ? value * 100 / max : 0)}%"></i></div>`
}

function sceneDetails(s, index) {
  const p = s.lastProgress
  const max = Math.max(1, ...s.stages.map(item => item.atMs))
  const metrics = Object.entries(s.metrics).map(([key, m]) => {
    const fmt = m.unit === 'bytes' ? mb : n => num(n, 1, 0)
    return [label(key), fmt(m.stable.p50), fmt(m.stable.p95), fmt(m.peak?.value), num(m.peak?.atMs, 1000),
      fmt(m.end.value), num(m.end.ageMs, 1000), esc(m.stable.count), num(100 * m.stable.coverage, 1, 0) + '%', esc(m.stable.reason)]
  })
  return `<details id="s-${index}-${s.selectionId}-${s.attempt}">
    <summary>第 ${s.selectionId} 场 · ${esc(s.scene?.mapKey ?? s.inputId)}　尝试 ${s.attempt}　${badge(s.outcome)}</summary>
    <p>清单 SHA-256　<code>${esc(s.expectedReplaySha256)}</code><br>解析 SHA-256　<code>${esc(s.observedReplaySha256)}</code></p>
    <p>来源 ${esc(s.sourceId)} · 会话 ${s.sessionEpoch} · 时钟 ${esc(s.clockSource)} · 起止 ${num(p?.startRawSec, 1, 3)} – ${num(p?.endRawSec, 1, 3)} s · 最后位置 ${num(p?.rawTimeSec, 1, 3)} s · 暂停 ${s.pauseCount} 次 · 跳转 ${s.seekCount} 次</p>
    <p>${s.natural ? '已自然到尾并提交尾帧' : s.naturalRequired ? '缺少自然结束证据' : '短观察'} · ${s.visualSamples} 次画面采样 · ${s.visualChanged ? '画面有变化' : '变化未确认'} · ${s.frames.total} 个播放帧样本</p>
    ${s.invalid ? `<p class="notice">稳定窗口不可比　${esc(s.invalid)}</p>` : ''}
    ${s.issues.length ? `<p class="notice">${s.degradedCount ? '降级' : '可选资源警告'}　${s.issues.map(i => esc(i.key) + ' ' + esc(i.status)).join(' · ')}</p>` : ''}
    <h4>加载时间线</h4>${table(['进入阶段', '距选择 ms', '相对位置'], s.stages.map(item => [esc(item.stage), num(item.atMs), track(item.atMs, max)]))}
    <p>首个有效画面的探针耗时 ${num(s.visual.firstProbeMs)} ms，单独记录。缺少有效采集时间的画面 ${s.visual.missingCaptureTimes} 次。</p>
    ${table(['计时项', '状态', '耗时 ms'], s.spans.map(item => [esc(item.stage), esc(item.status), num(item.durationMs)]))}
    <h4>稳定窗口与全场采样</h4>
    <p>内存以 MiB 显示，纹理和几何体按数量统计。峰值取自同一时刻的采样合计。</p>
    <p>系统采样 ${s.osSamples} 次 · 进程树不完整 ${s.missingTreeTotals} 次 · 逾期 ${s.missedSamples} 次 · 画面探测失败 ${s.visual.misses} 次</p>
    ${table(['指标', 'P50', 'P95', '采样峰值', '峰时 s', '结束前', '距结束 s', '有效样本', '覆盖率', '缺失原因'], metrics)}
    <p>实际提交间隔 P50 / P95 / P99 为 ${[s.frames.stable.p50, s.frames.stable.p95, s.frames.stable.p99].map(n => num(n)).join(' / ')} ms。
    ${s.frames.longFrames.map(f => `≥${f.thresholdMs} ms 有 ${f.count}/${f.denominator} 帧`).join('，')}。</p>
    <p>最后一次任务采样　地图 ${esc(s.work?.map.active)} · 车模 ${esc(s.work?.vehicles.active)} · 场景 ${esc(s.work?.scenePending)} · 解析 worker ${esc(s.work?.canonicalWorkerRequests)}</p>
    ${s.loop ? `<p>渲染循环　回调 ${esc(s.loop.ticks)} 次 · 最后回调阶段 ${label(s.loop.stage)} · 页面 ${esc(s.loop.visibility)} · 页面错误 ${esc(s.loop.errors)} 次</p>` : ''}
    ${s.after ? `<p>释放后 ${num(s.after.atMs, 1000)} 秒，进程树私有提交 ${mb(s.after.privateCommitBytes)} MiB。${s.after.overlapsNext ? '此时正在加载下一场。' : ''}</p>` : ''}
    ${s.profile ? `<p>详细窗口　CPU 帧 P95 ${num(s.profile.cpuFrameMs.p95)} ms · GPU 已计时渲染阶段合计 P95 ${num(s.profile.gpuPassTotalMs.p95)} ms · 待返回 ${s.profile.pending} 帧。详细采集会影响空闲绘制。</p>` : ''}
    ${s.pending.length ? requestTable(s.pending) : ''}
  </details>`
}

function interactionDetails(run, link) {
  if (!run.evidenceCoverage) return run.interaction ? '<p>交互诊断为旧格式，未采集</p>' : ''
  const f = run.primaryFailure, fault = run.faultStatus, c = run.evidenceCoverage
  const later = run.afterFailure?.loadFailure
  const progress = f ? f.lastValidProgress : run.scenes.at(-1)?.lastProgress
  return `<h3>交互诊断</h3>
    ${f ? `<p>首发失败　${esc(f.assertionId)} · ${esc(f.stage)} · ${esc(f.code)} · ${esc(f.observed)} · ${esc(run.diagnosis)}</p>` : ''}
    <p>故障　${esc(fault.reach)} · ${esc(fault.logicalRequestId)} · 释放来源 ${esc(fault.source)}</p>
    <p>最后有效推进　${num(progress?.elapsedReplaySec)} 秒 · 提交序号 ${esc(progress?.renderSequence)}
    ${f ? ' · 失败后观测 ' + num(run.afterFailure.elapsedReplaySec) + ' 秒' : ''}</p>
    ${later ? `<p>断言失败后加载出错　${esc(later.stage)} · ${esc(later.code)} · 序号 ${esc(later.producerSeq)}</p>` : ''}
    <p>原始缺口 ${c.sourceGap ? '有' : '无'} · 白名单省略 ${c.projectionOmitted} · 预算裁剪 ${c.budgetDropped} · 关键记录 ${c.essentialAnchorMissing ? '缺失' : '已保留'}
    ${link ? '<a href="interaction.ndjson">查看事件摘录</a>' : ''}</p>`
}

function renderRun(run, index, runs) {
  const cfg = run.settings, last = run.scenes.at(-1)
  const failed = run.requests.filter(r => r.outcome !== 'completed')
  const max = Math.max(1, ...run.scenes.map(s => s.metrics.privateCommitBytes.stable.p50 ?? 0))
  const issues = run.scenes.reduce((n, s) => n + (s.degradedCount ?? 0), 0)
  return `<article id="r${index}">
  <h2 class="flex">${label(run.interaction?.name ?? run.scenario)} · ${label(cfg.mode)} ${badge(run.outcome)} ${run.synthetic ? '<span class="tag warn">受控故障</span>' : ''}</h2>
  <p><code>${esc(run.runId)}</code>　${esc(cfg.quality)} · ${cfg.speed}× · ${cfg.width} × ${cfg.height} · DPR ${cfg.dpr} · ${esc(cfg.activityPolicy)} · ${esc(cfg.instrumentationProfile)}</p>
  <div class="grid">${[['完成场次', run.completed + ' / ' + run.total], ['最后阶段', last?.lastStage], ['末场已播秒数', num(last?.lastProgress?.elapsedReplaySec)],
    ['停止时在途请求', run.pending.length], ['降级资源', issues], ['事件记录缺口', run.gapCount]].map(([k, v]) => `<div><small>${k}</small><b>${label(v)}</b></div>`).join('')}</div>
  ${run.reason || run.gapCount ? `<div class="notice">${last ? '第 ' + last.selectionId + ' 场 · ' : ''}${label(run.reason ?? '记录不完整')}　${label(run.fault ?? '')}
    ${run.gaps.map(g => esc(g.reason)).join(' · ')}</div>` : ''}
  ${interactionDetails(run, runs.length === 1)}
  ${run.pending.length ? requestTable(run.pending) : ''}
  <h3>逐场播放与资源趋势</h3>
  <p>稳定窗口取相对回放时钟 [5, 15) 秒。柱长表示进程树私有提交中位数，横向滚动可查看全部指标。</p>
  ${table(['场次 / 来源', '结果', '首帧 ms', '首画面 ms', '已播 s', '画面', 'P95 ms', '私有 MiB', '相对趋势', 'GPU 专用 MiB'], run.scenes.map(s => [
    esc(s.selectionId) + ' · ' + esc(s.sourceId), badge(s.outcome), num(s.firstSubmittedMs), num(s.firstVisualMs), num(s.lastProgress?.elapsedReplaySec),
    s.visualChanged ? '变化' : '未确认', num(s.frames.stable.p95), mb(s.metrics.privateCommitBytes.stable.p50),
    s.metrics.privateCommitBytes.stable.p50 == null ? '—' : track(s.metrics.privateCommitBytes.stable.p50, max), mb(s.metrics.gpuDedicatedBytes.stable.p50),
  ]))}
  <h3>场次详情</h3>${run.scenes.map(s => sceneDetails(s, index)).join('')}
  <details><summary>异常与未完成请求　${failed.length} / ${run.requests.length}</summary>${requestTable(failed)}</details>
  <details><summary>运行环境与证据范围</summary><dl>${[
    ['渲染器', last?.scene?.renderer], ['设备', run.machine.cpu], ['系统', run.machine.os], ['Electron', run.machine.electron],
    ['构建', run.build.source + (run.build.modified ? ' · 工作树有改动' : '')], ['内部包', run.build.packageSha256],
    ['WASM', run.build.wasmRelease], ['资产', run.assets?.datasetId], ['资产摘要', run.assets?.digest],
    ['可见 / 聚焦 / 最小化', [run.windows.visible, run.windows.focused, run.windows.minimized].join(' / ') + ' 次，共 ' + run.windows.samples + ' 次采样'],
    ['遮挡调度', run.machine.keepOccludedActive ? '启用 Chromium 遮挡窗口持续调度' : '默认或未知'],
    ['缓存', cfg.cachePolicy], ['系统采样', cfg.sampleMs + ' ms'], ['已确认清理', run.cleanup ? '是' : '未确认'],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>
  </article>`
}

export function renderReport(runs, comparisons) {
  const title = comparisons.length ? '同一回放的运行对照' : '3D 回放诊断报告'
  const matches = comparisons.map(group => `<article><h2>同一回放 · ${group.entries.length} 次观察</h2>
    <code>${esc(group.sha256)}</code><p>${group.comparable ? '已核对构建、设备、资产、采集与渲染条件。' : '条件存在差异或证据不足，仅分列展示。'}</p>
    ${table(['场景', '模式', '场次', '首帧 ms', '首画面 ms', '私有提交 P50 MiB', '帧间隔 P95 ms'], group.entries.map(e => [
      label(e.fault ?? e.scenario), label(e.mode), esc(e.selectionId), num(e.firstSubmittedMs), num(e.firstVisualMs), mb(e.privateCommitBytes), num(e.frameP95Ms),
    ]))}</article>`).join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} · WoTBTools</title><style>${styles}</style></head><body>
<header><div class="head"><div class="kicker">WOTBTOOLS　/　WINDOWS　·　REPLAY LAB</div><h1>${title}</h1>
<p>内部测试构建　·　${runs.length} 个任务　·　离线报告</p></div></header><main>
${runs.length > 1 ? `<nav>${runs.map((run, i) => `<a href="#r${i}">${runTitle(run)}</a>`).join('')}</nav>` : ''}
${matches}${runs.map(renderRun).join('')}
<footer>“—” 表示未取得有效读数。工作集与显存归属可能重复计数。分位数采用最近秩法，按实际提交间隔统计长帧。前台、后台和无窗口结果分别解释，单次增长不能证明泄漏。</footer>
</main></body></html>`.replace(/[ \t]+$/gm, '')
}
