import * as batch from './batch-parse.mjs'
import * as armor from './armor-viewer.mjs'
import * as map from './map-viewer.mjs'
import * as compare from './version-compare.mjs'

export const suites = { 'batch-parse': batch, 'armor-viewer': armor, 'map-viewer': map, 'version-compare': compare }
export const p2 = Object.assign(Object.create(null), ...Object.values(suites).map(s => s.cases))
export const replay = ['startup', 'worker-exit', 'import-and-play', 'select-while-loading', 'cancel-and-reopen',
  'failure-and-retry', 'degraded-retry', 'quality-apply', 'timeout-evidence']

export function select(suite = 'all', name) {
  const cases = { replay, p2: Object.keys(p2), all: [...replay, ...Object.keys(p2)] }
  if (name === 'select-after-ready' && (suite === 'all' || suite === 'replay')) return [name]
  if (!Object.hasOwn(cases, suite) || (name !== undefined && !cases[suite].includes(name))) {
    throw new Error('Unknown suite or case')
  }
  return name ? [name] : cases[suite]
}
