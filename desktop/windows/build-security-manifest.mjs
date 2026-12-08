import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'parse5'
import policy from './bundle-policy.cjs'

const { digest, encode, readConfig, manifestName, pages, loadBundle } = policy

export function inlineHashes(bytes) {
  const hashes = new Set()
  function visit(node) {
    if (node.tagName === 'script') {
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]))
      const type = (attrs.type ?? '').trim().toLowerCase()
      if (type === 'application/json' || type === 'application/ld+json') return
      if (!['', 'module', 'text/javascript', 'application/javascript'].includes(type)) {
        throw new Error('Unsupported script type: ' + type)
      }
      if (!Object.hasOwn(attrs, 'src')) {
        const text = node.childNodes.map(child => child.value).join('')
        if (text) hashes.add(digest(text))
      }
    }
    node.childNodes?.forEach(visit)
  }
  visit(parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  return [...hashes].sort()
}

function generate(ui, configDir, profile, buildCommit) {
  const files = readdirSync(ui, { recursive: true }).filter(file => /\.html?$/i.test(file)).sort()
  if (JSON.stringify(files) !== JSON.stringify(pages)) throw new Error('Unexpected UI HTML inventory: ' + files)
  const documents = {}
  for (const file of pages) {
    const bytes = readFileSync(join(ui, file))
    documents[file] = { sha256: digest(bytes), inlineScriptHashes: inlineHashes(bytes) }
  }
  return encode({ schemaVersion: 1, profile, buildCommit, configHash: readConfig(configDir).configHash, documents })
}

export function stageSecurity(dist, app, profile, source) {
  const expected = generate(dist, import.meta.dirname, profile, source)
  for (const file of ['runtime-config.json', 'runtime-policy.cjs', 'bundle-policy.cjs']) {
    copyFileSync(join(import.meta.dirname, file), join(app, file))
  }
  writeFileSync(join(app, manifestName), expected, { flag: 'wx' })
  verifySecurity(app, profile, source, expected)
  return expected
}

export function verifySecurity(app, profile, source, expected) {
  const { root } = loadBundle(app, profile)
  if (readFileSync(join(app, manifestName), 'utf8') !== expected || generate(root, app, profile, source) !== expected) {
    throw new Error('Packaged Windows security manifest or UI differs from build inputs')
  }
  for (const file of ['runtime-policy.cjs', 'bundle-policy.cjs']) {
    if (!readFileSync(join(app, file)).equals(readFileSync(join(import.meta.dirname, file)))) {
      throw new Error('Packaged policy differs: ' + file)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [dist, app, profile] = process.argv.slice(2)
  const source = JSON.parse(readFileSync(join(dist, 'version.json'))).buildCommit
  if (profile === 'windows-login') {
    const { verifyPreviewDist } = await import('./verify-preview-dist.mjs')
    verifyPreviewDist(dist, source, '--windows-login')
  }
  stageSecurity(dist, app, profile, source)
}
