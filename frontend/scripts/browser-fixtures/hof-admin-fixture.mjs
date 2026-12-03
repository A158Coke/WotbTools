import { readFileSync } from 'node:fs'

const at = '2026-01-01T00:00:00Z'
const options = Array.from({ length: 12 }, (_, index) => ({
  tankId: 1000 + index, tankName: `Fixture Tank ${index + 1}`, nation: 'UK', type: 'MEDIUM_TANK', tier: 10,
}))

function photo(name) {
  const file = new URL('../../src/assets/theme/' + name, import.meta.url)
  return 'data:image/webp;base64,' + readFileSync(file).toString('base64')
}
const landscape = photo('hero-hof.webp')
const portrait = photo('theme-summer-portrait.webp')
const page = items => ({ items, page: 1, size: 50, totalItems: items.length, totalPages: items.length ? 1 : 0 })
const listRow = (id, mark3) => ({
  id, status: 'PENDING', vehicleId: 385, vehicleName: 'Progetto 65 · Carro da combattimento pesante', nicknameSnapshot: `Pilot_${id}_百场与三环审核_LongUnbrokenPlayerNickname`,
  wotbServer: 'EU', wotbAccountId: 2000 + id, approvedAverageDamage: null, approvedBattleCount: null,
  submittedAt: at, approvedAt: null, deleteReason: null, rejectReason: null,
  replayParseOk: true, replayGameIdMatch: true, replayVehicleMatch: true, replayDistinctBattles: true,
  ...(mark3 ? { claimedAverageDamage: 4100, claimedBattleCount: 100, claimedWinRate: 64, approvedWinRate: null } : {}),
})

