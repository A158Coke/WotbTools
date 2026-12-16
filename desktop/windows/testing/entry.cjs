const { app, ipcMain, Menu } = require('electron')
const { readFileSync } = require('node:fs')
const { open } = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { dirname, join } = require('node:path')
const { connect } = require('node:net')
const { createInterface } = require('node:readline')
const { start } = require('../hosted.cjs')
const { production } = require('../desktop-config.cjs')
const { createTransport } = require('./diagnostics/transport.cjs')
const { route, capabilities } = require('./scenarios/registry.cjs')

const fail = () => app.exit(1)
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
const arg = process.argv.indexOf('--task')
if (arg < 0 || !require('../package.json').internalReplayLab) throw new Error('Internal task required')
const taskFile = process.argv[arg + 1]
const dir = dirname(taskFile)
const { runId, pipe, key, task, targets } = JSON.parse(readFileSync(taskFile))
const inputs = JSON.parse(readFileSync(join(dir, 'input-map.private.json')))
const appId = 'com.wotbtools.replaylab'
app.setName('WoTBTools Replay Lab')
app.setPath('temp', join(dir, 'tmp'))
app.setPath('crashDumps', join(dir, 'crashes'))
app.setAppLogsPath(join(dir, 'logs'))
app.commandLine.appendSwitch('force-device-scale-factor', String(task.viewport.dpr))
app.commandLine.appendSwitch('disk-cache-size', String(task.cacheMiB * 1048576))
app.commandLine.appendSwitch('no-error-dialogs')
// Electron can report visible while Windows occlusion suppresses every animation callback.
// This Chromium test switch changes window scheduling only, never the scene's draw conditions.
const keepOccludedActive = task.mode !== 'offscreen' && task.activityPolicy === 'continuous-test'
if (keepOccludedActive) app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

const socket = connect('\\\\.\\pipe\\' + pipe)
socket.on('error', fail)
socket.on('close', fail)
socket.write(JSON.stringify({ producer: 'host', key, pid: process.pid }) + '\n')
let sequence = 0, lost = 0, stopping = false, connected = false, waitForSampler = false
let window, heartbeat, pendingCommand
const observations = require('./observations.cjs').observations(task)
const send = record => {
  const line = JSON.stringify(record) + '\n'
  if (socket.writableLength > 2 ** 20 || Buffer.byteLength(line) > 262144) { lost++; return }
  socket.write(line)
}
function emit(event, payload = {}, owner = null) {
  send({ producerSeq: ++sequence, producerMonoMs: performance.now(), utc: new Date().toISOString(), event, owner, payload })
}
emit('clock.sync')
const transport = createTransport(task.fault, emit, observations.owner, task)
if (task.fault) emit('fault.armed', { ...task.fault })

function close() {
  clearInterval(heartbeat)
  transport.abort('teardown')
  emit('host.closing', { pending: transport.pending(), lost })
  socket.off('close', fail)
  socket.end(() => app.exit(0))
}
function command(message) {
  if (message.action === 'sampler-finished') {
    if (stopping && waitForSampler) close()
    return
  }
  if (!['pause', 'resume', 'shutdown'].includes(message.action)) return
  if (message.action === 'shutdown') {
    stopping = true
    waitForSampler = message.waitForSampler === true
    transport.abort('shutdown')
    if (!connected || window?.isDestroyed() || window.webContents.isCrashed()) return close()
  }
  if (!connected) pendingCommand = message
  else window.webContents.send('replay-lab:control', message)
}
createInterface({ input: socket }).on('line', data => command(JSON.parse(data)))

