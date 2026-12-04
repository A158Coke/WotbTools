const { createHash } = require('node:crypto')
const { realpath, readFile, stat } = require('node:fs/promises')
const { extname, isAbsolute, relative, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json' }

function isDownloadPage(path) {
  return /^\/download(?:\/(?:android|windows))?\/?$/.test(path)
}

async function serveBundle(root, request, fetchFile) {
  const url = new URL(request.url)
  if (url.protocol !== 'wotbtools:' || url.host !== 'app' || url.username || url.password) return new Response(null, { status: 403 })
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
  let path
  try { path = decodeURIComponent(url.pathname) } catch { return new Response(null, { status: 400 }) }
  if (/[\\:\u0000]/.test(path) || path.split('/').some(part => part === '..' || part === '.')) return new Response(null, { status: 403 })
  // 现有页面通过 history 路由刷新，只有浏览器请求 HTML 文档才回退到入口。
  const wantsHtml = request.headers.get('accept')?.includes('text/html')
  if (path === '/' || (wantsHtml && (path === '/sponsor' || isDownloadPage(path)))) path = '/index.html'
  try {
    const target = await realpath(resolve(root, '.' + path))
    const rel = relative(root, target)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return new Response(null, { status: 403 })
    if (!(await stat(target)).isFile()) return new Response(null, { status: 404 })
    const ext = extname(target).toLowerCase()
    if (ext === '.html') {
      const html = await readFile(target, 'utf8')
      const hashes = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].filter(match => match[1].trim())
        .map(match => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'")
      const csp = ["default-src 'none'", ["script-src 'self' 'wasm-unsafe-eval'", ...hashes].join(' '),
        "style-src 'self' 'unsafe-inline'", "connect-src 'self' blob: https://wotbtools.com https://assets.wotbtools.com",
        "img-src 'self' data: blob: https://assets.wotbtools.com https://wotbtools.com", "font-src 'self' data:",
        "worker-src 'self' blob:", "media-src 'self' blob:", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'none'"].join('; ')
      return new Response(request.method === 'HEAD' ? null : html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp } })
    }
    const file = await fetchFile(pathToFileURL(target).href)
    const headers = new Headers(file.headers)
    if (types[ext]) headers.set('Content-Type', types[ext])
    headers.set('X-Content-Type-Options', 'nosniff')
    if (request.method === 'HEAD') await file.body?.cancel()
    return new Response(request.method === 'HEAD' ? null : file.body, { status: file.status, headers })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return new Response(null, { status: 404 })
    throw error
  }
}
module.exports = { serveBundle, isDownloadPage }
