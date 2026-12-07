export interface InFlightAsset {
  kind: string
  url: string
  startedAt: number
  loaded: number
  total: number
}

export interface CompletedAsset {
  kind: string
  url: string
  durationMs: number
}

export interface LoadDiagnosticsSnapshot {
  substage: string
  inFlightCount: number
  inFlight: InFlightAsset[]
  lastCompleted: CompletedAsset | null
  lastHeartbeatAt: number
}

export interface LoadDiagnosticsTracker {
  reset(): void
  setSubstage(name: string): void
  touch(): void
  track(kind: string, url: string): string
  updateBytes(url: string, loaded: number, total: number): void
  finish(url: string): void
  snapshot(): LoadDiagnosticsSnapshot
  formatTimeoutDetail(stage: string, idleMs?: number): string
}

function compactUrl(raw: string): string {
  if (!raw) return ''
  let path = raw.split('?')[0] ?? raw
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    try { path = new URL(raw).pathname } catch { /* fallback to split */ }
  }
  path = path.replace(/^\/v\/[a-z0-9._-]+(?=\/)/i, '')
  return path.length > 96 ? '...' + path.slice(-93) : path
}

function formatByteAmount(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Math.max(0, Math.round(bytes))} B`
}

function formatTransfer(loaded: number, total: number): string {
  if (total > 0) {
    if (total >= 1024 * 1024) return `${(loaded / (1024 * 1024)).toFixed(1)}/${(total / (1024 * 1024)).toFixed(1)} MB`
    return `${formatByteAmount(loaded)}/${formatByteAmount(total)}`
  }
  return loaded > 0 ? formatByteAmount(loaded) : ''
}

export function createLoadDiagnosticsTracker(now: () => number = () => performance.now()): LoadDiagnosticsTracker {
  let substage = ''
  const inFlight = new Map<string, InFlightAsset>()
  let lastCompleted: CompletedAsset | null = null
  let lastHeartbeatAt = now()

  return {
    reset() { substage = ''; inFlight.clear(); lastCompleted = null; lastHeartbeatAt = now() },
    setSubstage(name: string) { substage = name; lastHeartbeatAt = now() },
    touch() { lastHeartbeatAt = now() },
    track(kind: string, url: string) {
      const key = compactUrl(url) || kind
      const ts = now()
      inFlight.set(key, { kind, url: key, startedAt: ts, loaded: 0, total: 0 })
      lastHeartbeatAt = ts
      return key
    },
    updateBytes(url: string, loaded: number, total: number) {
      const entry = inFlight.get(inFlight.has(url) ? url : compactUrl(url))
      if (entry) { entry.loaded = Number(loaded) || 0; entry.total = Number(total) || 0 }
      lastHeartbeatAt = now()
    },
    finish(url: string) {
      const key = inFlight.has(url) ? url : compactUrl(url)
      const entry = inFlight.get(key)
      const ts = now()
      if (entry) {
        inFlight.delete(key)
        lastCompleted = { kind: entry.kind, url: entry.url, durationMs: Math.max(0, Math.round(ts - entry.startedAt)) }
      }
      lastHeartbeatAt = ts
    },
    snapshot(): LoadDiagnosticsSnapshot {
      return {
        substage, inFlightCount: inFlight.size,
        inFlight: [...inFlight.values()].map((item) => ({ ...item })),
        lastCompleted: lastCompleted ? { ...lastCompleted } : null, lastHeartbeatAt,
      }
    },
    formatTimeoutDetail(stage: string, idleMs?: number): string {
      const idle = typeof idleMs === 'number' && Number.isFinite(idleMs) ? Math.max(0, Math.round(idleMs / 1000)) : null
      const primary = inFlight.values().next().value as InFlightAsset | undefined
      if (primary) {
        const parts: string[] = []
        const transfer = formatTransfer(primary.loaded, primary.total)
        if (transfer) parts.push(transfer)
        parts.push(`inflight=${inFlight.size}`)
        if (idle !== null) parts.push(`idle=${idle}s`)
        return `LOAD_TIMEOUT @ ${primary.kind}: ${primary.url} (${parts.join(', ')})`
      }
      const parts: string[] = []
      if (lastCompleted) parts.push(`last=${lastCompleted.url}`)
      if (idle !== null) parts.push(`idle=${idle}s`)
      const label = substage || stage
      return parts.length ? `LOAD_TIMEOUT @ ${label} (${parts.join(', ')})` : `LOAD_TIMEOUT @ ${label}`
    },
  }
}

const diagnosticsBySignal = new WeakMap<AbortSignal, LoadDiagnosticsTracker>()
export function bindLoadDiagnostics(signal: AbortSignal | undefined, tracker: LoadDiagnosticsTracker): void { if (signal) diagnosticsBySignal.set(signal, tracker) }
export function getLoadDiagnostics(signal: AbortSignal | undefined): LoadDiagnosticsTracker | null { return signal ? (diagnosticsBySignal.get(signal) ?? null) : null }