function attach(siteWindow) {
  window = siteWindow
  const contents = window.webContents
  Menu.setApplicationMenu(null)
  const owns = event => !contents.isDestroyed() && event.sender === contents &&
    event.senderFrame === contents.mainFrame && /^wotbtools:\/\/app\/(?:[?#]|$)/.test(event.senderFrame.url)
  const seen = new Set()
  ipcMain.handle('replay-lab:connect', event => {
    if (connected || !owns(event)) throw new Error('unavailable')
    connected = true
    if (pendingCommand) command(pendingCommand)
    // File metadata remains inside this instance. It disambiguates identical bytes after FileDrop sorting.
    const pageTask = task.files ? { ...task, files: inputs.map(({ inputId, size, sha256, name, lastModified }) =>
      ({ inputId, size, sha256, name, lastModified })) } : task
    return { runId, task: pageTask, targets, capabilities }
  })
  let reading = false
  ipcMain.handle('replay-lab:read', async (event, inputId) => {
    const input = inputs.find(file => file.inputId === inputId)
    if (!owns(event) || !connected || stopping || reading || !input || seen.has(inputId) ||
        task.scenario === 'manual' || task.controlMode === 'ui') {
      throw new Error('unavailable')
    }
    reading = true
    seen.add(inputId)
    try {
      const handle = await open(input.path, 'r')
      try {
        if ((await handle.stat()).size !== input.size) throw new Error()
        const bytes = new Uint8Array(input.size)
        const { bytesRead } = await handle.read(bytes)
        if (bytesRead !== input.size || createHash('sha256').update(bytes).digest('hex') !== input.sha256 ||
            !owns(event) || stopping) throw new Error()
        return { bytes: bytes.buffer, name: input.name, lastModified: input.lastModified }
      } finally { await handle.close() }
    } catch { throw new Error('input-changed') } finally { reading = false }
  })
  ipcMain.on('replay-lab:observation', (event, record) => {
    if (!connected || !owns(event) || !record || typeof record.event !== 'string') return
    let observation
    try { observation = observations.receive(record) } catch {
      emit('host.failed', { reason: 'renderer-contract' })
      return
    }
    send(observation)
    const { owner } = observation
    if (owner && ['session.released', 'selection.cancelled', 'subject.terminal', 'map.released', 'armor.released'].includes(observation.event)) {
      transport.abort('selection-released', owner.sessionEpoch)
    }
    const fault = task.fault
    if (fault && owner && fault.selectionId === owner.selectionId && fault.attempt === owner.attempt &&
        record.event === 'playback.started' && ['process-exit', 'minimize'].includes(fault.kind)) {
      emit('fault.hit', { kind: fault.kind }, owner)
      if (fault.kind === 'process-exit') contents.forcefullyCrashRenderer()
      else window.minimize()
    }
    if (record.event === 'cleanup.finished' && stopping && !waitForSampler) close()
  })

  contents.on('did-start-navigation', (_, url, inPlace, mainFrame) => {
    if (connected && mainFrame && !inPlace) emit('document.reloaded')
  })
  contents.on('render-process-gone', (_, { reason, exitCode }) => emit('renderer.gone', { reason, exitCode }))
  app.on('child-process-gone', (_, { type, reason, exitCode }) => {
    if (type === 'GPU') emit('gpu.gone', { reason, exitCode })
  })
  if (task.mode === 'offscreen') contents.setFrameRate(60)
  else window.showInactive()
  emit('host.environment', {
    electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node,
    viewport: window.getContentSize(), offscreen: contents.isOffscreen(), keepOccludedActive,
    frameRateCap: contents.isOffscreen() ? contents.getFrameRate() : null,
    sandbox: contents.getLastWebPreferences().sandbox, isolated: contents.getLastWebPreferences().contextIsolation,
  })
  app.getGPUInfo('basic').then(info => emit('host.gpu', {
    devices: info.gpuDevice.map(({ active, deviceId, vendorId, driverVersion }) => ({ active, deviceId, vendorId, driverVersion })),
  })).catch(() => emit('host.gpu', { devices: null }))
  heartbeat = setInterval(() => {
    if (window.isDestroyed()) return
    if (lost) { const count = lost; lost = 0; emit('diagnostic.gap', { reason: 'host-backpressure', count }) }
    emit('heartbeat', {
      visible: window.isVisible(), minimized: window.isMinimized(), focused: window.isFocused(), occluded: 'unknown',
      pending: transport.pending(), processes: app.getAppMetrics().map(({ pid, creationTime, type }) => ({ pid, creationTime, type })),
    })
  }, 1000)
}

start({
  desktop: production, visible: task.mode === 'foreground', dataPath: join(dir, 'profile'),
  instance: {
    appId, route: route(task), ...task.viewport, offscreen: task.mode === 'offscreen',
    backgroundThrottling: task.activityPolicy === 'product-default',
    preload: join(__dirname, 'preload.cjs'), attach, transport,
  },
}).then(result => result.onlineReady).catch(() => {
  emit('host.failed', { reason: 'startup-failed' })
  socket.end(fail)
})
