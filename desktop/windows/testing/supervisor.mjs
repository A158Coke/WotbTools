import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readdirSync, existsSync } from 'node:fs'
import { platform, release, cpus, totalmem, availableParallelism } from 'node:os'
import { schedule, readJson, loadConfig } from './config.mjs'
import { validCommand, validStatus } from './contracts.mjs'
import { collector, identity } from './diagnostics/collector.mjs'
import { checkBuild } from './build.mjs'
import { proof } from './scenarios/proof.mjs'
import { atomicJson, launchJob, openChannel, prepareDirectory, sharingConflict } from './isolation.mjs'
import { playbackBudget, sameOwner, Selection } from './evidence.mjs'

const now = () => performance.now()
const utc = () => new Date().toISOString()

export async function supervise(filename, ready = () => {}, interaction = null) {
  const { runRoot, internalBuild, inputs, task } = loadConfig(filename)
  const build = checkBuild(internalBuild, task)
  const { schemaVersion } = task
  const scenario = schemaVersion === 2 ? proof(task) : null
  let awaitingSample = false, finalBoundary = null
  const { timeouts } = task
  const caseId = interaction?.name ?? task.scenario
  const manual = task.scenario === 'manual' || task.controlMode === 'ui'
  if (interaction && !manual) throw new Error('expected-manual-ui')
  const targets = schedule(task)
  const runId = randomUUID()
  const dir = prepareDirectory(runRoot, runId, task)
  const path = file => join(dir, file)
  const setup = { runId, task, targets, pipe: 'wotb-' + randomUUID(), key: randomUUID() }
  if (interaction) setup.interaction = { ...interaction, internalBuild }
  atomicJson(path('input-map.private.json'), inputs)
  atomicJson(path('task.private.json'), setup)
  atomicJson(path('manifest.json'), {
    schemaVersion, runId, caseId, task, build, targets, started: utc(), synthetic: !!(task.fault || task.fixture),
    interactionDiagnostics: interaction ? { version: 1, availableProcessors: availableParallelism(),
      image: process.env.ImageOS, imageVersion: process.env.ImageVersion } : undefined,
    environment: { platform: platform(), os: release(), cpu: cpus()[0]?.model, ramBytes: totalmem(), power: 'unknown' },
    transport: 'wotbtools://app/agent-assets/', webWriteQueue: 'not-applicable', appLoadWatchdogMs: 120000,
    cache: 'fresh-profile; OS, driver and CDN caches uncontrolled',
  })

  const writer = collector(dir, { runId, caseId, schemaVersion, telemetryMiB: task.telemetryMiB })
  const status = {
    schemaVersion, runId, state: 'preparing', updated: utc(), lastEvent: 'run.started', lastProgress: null,
    selectionId: null, completed: 0, total: interaction && !scenario ? 1 : targets.length, reason: null, runExitCode: null, heartbeatMs: timeouts.hostHeartbeatMs,
  }
  let selected, job, channel, closeJob, interval, terminal, shutdownDeadline, finalizing = false
  let lastStatus = 0, lastHost, lastRenderer, lastChange, lastSample, clientPid, snapshotBlocked = false
  // A fast native sample can arrive before the renderer clock mapping. The
  // sampler already waits for clientPid, so publish it only once we can align.
  let samplerReady = !interaction?.software
  let processes, sampleAgeAtStopMs, hostAgeAtStopMs, lastTick, maxTickGapMs
  let stageDeadline = now() + timeouts.startupMs
  let playing = false, pausedAt = null, degraded = false, hit = false
  let cleanup = false, disposedAt, exited, boundary = 0, imported = false
  let exitAcknowledged = false
  let drainPhase = null
  const commands = new Map()
  const capabilities = new Set()
  const seenCapabilities = new Set()
  function available(name) {
    capabilities.add(name)
    seenCapabilities.add(name)
  }
  const done = Promise.withResolvers()

  function snapshot() {
    status.updated = utc()
    if (!validStatus(status)) throw new Error('invalid-status')
    try {
      atomicJson(path('status.json'), status)
      if (snapshotBlocked && !finalizing) writer.local('status.recovered')
      snapshotBlocked = false
    } catch (error) {
      if (!lastStatus || finalizing || !sharingConflict(error)) throw error
      if (!snapshotBlocked) writer.local('status.busy', { code: error.code })
      snapshotBlocked = true
    }
    lastStatus = now()
  }
  function pulse(stop = false) {
    atomicJson(path('sampling.json'), {
      boundary: ++boundary, owner: identity(selected?.owner),
      clientPid: samplerReady ? clientPid : undefined, processes, stop,
    })
  }
  function ack(command, result) {
    const value = { ...command, result, utc: utc() }
    atomicJson(path('control/' + command.commandId + '.ack.json'), value)
    writer.local('command.' + result, command, selected?.owner)
    if (result !== 'accepted') commands.delete(command.commandId)
  }
  function stop(outcome, reason = null, code = 1) {
    if (terminal) return
    terminal = { outcome, reason, code }
    if (scenario && lastRenderer && lastHost && !['crashed', 'stalled'].includes(outcome)) drainPhase = 'sampler'
    const stoppedAt = now()
    if (lastSample !== undefined) sampleAgeAtStopMs = stoppedAt - lastSample
    if (lastHost !== undefined) hostAgeAtStopMs = stoppedAt - lastHost
    shutdownDeadline = now() + timeouts.shutdownMs
    status.state = 'stopping'
    status.reason = reason
    writer.local('run.stopping', { ...terminal, lastProgress: status.lastProgress }, selected?.owner)
    snapshot()
    pulse(reason === 'host-disconnected' || reason === 'sample-target-exited')
    if (reason !== 'worker-exit') {
      channel?.send({ action: 'shutdown', reason: reason ?? outcome, waitForSampler: !!drainPhase })
    }
  }
  function fatal(error) {
    if (finalizing) return
    const reason = ['evidence-budget', 'event-contract', 'invalid-status'].includes(error.message) ? error.message : 'writer-error'
    if (error.code && error.syscall) {
      try { writer.local('writer.failed', { code: error.code, syscall: error.syscall }) } catch { /* disk failure */ }
    }
    if (!terminal) {
      try { stop('incomplete-evidence', reason) } catch { /* preserve previously flushed evidence */ }
    }
    terminal = { outcome: 'incomplete-evidence', reason, code: 1 }
    shutdownDeadline = Math.min(shutdownDeadline ?? Infinity, now() + 2000)
    closeJob?.()
  }
  function transition(state, event) {
    status.state = state
    status.lastEvent = event
  }

  function completeScenario() {
    if (!lastSample) { awaitingSample = true; return }
    const verdict = scenario.result()
    stop(verdict.outcome, verdict.reason, verdict.code)
  }

  function acceptScenario(row) {
    if (scenario.invalid) return stop('incomplete-evidence', scenario.invalid)
    if (row.event === 'workspace.ready' || row.event === 'subject.started') {
      transition('loading', row.event)
      stageDeadline = now() + timeouts.loadHardMs
    }
    if (row.subjectId) {
      if (row.event === 'subject.started') {
        selected = { owner: identity(row) }
        status.selectionId = row.selectionId
        pulse()
      }
      status.completed = [...scenario.latest.values()].filter(v => v.terminal).length
      status.lastEvent = row.event
      status.lastProgress = { subjectId: row.subjectId, attempt: row.attempt, sessionEpoch: row.sessionEpoch, side: row.side }
    }
    if (row.event === 'task.finished' && !manual) completeScenario()
  }

  function acceptRenderer(row) {
    const { event, payload: p } = row
    lastRenderer = now()
    if (event === 'clock.sync' && !samplerReady && !terminal && !cleanup) {
      samplerReady = true
      pulse()
    }
    scenario?.accept(row)
    if (event === 'cleanup.disposed') {
      disposedAt = now()
      pulse()
      if (scenario && drainPhase === 'sampler') finalBoundary = boundary
      return
    }
    if (event === 'cleanup.finished') {
      cleanup = true
      if (!finalBoundary) pulse(true)
      return
    }
    if (event === 'command.applied') {
      const command = commands.get(p.commandId)
      if (!command) return
      if (command.action === 'pause' && pausedAt === null) {
        pausedAt = now()
        transition('paused', event)
      } else if (command.action === 'resume' && pausedAt !== null) {
        if (playing) stageDeadline += now() - pausedAt
        pausedAt = null
        lastChange = now()
        transition(playing ? 'playing' : 'loading', event)
      }
      ack(command, 'applied')
      snapshot()
      return
    }
    if (terminal) return
    if (scenario) return acceptScenario(row)
    if (event === 'import.started') transition('importing', event)
    if (event === 'import.finished') {
      imported = true
      transition(pausedAt === null ? 'selecting' : 'paused', event)
    }
    if (event === 'selection.requested') {
      const target = manual ? targets.find(item => item.inputId === row.inputId) : targets[status.completed]
      if (!target || !row.selectionId || !row.attempt || row.rendererEpoch !== 1 || !row.sessionEpoch || !row.sourceId ||
          (!manual && (target.selectionId !== row.selectionId || row.attempt !== 1 || row.inputId !== target.inputId))) {
        return stop('failed', 'wrong-selection')
      }
      selected = new Selection(target, identity(row), task, interaction?.name)
      capabilities.clear()
      status.selectionId = row.selectionId
      status.lastProgress = null
      playing = false
      transition('loading', event)
      stageDeadline = now() + timeouts.loadHardMs
      pulse()
    }
    if (event === 'driver.failed') {
      const incomplete = ['progress-unproven', 'visual-unavailable', 'context-lost', 'unverified-scene'].includes(p.reason)
      return stop(incomplete ? 'incomplete-evidence' : 'failed', p.reason)
    }
    if (event === 'task.finished') {
      if (status.completed !== targets.length || !selected?.finished) return stop('incomplete-evidence', 'unfinished-selections')
      if (task.fault && !hit) return stop('failed', 'fault-not-hit')
      if (writer.hasGap() || !lastSample) return stop('incomplete-evidence', 'sampler-gap')
      if (degraded && task.failOnDegraded) return stop('failed', 'degraded')
      return stop(degraded ? 'completed-degraded' : 'completed', null, 0)
    }
    if (!sameOwner(row, selected?.owner)) return
    if (row.replaySha256) selected.owner.replaySha256 = row.replaySha256
    selected.accept(row)
    if (event === 'identity.verified') pulse()
    if (selected.invalid && (!manual || interaction)) return stop('incomplete-evidence', selected.invalid)
    if (event === 'load.stage' && p.stage === 'failed') {
      if (!manual) return stop(p.code === 'LOAD_TIMEOUT' ? 'stalled' : 'failed',
        p.code === 'LOAD_TIMEOUT' ? 'application-watchdog' : 'scene-load-failed')
      transition('waiting-retry', event)
    }
    if (event === 'selection.cancelled' && manual) {
      playing = false
      transition('selecting', event)
      stageDeadline = now() + timeouts.loadHardMs
    }
    if (event === 'scene.degraded') degraded = true
    if (event === 'frame.firstSubmitted') transition('observing', event)
    if ((event === 'playback.paused' || event === 'playback.resumed') && p.progress) status.lastProgress = p.progress
    if (event === 'playback.started') {
      playing = true
      lastChange = now()
      stageDeadline = now() + playbackBudget(task, p)
      transition('playing', event)
      pulse()
    }
    if (event === 'scene.environment' && p.hardware === true) available('hardwareRenderer')
    if (event === 'playback.progress' || event === 'playback.ended') {
      const last = status.lastProgress
      if (p.jsHeapUsedBytes != null) available('jsHeap')
      if (!last || (p.rawTimeSec > last.rawTimeSec && p.renderSequence > last.renderSequence)) lastChange = now()
      status.lastProgress = p
    }
    if (event === 'selection.finished') {
      const problem = selected.problem()
      if (problem || selected.finished) return stop('incomplete-evidence', problem ?? 'duplicate-finish')
      selected.finished = true
      status.completed++
      if (task.requiredCapabilities.some(key => !capabilities.has(key))) return stop('incomplete-evidence', 'missing-capability', 2)
      playing = false
      transition('selecting', event)
      stageDeadline = now() + timeouts.loadHardMs
      pulse()
    }
    if (pausedAt !== null) status.state = 'paused'
    if (!['heartbeat', 'render.samples', 'request.queued'].includes(event)) status.lastEvent = event
  }

  function observe(producer, record) {
    if (finalizing) return
    try {
      if (record.hello) {
        if (producer === 'host') {
          clientPid = record.pid
          lastHost = now()
          pulse()
          if (terminal) channel.send({ action: 'shutdown', reason: terminal.reason })
        }
        writer.local('producer.connected', { producer, pid: record.pid })
        return
      }
      if (record.disconnected) {
        writer.local('producer.disconnected', { producer, partial: record.partial })
        if (!terminal) stop(producer === 'host' ? 'crashed' : 'incomplete-evidence', producer + '-disconnected')
        return
      }
      const row = writer.append(producer, record)
      const { event, payload: p } = row
      if (event === 'clock.sync') {
        const elapsed = Date.now() - Date.parse(row.utc)
        writer.local('clock.mapping', { producer, offsetMs: row.observedMonoMs - row.producerMonoMs,
          uncertaintyMs: Math.abs(elapsed) + 1, method: 'local-utc-receive-bound' })
      }
      if (event === 'fault.hit') hit = true
      if (producer === 'renderer') acceptRenderer(row)
      if (producer === 'windows' && event === 'sampler.targetExited') stop('crashed', 'sample-target-exited')
      // The UI worker outlives Electron. Keep the actual sampled root alive until
      // Windows finishes its last in-flight query and acknowledges the stop pulse.
      if (producer === 'windows' && event === 'sampler.finished' && cleanup && drainPhase === 'sampler') {
        drainPhase = 'host'
        channel.send({ action: 'sampler-finished' })
      }
      if (producer === 'host') {
        lastHost = now()
        if (interaction?.software && event === 'heartbeat' && !terminal && !cleanup &&
            JSON.stringify(p.processes) !== JSON.stringify(processes)) {
          processes = p.processes
          pulse()
        }
        if (event === 'host.closing' && drainPhase === 'host') drainPhase = null
        if (['renderer.gone', 'gpu.gone', 'document.reloaded'].includes(event)) stop('crashed', event.replace('.', '-'))
        if (event === 'host.failed') stop('failed', p.reason)
      }
      if (event === 'process.sample') {
        lastSample = now()
        if (finalBoundary && p.boundary >= finalBoundary) {
          finalBoundary = null
          disposedAt = null
          if (cleanup) pulse(true)
        }
        if (awaitingSample && !terminal) completeScenario()
        if (!sameOwner(row, selected?.owner)) return
        if (p.complete && Number.isSafeInteger(p.treeTotal?.privateCommitBytes)) available('privateCommit')
        if (p.processes.some(item => item.role === 'gpu-process' && item.gpu?.length)) available('gpuMemory')
        if (task.fault?.kind === 'missing-metric' && !hit && p.processes.some(item => item.gpuReason === 'injected')) {
          hit = true
          writer.local('fault.hit', { kind: task.fault.kind })
        }
      }
    } catch (error) { fatal(error) }
  }

  function readCommands() {
    for (const file of readdirSync(path('control'))) {
      if (!/^[a-f0-9-]{36}\.command\.json$/.test(file)) continue
      const commandId = file.slice(0, 36)
      if (commands.has(commandId) || existsSync(path('control/' + commandId + '.ack.json'))) continue
      let c
      try { c = readJson(path('control/' + file), 1024) } catch { c = null }
      if (!validCommand(c) || c.schemaVersion !== schemaVersion || c.runId !== runId || c.commandId !== commandId) {
        atomicJson(path('control/' + commandId + '.ack.json'), { commandId, runId, result: 'rejected' })
        continue
      }
      if (terminal || (c.action !== 'stop' && (scenario || !lastRenderer || commands.size))) { ack(c, 'rejected'); continue }
      commands.set(commandId, c)
      ack(c, 'accepted')
      if (c.action === 'stop') {
        stop('cancelled', 'user-stop', 3)
        ack(c, 'applied')
      } else if (!channel.send(c)) ack(c, 'rejected')
    }
  }
  function tick() {
    try {
      if (terminal) {
        if (disposedAt && now() - disposedAt >= 2000 && !cleanup && !scenario) { pulse(); disposedAt = null }
        if (now() >= shutdownDeadline) { shutdownDeadline = Infinity; closeJob() }
        return
      }
      const tickAt = now()
      if (lastTick !== undefined) maxTickGapMs = Math.max(maxTickGapMs ?? 0, tickAt - lastTick)
      lastTick = tickAt
      readCommands()
      if (interaction && existsSync(path('control/ui-result.json'))) {
        const result = readJson(path('control/ui-result.json'), 16384)
        if (result.runId !== runId || result.name !== caseId || result.schemaVersion !== schemaVersion) return stop('failed', 'invalid-ui-receipt')
        writer.local('interaction.finished', { outcome: result.outcome, phase: result.phase, category: result.category,
          primaryFailure: result.primaryFailure, diagnosis: result.diagnosis, assetCheck: result.assetCheck })
        if (result.outcome !== 'passed') {
          return stop('failed', result.primaryFailure?.code ?? result.primaryFailure?.assertionId ?? result.category ?? 'ui-failure')
        }
        if (!lastSample) return stop('incomplete-evidence', 'missing-job-sample')
        if (task.fault && !hit) return stop('failed', 'fault-not-hit', 2)
        drainPhase = 'sampler'
        if (scenario) return completeScenario()
        if (result.expectedStall) return stop('stalled', 'ui-timeout')
        status.completed = 1
        return stop(degraded ? 'completed-degraded' : 'completed', null, 0)
      }
      if (now() - lastStatus > 1000) snapshot()
      if (lastHost && now() - lastHost > timeouts.hostHeartbeatMs) return stop('stalled', 'host-unresponsive')
      if (lastRenderer && now() - lastRenderer > timeouts.hostHeartbeatMs) return stop('stalled', 'renderer-unresponsive')
      if (lastSample && now() - lastSample > Math.max(task.sampleMs * 3, 15000)) return stop('incomplete-evidence', 'sampler-unresponsive')
      if (pausedAt !== null && (playing || selected?.finished || selected?.submitted || (imported && !selected))) return
      if (now() > stageDeadline) return stop('stalled', playing ? 'playback-deadline' : selected ? 'load-deadline' : 'startup-deadline')
      if (!manual && playing && now() - lastChange > timeouts.progressIdleMs) stop('stalled', 'playback-idle')
    } catch (error) { fatal(error) }
  }
  const interrupt = () => stop('cancelled', 'interrupted', 3)
  function finish(reason) {
    if (finalizing) return
    finalizing = true
    clearInterval(interval)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    channel.close()
    try {
      if (!terminal) terminal = job ? { outcome: 'crashed', reason: 'host-gone', code: 1 }
        : { outcome: 'failed', reason: 'job-preflight', code: 2 }
      const sampling = interaction ? {
        stopReason: terminal.reason, sampleAgeAtStopMs: sampleAgeAtStopMs ?? null,
        hostAgeAtStopMs: hostAgeAtStopMs ?? null, maxTickGapMs: maxTickGapMs ?? null,
      } : undefined
      if (job && task.fault && !hit && terminal.code === 0) {
        terminal = { outcome: 'failed', reason: 'fault-not-hit', code: 2 }
      }
      if (interaction?.name === 'worker-exit' && (!exitAcknowledged || reason !== 'job-closed')) {
        writer.local('diagnostic.gap', { reason: 'worker-job-close-unconfirmed' })
      }
      if (drainPhase) writer.local('diagnostic.gap', { reason: drainPhase + '-stop-unconfirmed' })
      if (scenario && (!terminal.code || terminal.reason === 'subject-failed')) terminal = scenario.result(true)
      if ((!terminal.code || (scenario && terminal.reason === 'subject-failed')) &&
          (!cleanup || exited !== 0 || reason !== 'job-closed' || writer.hasGap())) {
        terminal = { outcome: 'incomplete-evidence', reason: 'unclean-exit', code: 1 }
      }
      for (const command of commands.values()) ack(command, 'rejected')
      writer.local(interaction ? 'worker.gone' : 'host.gone', { exitCode: exited ?? null, reason, cleanup })
      Object.assign(status, { runExitCode: terminal.code, reason: terminal.reason })
      transition(terminal.outcome, 'run.finished')
      writer.local('run.finished', { ...terminal, sampling, completed: status.completed, cleanup, hit, capabilities: [...seenCapabilities] })
      snapshot()
      done.resolve({ dir, ...status })
    } catch (error) { done.reject(error) } finally { writer.close() }
  }

  writer.local('run.started', { total: status.total })
  snapshot()
  pulse()
  channel = await openChannel(setup, observe, fatal)
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  interval = setInterval(tick, 200)
  const exe = interaction ? process.execPath : join(internalBuild, 'runtime/electron.exe')
  const entry = interaction ? createRequire(import.meta.url).resolve('@playwright/test/cli') : join(internalBuild, 'client')
  closeJob = launchJob(dir, exe, entry, message => {
    if (message.kind === 'started') {
      job = message
      writer.local('job.started', message)
      ready({ runId, dir, status: path('status.json') })
    } else if (message.kind === 'exit-acknowledged') {
      exitAcknowledged = Number.isInteger(exited) && message.exitCode === exited
      writer.local('worker.acknowledged', { exitCode: message.exitCode })
    } else if (message.kind === 'exited') {
      exited = message.exitCode
      if (interaction?.name === 'worker-exit') {
        // Preserve any earlier failure. Acknowledge before Job teardown can
        // turn the expected nonzero exit into a sampler disconnect.
        if (!terminal && exited !== 0) stop('crashed', 'worker-exit')
        closeJob()
      }
    }
  }, finish, interaction)
  return done.promise
}