export function createHofAdminFixture() {
  const requests = []
  const queues = new Map()
  const countFailures = new Map()
  const countBarriers = new Map()
  function setPendingCounts(hundred, mark3) {
    for (const [domain, count, first] of [['hundred', hundred, 11], ['mark3', mark3, 31]]) {
      const items = Array.from({ length: count }, (_, i) => listRow(first + i, domain === 'mark3'))
      for (const [index, status] of ['CURRENT', 'REJECTED'].entries()) {
        items.push({ ...listRow(first + count + index, domain === 'mark3'), status })
      }
      queues.set(domain, items)
    }
  }
  function setCountFailure(domain, status) { countFailures.set(domain, status) }
  function holdCount(domain) {
    const { promise, resolve } = Promise.withResolvers()
    countBarriers.set(domain, promise)
    return () => { if (countBarriers.get(domain) === promise) countBarriers.delete(domain); resolve() }
  }
  let records, audit
  function reset(recordCount = 3, auditCount = 0) {
    requests.length = 0
    records = Array.from({ length: recordCount }, (_, i) => 71 + i).map(id => ({
      id, accountId: id + 100, nickname: 'Pilot ' + id, tankId: 1011, tankName: 'Fixture Tank 12',
      battleType: 'RANDOM', damageDealt: 3500, mapName: 'erlenberg', version: '11.0', battleTime: at,
      createdAt: at, replayHash: 'a'.repeat(64), replayFileName: 'battle.wotbreplay', replaySize: 32,
      replayUploadedBy: 'fixture', replayAvailable: true,
    }))
    audit = records.slice(0, auditCount).map(({ id, accountId, nickname, tankId, tankName, damageDealt, battleType, replayHash, createdAt }) => ({
      id, recordId: id, accountId, nickname, tankId, tankName, damageDealt, battleType, replayHash, createdAt,
      action: 'DELETE_ENTRY', arenaId: String(id), arenaBonusType: 1, adminUsername: 'Fixture moderator', adminKeycloakUserId: 'fixture-admin',
    }))
    setPendingCounts(7, 5)
    countFailures.clear()
    countBarriers.clear()
  }
  reset()
  function middleware(request, response, next) {
    const { pathname, searchParams } = new URL(request.url, 'http://fixture')
    if (!pathname.startsWith('/api/admin/')) return next()
    const method = request.method
    requests.push({ method, pathname, query: Object.fromEntries(searchParams) })
    function json(value, status = 200) {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    if (method === 'GET' && pathname === '/api/admin/hof/vehicle-options') return json(options)
    if (method === 'GET' && pathname === '/api/admin/hof') {
      const tankId = searchParams.get('tankId')
      return json(page(records.filter(row => !tankId || String(row.tankId) === tankId)))
    }
    if (method === 'GET' && pathname === '/api/admin/hof/audit') return json(page(audit))
    if (method === 'GET' && records.some(row => pathname === '/api/admin/hof/' + row.id + '/replay')) {
      return response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('fixture replay')
    }
    if (method === 'DELETE' && pathname === '/api/admin/hof/71') {
      records = records.filter(row => row.id !== 71)
      return response.writeHead(204).end()
    }
    if (method === 'POST' && pathname === '/api/admin/hof/records/bulk-delete') {
      let body = ''
      request.on('data', chunk => { body += chunk })
      request.on('end', () => {
        if (JSON.stringify(JSON.parse(body).ids) !== '[72,73]') return json({ error: 'unexpected selection' }, 422)
        records = records.filter(row => row.id !== 72)
        json({ requested: 2, deleted: 1, failed: 1, results: [
          { id: 72, deleted: true }, { id: 73, deleted: false, errorCode: 'RECORD_NOT_FOUND' },
        ] })
      })
      return
    }

    if (method === 'GET' && /^\/api\/admin\/hof\/(hundred|mark3)\/submissions\/\d+\/replays\/\d+$/.test(pathname)) {
      return response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('fixture replay')
    }
    const route = /^\/api\/admin\/hof\/(hundred|mark3)\/submissions(?:\/(\d+)(?:\/(replays|approve|reject))?)?$/.exec(pathname)
    if (!route) return json({ error: pathname }, 404)
    const [, domain, id, action] = route
    const rows = queues.get(domain)
    if (!id && method === 'GET') {
      const status = searchParams.get('status')
      const filtered = rows.filter(item => !status || item.status === status)
      if (searchParams.get('size') !== '1' || status !== 'PENDING') return json(page(filtered))
      const size = 1
      const payload = { items: structuredClone(filtered.slice(0, size)), page: 1, size, totalItems: filtered.length, totalPages: filtered.length }
      const failure = countFailures.get(domain)
      void Promise.resolve(countBarriers.get(domain)).then(() => {
        if (response.destroyed) return
        if (failure === 'invalid') return json({ ...payload, totalItems: -1 })
        if (failure) return json({ error: 'count unavailable' }, failure)
        json(payload)
      })
      return
    }
    const row = rows.find(item => String(item.id) === id)
    if (!row) return json({ error: id }, 404)
    const claimed = { claimedAverageDamage: 4100, claimedBattleCount: 100 }
    if (!action && method === 'GET') {
      const proofs = row.id % 10 === 3 ? [] : row.id % 10 === 4 ? ['data:image/png;base64,AA==']
        : domain === 'mark3' ? [landscape, portrait] : [landscape]
      return json({ ...row, ...claimed, approvedBy: null, rejectedAt: null, rejectedBy: null, rejectReasonText: null,
        cancelledAt: null, deletedAt: null, deletedBy: null, deleteReasonText: null,
        ...(domain === 'mark3' ? { proofScreenshots: proofs } : { proofScreenshot: proofs[0] ?? null }) })
    }
    if (action === 'replays' && method === 'GET') {
      return json(Array.from({ length: row.id % 10 === 3 ? 4 : 5 }, (_, index) => ({
        id: 500 + index, slot: index + 1, originalFilename: `20261127_235959_Progetto_65_LongUnbrokenPlayerNickname_europe_desert_training_0123456789abcdef_battle_${index}.wotbreplay`, fileSize: 384032,
        arenaId: String(index), sha256: 'a'.repeat(64), createdAt: at,
      })))
    }
    if ((action === 'approve' || action === 'reject') && method === 'POST' && row.status === 'PENDING') {
      row.status = action === 'approve' ? 'CURRENT' : 'REJECTED'
      return json({ id: row.id, vehicleId: row.vehicleId, vehicleName: row.vehicleName, status: row.status,
        ...claimed, approvedBattleCount: claimed.claimedBattleCount, approvedAverageDamage: claimed.claimedAverageDamage,
        submittedAt: at, approvedAt: at, rejectReason: null, rejectReasonText: null,
        ...(domain === 'mark3' ? { claimedWinRate: 64, approvedWinRate: 64 } : {}) })
    }
    return json({ error: `${method} ${pathname}` }, 405)
  }
  return { middleware, requests, reset, setPendingCounts, setCountFailure, holdCount }
}
