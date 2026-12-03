const { createServer } = require('node:http')
const { randomBytes } = require('node:crypto')
const { callback } = require('./desktop-config.cjs')

const random = () => randomBytes(32).toString('base64url')

// Bind before launching the browser. Only the originating process owns this transaction.
function browserReturn({ endpoint, fields, logout, issuer, open, signal }) {
  const state = random()
  const target = new URL(logout ? 'logout' : 'login', callback)
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ ...fields, state,
    [logout ? 'post_logout_redirect_uri' : 'redirect_uri']: target.href }).toString()
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    let settled = false
    function finish(value, error) {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      server.close()
      if (error) reject(error)
      else resolve(value)
    }
    const abort = () => finish(null, signal.reason)
    const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
      const respond = (status, message) => {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
          Connection: 'close' })
        res.end(message)
      }
      const params = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1))
      if (settled || signal.aborted || req.method !== 'GET' || req.headers.host !== target.host ||
          !req.url.startsWith(target.pathname + '?') ||
          [...params.keys()].length !== new Set(params.keys()).size || params.get('state') !== state ||
          ((!logout || params.has('iss')) && params.get('iss') !== issuer) ||
          (params.has('code') && params.has('error')) ||
          (!params.has('error') && (logout ? params.has('code') : !params.get('code')))) {
        return respond(400, '此请求无效或已过期。请回到 WoTBTools。')
      }
      respond(200, '已收到浏览器返回。请回到 WoTBTools 查看结果，可以关闭此页。')
      if (params.has('error')) {
        const denied = !logout && params.get('error') === 'access_denied'
        finish(null, denied ? null : new Error('Authorization did not complete'))
      } else finish(logout ? true : params.get('code'))
    })
    signal.addEventListener('abort', abort, { once: true })
    server.on('error', error => finish(null, error))
    server.listen(Number(target.port), target.hostname, () => {
      if (settled) return server.close()
      Promise.resolve().then(() => open(url.href)).catch(error => finish(null, error))
    })
  })
}

function cancelOnPageExit(contents, cancel) {
  // Electron 45 puts navigation flags on the event. Its legacy second argument is a URL.
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) cancel()
  })
  contents.on('render-process-gone', cancel)
}

module.exports = { browserReturn, random, cancelOnPageExit }
