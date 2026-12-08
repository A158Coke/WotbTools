import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const LOCALE_URLS_VIRTUAL_ID = 'virtual:locale-bundle/urls'
const LOCALE_URLS_RESOLVED_ID = '\0virtual:locale-bundle/urls'
const LOCALE_DEV_PREFIX = '/@wotb-locale/'
const LOCALE_CODES = ['zh', 'en', 'ru']
const LOCALE_CODE_SET = new Set(LOCALE_CODES)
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
  if (!LOCALE_CODE_SET.has(locale)) throw new Error(`Unsupported locale bundle: ${locale}`)
  let merged = JSON.parse(readFileSync(resolve(LOCALES_DIR, `${locale}.json`), 'utf8'))
  for (const file of OVERLAY_LOCALE_FILES) {
    const overlay = JSON.parse(readFileSync(resolve(LOCALES_DIR, file), 'utf8'))
    merged = mergeLocaleNode(merged, overlay[locale])
  }
  return merged
}

export function localeBundlesPlugin() {
  let isBuild = false
  let isTest = false
  return {
    name: 'wotb-locale-bundles',
    configResolved(config) {
      isBuild = config.command === 'build'
      isTest = Boolean(process.env.VITEST)
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next()
        const pathname = (req.url || '').split('?')[0]
        if (!pathname.startsWith(LOCALE_DEV_PREFIX) || !pathname.endsWith('.json')) return next()
        const code = pathname.slice(LOCALE_DEV_PREFIX.length, -'.json'.length)
        if (!LOCALE_CODE_SET.has(code)) return next()
        const payload = JSON.stringify(buildLocaleBundle(code))
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(req.method === 'HEAD' ? undefined : payload)
      })
    },
    resolveId(id) {
      return id === LOCALE_URLS_VIRTUAL_ID ? LOCALE_URLS_RESOLVED_ID : null
    },
    load(id) {
      if (id !== LOCALE_URLS_RESOLVED_ID) return null
      if (isBuild && !isTest) {
        const entries = LOCALE_CODES.map(code => {
          const refId = this.emitFile({
            type: 'asset',
            name: `locale-${code}.json`,
            originalFileName: `virtual:locale-bundle/locale-${code}.json`,
            source: JSON.stringify(buildLocaleBundle(code)),
          })
          return `  ${code}: import.meta.ROLLUP_FILE_URL_${refId},`
        })
        return `export const LOCALE_URLS = Object.freeze({\n${entries.join('\n')}\n})\nexport const INLINE_LOCALES = null\n`
      }
      const urlEntries = LOCALE_CODES.map(code => `  ${code}: ${JSON.stringify(`${LOCALE_DEV_PREFIX}${code}.json`)},`)
      if (isTest) {
        const inlineEntries = LOCALE_CODES.map(code =>
          `  ${code}: () => JSON.parse(${JSON.stringify(JSON.stringify(buildLocaleBundle(code)))}),`,
        )
        return [
          `export const LOCALE_URLS = Object.freeze({\n${urlEntries.join('\n')}\n})`,
          `export const INLINE_LOCALES = Object.freeze({\n${inlineEntries.join('\n')}\n})`,
        ].join('\n') + '\n'
      }
      return `export const LOCALE_URLS = Object.freeze({\n${urlEntries.join('\n')}\n})\nexport const INLINE_LOCALES = null\n`
    },
    handleHotUpdate({ file, server }) {
      const rel = relative(LOCALES_DIR, file)
      if (!rel || rel.startsWith('..') || isAbsolute(rel) || !rel.endsWith('.json')) return
      server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}
