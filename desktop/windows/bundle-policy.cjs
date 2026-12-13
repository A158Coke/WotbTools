const { readFileSync, realpathSync } = require('node:fs')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { validateConfig } = require('./runtime-policy.cjs')

const digest = bytes => createHash('sha256').update(bytes).digest('base64')
const manifestName = 'windows-security-manifest.json'
const pages = Object.freeze(['index.html', 'silent-check-sso.html'])
const encode = value => JSON.stringify(value, null, 2) + '\n'

function readConfig(app) {
  const bytes = readFileSync(join(app, 'runtime-config.json'))
  return { config: validateConfig(JSON.parse(bytes)), configHash: digest(bytes) }
}
const runtime = readConfig(__dirname)

function validHash(value) {
  return typeof value === 'string' && Buffer.from(value, 'base64').length === 32 &&
    Buffer.from(value, 'base64').toString('base64') === value
}

function loadBundle(app, profile) {
  // Match fs.promises.realpath in serveBundle, including Windows 8.3 path expansion.
  const root = realpathSync.native(join(app, 'ui'))
  const pkg = JSON.parse(readFileSync(join(app, 'package.json')))
  const source = JSON.parse(readFileSync(join(root, 'version.json'))).buildCommit
  const raw = readFileSync(join(app, manifestName), 'utf8')
  const manifest = JSON.parse(raw)
  const { documents } = manifest
  const { configHash } = app === __dirname ? runtime : readConfig(app)
  if (!['windows-login', 'hosted', 'offline'].includes(profile) ||
      (pkg.windowsLogin === true) !== (profile === 'windows-login') ||
      (pkg.windowsRelease && (profile !== 'windows-login' || pkg.windowsRelease.source !== source)) ||
      typeof source !== 'string' || !/^[a-f0-9]{40}$/.test(source) ||
      !documents || JSON.stringify(Object.keys(documents)) !== JSON.stringify(pages) ||
      raw !== encode({ schemaVersion: 1, profile, buildCommit: source, configHash, documents })) {
    throw new Error('Invalid Windows security manifest, configuration or build identity')
  }
  // Canonical serialization also rejects duplicate JSON keys.
  for (const page of pages) {
    const entry = documents[page]
    const hashes = entry?.inlineScriptHashes
    if (!validHash(entry?.sha256) || !Array.isArray(hashes) || !hashes.every(validHash) ||
        new Set(hashes).size !== hashes.length || Object.keys(entry).length !== 2) {
      throw new Error('Invalid Windows security manifest entry: ' + page)
    }
    Object.freeze(hashes)
    Object.freeze(entry)
  }
  return Object.freeze({ root, documents: Object.freeze(documents) })
}

module.exports = { config: runtime.config, readConfig, digest, manifestName, pages, encode, loadBundle }
