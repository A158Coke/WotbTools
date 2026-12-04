import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const LOCALE_VIRTUAL_PREFIX = 'virtual:locale-bundle/'
const LOCALE_RESOLVED_PREFIX = '\0virtual:locale-bundle/locale-'
const LOCALE_CODES = new Set(['zh', 'en', 'ru'])
const LOCALES_DIR = fileURLToPath(new URL('../src/locales', import.meta.url))
const OVERLAY_LOCALE_FILES = ['feature-messages.json', 'tournament-messages.json', 'creator-messages.json']

function mergeLocaleNode(base, addition) {
  const result = { ...base }
  for (const [key, value] of Object.entries(addition || {})) {
    const existing = base?.[key]
    result[key] = value !== null && typeof value === 'object' && !Array.isArray(value)
      && existing !== null && typeof existing === 'object' && !Array.isArray(existing)
      ? mergeLocaleNode(existing, value)
      : value
  }
  return result
}

export function buildLocaleBundle(locale) {
  if (!LOCALE_CODES.has(locale)) throw new Error(`Unsupported locale bundle: ${locale}`)
  let merged = JSON.parse(readFileSync(resolve(LOCALES_DIR, `${locale}.json`), 'utf8'))
  for (const file of OVERLAY_LOCALE_FILES) {
    const overlay = JSON.parse(readFileSync(resolve(LOCALES_DIR, file), 'utf8'))
    merged = mergeLocaleNode(merged, overlay[locale])
  }
  return merged
}

export function localeBundlesPlugin() {
  return {
    name: 'wotb-locale-bundles',
    resolveId(id) {
      if (!id.startsWith(LOCALE_VIRTUAL_PREFIX)) return null
      const locale = id.slice(LOCALE_VIRTUAL_PREFIX.length)
      return LOCALE_CODES.has(locale) ? `${LOCALE_RESOLVED_PREFIX}${locale}` : null
    },
    load(id) {
      if (!id.startsWith(LOCALE_RESOLVED_PREFIX)) return null
      const locale = id.slice(LOCALE_RESOLVED_PREFIX.length)
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(buildLocaleBundle(locale)))})\n`
    },
    handleHotUpdate({ file, server }) {
      const rel = relative(LOCALES_DIR, file)
      if (!rel || rel.startsWith('..') || isAbsolute(rel) || !rel.endsWith('.json')) return
      const modules = [...LOCALE_CODES]
        .map(code => server.moduleGraph.getModuleById(`${LOCALE_RESOLVED_PREFIX}${code}`))
        .filter(Boolean)
      return modules.length ? modules : undefined
    },
  }
}
