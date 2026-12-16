import Ajv from 'ajv'
import scenarios from './scenarios/registry.cjs'

// JSON Schema shared by the CLI, the external writer, and offline recovery.
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, required, properties,
})
const integer = (minimum, maximum, value) => ({
  type: 'integer', minimum, maximum, ...(value === undefined ? {} : { default: value }),
})
const choice = (...values) => ({ enum: values, default: values[0] })
const path = { type: 'string', minLength: 1, pattern: '\\S' }
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' }
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' }
const sha = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const count = integer(1, 10000)
const list = (items, maxItems = 10000) => ({ type: 'array', items, minItems: 1, maxItems })
const budget = ms => integer(1000, 86400000, ms)
const common = { schemaVersion: { const: 1 }, runId: uuid }
export const outcomes = ['completed', 'completed-degraded', 'failed', 'stalled', 'crashed', 'cancelled', 'incomplete-evidence']
export const configSchema = object({
  schemaVersion: common.schemaVersion, runRoot: path, internalBuild: path,
  scenario: { enum: ['single', 'quick-switch', 'full-playback', 'manual'] },
  mode: choice('background', 'foreground', 'offscreen'),
  activityPolicy: choice('continuous-test', 'product-default'),
  instrumentationProfile: choice('passive', 'detailed'),
  authMode: choice('local-replay-test-capability'),
  cameraPreset: choice('fixed-default'),
  cachePolicy: choice('fresh-profile'),
  quality: choice('ultra', 'high', 'mid', 'low'),
  speed: choice(1, 0.5, 2, 4, 8),
  rounds: integer(1, 1000, 1),
  replays: list(object({ id, path, sha256: sha }), 100),
  order: list(id),
  quickObserveReplaySeconds: { type: 'number', minimum: 1, maximum: 3600, default: 15 },
  naturalCount: count,
  viewport: { default: {}, ...object({
    width: integer(800, 7680, 1280), height: integer(600, 4320, 720),
    dpr: { type: 'number', minimum: 1, maximum: 3, default: 1 },
  }, []) },
  timeouts: { default: {}, ...object({
    startupMs: budget(120000), loadHardMs: budget(180000), progressIdleMs: budget(30000),
    hostHeartbeatMs: budget(30000), shutdownMs: budget(15000), playbackHardMs: integer(1000, 86400000),
  }, []) },
  onFailure: choice('stop'),
  failOnDegraded: { type: 'boolean', default: false },
  requiredCapabilities: { type: 'array', items: { enum: ['gpuMemory', 'hardwareRenderer', 'jsHeap', 'privateCommit'] }, uniqueItems: true, default: [] },
  sampleMs: integer(1000, 30000, 2000),
  telemetryMiB: integer(1, 4096, 256),
  cacheMiB: integer(64, 4096, 512),
  fault: object({
    kind: { enum: ['headers-pending', 'body-stalled', 'fail-once', 'process-exit', 'missing-metric', 'minimize'] },
    selectionId: integer(1, 10000, 1), attempt: integer(1, 100, 1),
    assetPath: { type: 'string', pattern: '^/[A-Za-z0-9_./-]{1,240}$' },
  }, ['kind']),
}, ['schemaVersion', 'runRoot', 'internalBuild', 'scenario', 'replays', 'order'])

const maybe = schema => ({ anyOf: [schema, { type: 'null' }] })
const mono = { type: 'number', minimum: 0 }
const utc = { type: 'string', pattern: '^[0-9]{4}-.+Z$' }
export const commandSchema = object({ ...common, commandId: uuid, action: { enum: ['pause', 'resume', 'stop'] } })
export const eventSchema = object({
  ...common, caseId: id, selectionId: maybe(count), attempt: maybe(count), inputId: maybe(id),
  sourceId: maybe(id), replaySha256: maybe(sha), rendererEpoch: maybe(count), sessionEpoch: maybe(count),
  producer: { enum: ['supervisor', 'host', 'renderer', 'windows'] },
  producerSeq: { type: 'integer', minimum: 1 }, producerMonoMs: mono, observedMonoMs: mono, utc,
  event: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9.]{0,63}$' }, payload: { type: 'object' },
})
export const statusSchema = object({
  ...common, updated: utc, state: id, selectionId: maybe(count), lastEvent: eventSchema.properties.event,
  runExitCode: maybe(integer(0, 3)), reason: maybe(id), lastProgress: maybe({ type: 'object' }),
  completed: integer(0, 10000), total: count, heartbeatMs: integer(1000, 86400000),
})
const ajv = new Ajv({ useDefaults: true, ownProperties: true })
const v2 = { const: 2 }
const commonOptions = Object.fromEntries(['runRoot', 'internalBuild', 'mode', 'activityPolicy', 'authMode',
  'cachePolicy', 'viewport', 'sampleMs', 'telemetryMiB', 'cacheMiB'].map(key => [key, configSchema.properties[key]]))
const requestFault = object({
  kind: { enum: ['headers-pending', 'body-stalled', 'fail-once'] },
  selectionId: count, attempt: integer(1, 100, 1), assetPath: configSchema.properties.fault.properties.assetPath,
  side: { enum: ['from', 'to'] },
}, ['kind', 'selectionId', 'assetPath'])
const scenarioValidators = new Map(Object.entries(scenarios.registry).map(([scenario, spec]) => {
  const options = scenario === 'batch-parse' ? {} : scenario === 'version-compare' ? { fault: requestFault } : {
    ...(scenario === 'map-viewer' && { quality: choice('high', 'low', 'mid', 'ultra') }),
    staticMs: integer(1000, 60000, 5000), fault: requestFault,
  }
  const schema = object({
    ...commonOptions, ...options, ...spec.properties,
    schemaVersion: v2, scenario: { const: scenario }, controlMode: choice('automatic', 'ui'),
    timeouts: { default: {}, ...object({ startupMs: budget(120000), loadHardMs: budget(180000),
      hostHeartbeatMs: budget(30000), shutdownMs: budget(15000) }, []) },
  }, ['schemaVersion', 'scenario', 'runRoot', 'internalBuild', ...spec.required])
  return [scenario, ajv.compile(schema)]
}))
export function validateScenario(config) {
  const validate = scenarioValidators.get(config.scenario)
  if (!validate) throw new Error('unsupported-scenario')
  if (!validate(config)) throw new Error('invalid-config ' + validate.errors[0].instancePath + ' ' + validate.errors[0].keyword)
  const subjects = scenarios.subjects(config)
  if (new Set(subjects.map(t => t.id)).size !== subjects.length) throw new Error('duplicate-subject')
  const fault = config.fault
  if (fault?.assetPath && (fault.assetPath.includes('..') || fault.selectionId > subjects.length ||
      (config.scenario === 'version-compare') !== !!fault.side)) throw new Error('invalid-fault')
  scenarios.registry[config.scenario].validate?.(config)
}
const v2Owner = {
  subjectKind: maybe({ enum: Object.keys(scenarios.registry) }), subjectId: maybe(id),
  side: maybe({ enum: ['from', 'to'] }),
}
export const validScenarioEvent = ajv.compile(object({ ...eventSchema.properties, schemaVersion: v2, ...v2Owner }))
export const validConfig = ajv.compile(configSchema)
export const validCommand = ajv.compile(object({ ...commandSchema.properties, schemaVersion: { enum: [1, 2] } }))
export const validEvent = ajv.compile(eventSchema)
export const validStatus = ajv.compile(object({ ...statusSchema.properties, schemaVersion: { enum: [1, 2] } }))
