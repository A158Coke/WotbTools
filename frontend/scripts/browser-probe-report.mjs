import { writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export function browserProbeScenario() {
  if (!process.env.WOTB_PROBE_REPORT) return null
  const scenario = process.env.WOTB_PROBE_SCENARIO
  if (!scenario || !process.env.WOTB_PROBE_CHECKOUT) throw new Error('浏览器探针缺少场景或 checkout')
  return scenario
}

export function writeBrowserProbe(script, name, { failures, infrastructureErrors = [], observations }) {
  if (!browserProbeScenario()) return
  const file = relative(process.env.WOTB_PROBE_CHECKOUT, fileURLToPath(script)).replaceAll('\\', '/')
  const errors = failures.map((message) => ({ name: 'BrowserAssertion', message }))
  const tests = infrastructureErrors.length
    ? []
    : [{ file, name, state: errors.length ? 'failed' : 'passed', errors }]
  writeFileSync(process.env.WOTB_PROBE_REPORT, JSON.stringify({
    schemaVersion: 1, reason: errors.length || infrastructureErrors.length ? 'failed' : 'passed',
    tests, infrastructureErrors, observations,
  }, null, 2))
}
