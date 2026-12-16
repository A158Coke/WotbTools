import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { atomicJson } from './isolation.mjs'
import { readJson } from './config.mjs'
import { validCommand, validStatus } from './contracts.mjs'

const output = value => console.log(JSON.stringify(value))
function status(dir) {
  const row = readJson(join(dir, 'status.json'))
  if (!validStatus(row)) throw new Error('invalid-status')
  const ageMs = Date.now() - Date.parse(row.updated)
  return { ...row, ageMs, stale: row.runExitCode == null && (ageMs < 0 || ageMs > Math.min(row.heartbeatMs, 5000)) }
}

async function control(dir, action, commandId = randomUUID()) {
  const current = status(dir)
  const command = { schemaVersion: current.schemaVersion, runId: current.runId, action, commandId }
  if (!validCommand(command)) throw new Error('invalid-command')
  const base = join(dir, 'control', commandId)
  const request = base + '.command.json', ack = base + '.ack.json'
  if (!existsSync(request)) {
    if (current.runExitCode !== null || current.stale) throw new Error('inactive-run')
    atomicJson(request, command)
  } else if (readJson(request).action !== action) throw new Error('conflicting-command')
  const deadline = performance.now() + current.heartbeatMs + 2000
  while (performance.now() < deadline) {
    if (existsSync(ack)) {
      const result = readJson(ack)
      if (result.result !== 'accepted') {
        output(result)
        return result.result === 'applied' ? 0 : 1
      }
    }
    await delay(150)
  }
  output({ commandId, result: 'unconfirmed' })
  return 1
}

function detached(file) {
  return new Promise((resolve, reject) => {
    const child = fork(import.meta.filename, ['run', '--config', file], {
      detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    })
    child.once('error', reject)
    child.once('exit', code => resolve(code || 2))
    child.once('message', message => {
      output(message)
      child.unref()
      resolve(message.runId ? 0 : 2)
    })
  })
}

async function main() {
  const [action, ...args] = process.argv.slice(2)
  if (action === 'report') {
    const { reportCommand } = await import('./diagnostics/report.mjs')
    return reportCommand(args)
  }
  const { values } = parseArgs({ args, options: {
    run: { type: 'string' }, config: { type: 'string' }, detach: { type: 'boolean' }, 'command-id': { type: 'string' },
  } })
  if (action === 'run' && values.config) {
    const file = resolve(values.config)
    if (values.detach) return detached(file)
    const { supervise } = await import('./supervisor.mjs')
    const result = await supervise(file, message => {
      if (process.send) process.send(message, () => process.disconnect())
      else output(message)
    })
    output(result)
    const { reportCommand } = await import('./diagnostics/report.mjs')
    const code = await reportCommand(['--input', result.dir])
    return result.runExitCode || code
  }
  if (action === 'status' && values.run) { output(status(resolve(values.run))); return 0 }
  if (values.run && ['pause', 'resume', 'stop'].includes(action)) return control(resolve(values.run), action, values['command-id'])
  throw new Error('run --config <file> [--detach] | status/pause/resume/stop --run <directory> | report --input <directory>')
}

try { process.exitCode = await main() } catch (error) {
  const reason = error.code || error.message
  if (process.connected) process.send({ reason }, () => process.disconnect())
  else console.error(reason)
  process.exitCode = 2
}
