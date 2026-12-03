import { createRequire } from 'node:module'
import { join } from 'node:path'
import { problem } from './identity.mjs'

export function libraries(root) {
  const require = createRequire(join(root, 'frontend/package.json'))
  try { return { yaml: require('yaml'), match: require('picomatch') } }
  catch { throw problem('dependency_not_ready', 'Prepare frontend dependencies with pnpm install --frozen-lockfile in frontend') }
}

export function routes(lib, source, changes, gate) {
  const doc = lib.yaml.parseDocument(source)
  let unsupported = false
  lib.yaml.visit(doc, (_, node) => { if (node.anchor || node.tag || lib.yaml.isAlias(node)) unsupported = true })
  if (unsupported || doc.errors.length || doc.warnings.length || !lib.yaml.isMap(doc.contents))
    throw problem('invalid_rules', 'Expected simple owner lists without aliases, tags or duplicate keys', 3)
  const filters = doc.toJS()
  const expected = Object.keys(lib.yaml.parse(gate).jobs.changes.outputs).sort()
  if (!expected.length || JSON.stringify(Object.keys(filters).sort()) !== JSON.stringify(expected))
    throw problem('invalid_rules', 'Owner keys differ from CI changes outputs', 3)
  const hits = {}
  for (const [owner, patterns] of Object.entries(filters)) {
    if (!Array.isArray(patterns) || !patterns.length) throw problem('invalid_rules', owner, 3)
    for (const pattern of patterns) {
      if (typeof pattern !== 'string' || !pattern || pattern.startsWith('!'))
        throw problem('invalid_rules', 'Unsupported filter for ' + owner, 3)
      const matches = lib.match(pattern, { dot: true, strictBrackets: true })
      for (const change of changes) if (matches(change.path)) (hits[owner] ??= []).push({ ...change, pattern })
    }
  }
  return hits
}

