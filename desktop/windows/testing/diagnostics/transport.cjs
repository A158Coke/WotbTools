const { randomUUID } = require('node:crypto')
const now = () => performance.now()

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

function stalledBody(signal) {
  let sent = false
  return new Response(new ReadableStream({
    pull(controller) {
      if (sent) return waitForAbort(signal)
      sent = true
      controller.enqueue(new Uint8Array([1, 2, 3, 4]))
    },
  }), { headers: { 'content-type': 'application/octet-stream', 'content-length': '64' } })
}

function createTransport(fault, emit, resolveOwner, task = {}) {
  const fixture = task.fixture === 'compare-v1' ? require('../scenarios/compareFixture.cjs').compareFixture : null
  const pending = new Map()
  let injected = false, lease
  const allowApi = request => request.method === 'GET' && new URL(request.url).pathname === '/api/health' &&
    !request.headers.has('authorization')
  function request(request, target, systemFetch) {
    const token = request.headers.get('x-replay-trace')
    const match = /^(\d{1,6})-(\d{1,10})$/.exec(token)
    const bound = match ? resolveOwner(Number(match[1])) : task.schemaVersion === 2 ? resolveOwner() : null
    const side = task.scenario === 'version-compare' &&
      ['from', 'to'].find(key => target.pathname.startsWith('/v/' + task[key].dataset + '/'))
    const owner = bound && side ? { ...bound, side } : bound
    const logicalRequestId = match ? token : randomUUID()
    const path = target.pathname
    const safeRelativePath = /^\/[a-zA-Z0-9._/-]{1,240}$/.test(path) ? path : null
    const shared = /^\/(?:v\/[^/]+\/)?(?:index\.json|version\.json|data\/)/.test(path)
    const inject = !injected && fault && owner && fault.selectionId === owner.selectionId &&
      fault.attempt === owner.attempt && (!fault.side || fault.side === owner.side) && path === fault.assetPath
    const controller = new AbortController()
    // A native headers timeout ends one attempt. The injected logical request
    // still owns its cancellation until fallback finishes or the caller leaves.
    const sourceAbort = () => cancel('client-abort')
    function release(source) {
      if (lease?.controller !== controller) return
      const record = lease
      lease = undefined
      request.signal.removeEventListener('abort', sourceAbort)
      emit('fault.released', { logicalRequestId, source }, record.owner)
    }
    function cancel(source) {
      controller.abort({ codeName: source })
      release(source)
    }
    if (inject) {
      injected = true
      lease = { controller, cancel, owner: Object.freeze({ ...owner }), logicalRequestId }
      emit('fault.hit', { kind: fault.kind, logicalRequestId, safeRelativePath }, lease.owner)
      request.signal.addEventListener('abort', sourceAbort, { once: true })
      if (request.signal.aborted) sourceAbort()
    }
    function wrap(transport, send, attempt) {
      return async (url, options) => {
        // Releasing the logical request also covers the gap between native and system attempts.
        controller.signal.throwIfAborted()
        if (inject && lease?.controller !== controller) throw new Error('fault-released')
        const signal = AbortSignal.any([controller.signal, options.signal])
        const trace = {
          logicalRequestId, requestId: logicalRequestId + ':' + attempt, transport, transportAttempt: attempt, safeRelativePath,
          scope: !owner ? 'uncorrelated' : shared ? 'shared' : 'selection',
          assetKind: safeRelativePath?.replace(/^\/v\/[^/]+/, '').split('/')[1] ?? 'unknown',
          startedAt: now(), headersAt: null, firstByteAt: null, lastByteAt: null, bodyCompleteAt: null,
          loadedBytes: 0, totalBytes: null, httpStatus: null, cacheSource: 'desktop-no-store',
          outcome: 'pending', reason: null,
        }
        let reader
        const end = (outcome, reason = null) => {
          if (!pending.delete(trace.requestId)) return
          signal.removeEventListener('abort', abort)
          emit('request.end', { ...trace, outcome, reason, endedAt: now() }, owner)
          if (inject && !(transport === 'native' && outcome === 'timed-out')) release(reason ?? outcome)
        }
        const abort = () => {
          const timeout = !controller.signal.aborted && !request.signal.aborted
          end(timeout ? 'timed-out' : 'cancelled', timeout ? 'native-timeout' : controller.signal.reason?.codeName ?? 'client-abort')
          void reader?.cancel().catch(() => {})
        }
        pending.set(trace.requestId, controller)
        emit('request.start', { ...trace }, owner)
        signal.addEventListener('abort', abort, { once: true })
        try {
          signal.throwIfAborted()
          let response
          if (inject && fault.kind === 'headers-pending') response = await waitForAbort(signal)
          else if (inject && fault.kind === 'body-stalled') response = stalledBody(signal)
          else if (inject && fault.kind === 'fail-once') response = new Response(null, { status: fixture ? 404 : 503 })
          else if (fixture) {
            const bytes = fixture(path)
            response = bytes ? new Response(bytes, { headers: { 'content-length': String(bytes.length),
              'content-type': path.endsWith('.json') ? 'application/json' : 'application/octet-stream' } })
              : new Response(null, { status: 404 })
          }
          else response = await send(url, { ...options, signal })
          trace.headersAt = now()
          trace.httpStatus = response.status
          const length = response.headers.get('content-length')
          if (length !== null && !response.headers.has('content-encoding') && /^\d+$/.test(length)) trace.totalBytes = Number(length)
          emit('request.headers', { ...trace }, owner)
          const finish = () => {
            trace.bodyCompleteAt = now()
            end(response.ok ? 'completed' : 'failed', response.ok ? null : 'http-' + response.status)
          }
          if (!response.body) { finish(); return response }
          reader = response.body.getReader()
          let lastUpdate = -Infinity
          const body = new ReadableStream({
            async pull(sink) {
              try {
                const { value, done } = await reader.read()
                if (done) { finish(); sink.close(); return }
                trace.lastByteAt = now()
                trace.firstByteAt ??= trace.lastByteAt
                trace.loadedBytes += value.byteLength
                if (trace.lastByteAt - lastUpdate >= 500) {
                  lastUpdate = trace.lastByteAt
                  emit('request.bytes', { ...trace }, owner)
                }
                sink.enqueue(value)
              } catch (error) {
                end('failed', 'body-error')
                sink.error(error)
              }
            },
            cancel() {
              end('cancelled', 'body-cancelled')
              controller.abort()
              return reader.cancel().catch(() => {})
            },
          }, { highWaterMark: 0 })
          return new Response(body, { status: response.status, headers: response.headers })
        } catch (error) {
          if (signal.aborted) abort()
          else end('failed', 'transport-error')
          throw error
        }
      }
    }
    return { native: wrap('native', fetch, 1), system: wrap('system', systemFetch, 2) }
  }

  function abort(reason, sessionEpoch) {
    if (lease && (sessionEpoch === undefined || lease.owner.sessionEpoch === sessionEpoch)) lease.cancel(reason)
    if (sessionEpoch === undefined) {
      for (const controller of pending.values()) controller.abort({ codeName: reason })
    }
  }
  return { request, allowApi, abort, pending: () => pending.size }
}
module.exports = { createTransport }
