const { serveBundle } = require('./protocol.cjs')

// Public CDN data needs no cookies or credentials. Use streaming HTTPS first,
// retaining Chromium's system network settings as a fallback on connection failure.
async function fetchAsset(url, options, systemFetch, nativeFetch = fetch) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    return await nativeFetch(url, { ...options, signal: AbortSignal.any([options.signal, controller.signal]) })
  } catch {
    options.signal.throwIfAborted()
    return systemFetch(url, options)
  } finally {
    clearTimeout(timer)
  }
}

// Keep executable resources in the package. Forward only data, without browser cookies,
// proxy redirects, or a renderer-selected upstream. Both roots are pinned by the host.
async function serveOnline(bundle, request, fetchFile, roots, send = fetch, observer) {
  const url = new URL(request.url)
  const api = url.pathname.startsWith('/api/')
  const asset = url.pathname.startsWith('/agent-assets/')
  if (!api && !asset) return serveBundle(bundle, request, fetchFile)
  const reject = status => new Response(null, { status })
  if (api && observer && !observer.allowApi(request)) return reject(403)
  if (url.protocol !== 'wotbtools:' || url.host !== 'app' || url.username || url.password ||
      /%2f|%5c|%2e|\\/i.test(url.pathname)) return reject(403)
  if (!['GET', 'HEAD'].includes(request.method) &&
      !(api && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method))) return reject(405)

  const target = new URL(api ? roots.site : roots.assets)
  target.pathname = asset ? url.pathname.slice('/agent-assets'.length) : url.pathname
  target.search = url.search
  const headers = new Headers()
  for (const name of ['accept', 'range', ...(api ? ['authorization', 'content-type', 'content-encoding'] : [])]) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name))
  }
  try {
    const options = { method: request.method, headers, body: request.body,
      duplex: 'half', credentials: 'omit', redirect: 'error', signal: request.signal }
    const trace = asset && observer?.request(request, target, send)
    const upstream = asset ? await fetchAsset(target, options, trace?.system ?? send, trace?.native) : await send(target, options)
    const output = new Headers({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox" })
    const responseHeaders = ['content-type', 'content-range', 'accept-ranges', 'retry-after', 'content-disposition']
    if (api) responseHeaders.push('x-tournament-csv-import', 'x-tournament-default-rules')
    for (const name of responseHeaders) {
      if (upstream.headers.has(name)) output.set(name, upstream.headers.get(name))
    }
    if (asset && !upstream.headers.has('content-encoding') && upstream.headers.has('content-length')) {
      output.set('Content-Length', upstream.headers.get('content-length'))
    }
    return new Response(upstream.body, { status: upstream.status, headers: output })
  } catch {
    return reject(502)
  }
}
module.exports = { serveOnline }
