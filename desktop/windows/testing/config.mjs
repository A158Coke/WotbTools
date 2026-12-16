import { createHash } from 'node:crypto'
import { openSync, readFileSync, closeSync, fstatSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { validateReplaySelection, MAX_REPLAY_FILE_BYTES } from '../../../frontend/src/utils/replayUpload.ts'
import { validConfig, validateScenario } from './contracts.mjs'
import scenarios from './scenarios/registry.cjs'

export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
export function readJson(file, limit = 1024 * 1024) {
  if (statSync(file).size > limit) throw new Error('json-size')
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function inspect(file) {
  const fd = openSync(file.path, 'r')
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_REPLAY_FILE_BYTES) throw new Error('input-size')
    if (hash(readFileSync(fd)) !== file.sha256) throw new Error('input-digest')
    return { size: stat.size, lastModified: Math.floor(stat.mtimeMs), name: basename(file.path) }
  } finally {
    closeSync(fd)
  }
}

function scenarioConfig(config, base) {
  validateScenario(config)
  const { runRoot, internalBuild, ...task } = config
  const inputs = (task.files ?? []).map(item => {
    const file = { ...item, path: resolve(base, item.path) }
    const metadata = inspect(file)
    if (metadata.size !== item.size) throw new Error('input-size')
    return { ...file, ...metadata }
  })
  if (!validateReplaySelection(inputs).valid) throw new Error('invalid-replay-selection')
  if (inputs.length) {
    const keys = inputs.map(f => JSON.stringify([f.name, f.size, f.lastModified]))
    if (new Set(keys).size !== inputs.length) throw new Error('ambiguous-import')
    task.files = inputs.map(({ inputId, size, sha256 }) => ({ inputId, size, sha256 }))
  }
  return { runRoot: resolve(base, runRoot), internalBuild: resolve(base, internalBuild), inputs, task }
}

export function loadConfig(filename) {
  const config = readJson(filename)
  if (config.schemaVersion === 2) return scenarioConfig(config, dirname(resolve(filename)))
  if (!validConfig(config)) {
    const { instancePath, keyword } = validConfig.errors[0]
    throw new Error('invalid-config ' + instancePath + ' ' + keyword)
  }
  const { rounds, scenario, replays, order, naturalCount, fault } = config
  if (order.length * rounds > 10000 ||
      (scenario === 'single' && (order.length !== 1 || replays.length !== 1)) ||
      (naturalCount && (scenario !== 'full-playback' || naturalCount > order.length))) throw new Error('invalid-schedule')
  if (fault && (['headers-pending', 'body-stalled', 'fail-once'].includes(fault.kind) !== !!fault.assetPath ||
    fault.assetPath?.includes('..') || (scenario !== 'manual' && fault.selectionId > rounds * order.length))) {
    throw new Error('invalid-fault')
  }
  const ids = new Map()
  const digests = new Set()
  const fileKeys = new Set()
  const base = dirname(resolve(filename))
  const inputs = replays.map(({ id, path, sha256 }, index) => {
    if (ids.has(id) || digests.has(sha256)) throw new Error('duplicate-input')
    const inputId = 'replay-' + String(index + 1).padStart(3, '0')
    ids.set(id, inputId)
    digests.add(sha256)
    const file = { id, inputId, path: resolve(base, path), sha256 }
    const metadata = inspect(file)
    const key = JSON.stringify([metadata.name, metadata.size, metadata.lastModified])
    if (fileKeys.has(key)) throw new Error('ambiguous-import')
    fileKeys.add(key)
    return { ...file, ...metadata }
  })
  if (!validateReplaySelection(inputs).valid) throw new Error('invalid-replay-selection')
  const schedule = order.map(id => {
    if (!ids.has(id)) throw new Error('unknown-input')
    return ids.get(id)
  })
  const { runRoot, internalBuild, ...options } = config
  return {
    runRoot: resolve(base, runRoot), internalBuild: resolve(base, internalBuild), inputs,
    task: { ...options, replays: inputs.map(({ inputId, size, sha256 }) => ({ inputId, size, sha256 })), order: schedule },
  }
}

export function schedule(task) {
  if (task.schemaVersion === 2) return scenarios.subjects(task).map((t, i) => ({ subjectId: t.id, selectionId: i + 1 }))
  return Array.from({ length: task.rounds * task.order.length }, (_, index) => {
    const position = index % task.order.length
    const inputId = task.order[position]
    return {
      selectionId: index + 1, inputId, round: Math.floor(index / task.order.length) + 1,
      expectedReplaySha256: task.replays.find(file => file.inputId === inputId).sha256,
      natural: task.scenario === 'full-playback' && position < (task.naturalCount ?? task.order.length),
    }
  })
}
