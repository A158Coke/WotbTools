
export const LABEL_LINE_H = Object.freeze({ tank: 16, player: 16 })
export const LABEL_PAD_Y = 0
export const LABEL_GAP_PX = 2
export const IDENTITY_TO_COMBAT_GAP_PX = 8
export const TANK_SHIFT_MAX_PX = 24
const PLAYER_MAX_WIDTH_PX = 110
const TANK_MAX_WIDTH_PX = 150
export const CHAR_WIDTH_FACTOR = 0.56
const WIDE_CHAR_RE = /[\u2E80-\u2EFF\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
export const LABEL_PAD_X = 8

export const MARKER_CORE_PX = 30
export const HP_BAR_W_PX = 48
export const HP_HUD_H_PX = 20
export const HP_HUD_GAP_PX = 4
export const RECORDER_BADGE_PX = 7
export const RECORDER_GAP_PX = 5
// VehicleMarker rotates the fixed-size badge 45° about its centre.
const RECORDER_DIAGONAL_PX = RECORDER_BADGE_PX * Math.SQRT2
export const SELECTED_MARK_W_PX = 10
export const SELECTED_MARK_H_PX = 9
export const SELECTED_NAME_GAP_PX = 3
export const DESTROYED_X_PX = 30

export const LABEL_LANES_PX = Object.freeze([0, -10, 10, -20])

export const LABEL_OCCLUDED_OPACITY = 0.35

export function estimateLabelWidth(text, fontSizePx, maxWidthPx = Infinity) {
  if (text == null || text === '') return 0
  let w = LABEL_PAD_X
  for (const ch of String(text)) {
    w += WIDE_CHAR_RE.test(ch) ? fontSizePx : fontSizePx * CHAR_WIDTH_FACTOR
  }
  return Math.min(w, maxWidthPx)
}

function overlaps(a, b) {
  return !!a && !!b
    && a.x < b.x + b.w && a.x + a.w > b.x
    && a.y < b.y + b.h && a.y + a.h > b.y
}

function overlapArea(a, b) {
  if (!overlaps(a, b)) return 0
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return Math.max(0, w) * Math.max(0, h)
}

function moved(box, dy) {
  return box ? { ...box, y: box.y + dy } : null
}

export function computeLabelLayout(items, opts = {}) {
  const showTank = opts.showTank !== false
  const showPlayer = opts.showPlayer === true
  const vw = opts.viewportW || Infinity
  const vh = opts.viewportH || Infinity
  const coreSize = Number.isFinite(opts.coreSize) && opts.coreSize > 0 ? opts.coreSize : MARKER_CORE_PX
  const margin = 60
  const result = new Map()
  if (!Array.isArray(items)) return result

  const tankH = LABEL_LINE_H.tank + LABEL_PAD_Y
  const playerH = LABEL_LINE_H.player + LABEL_PAD_Y
  const identityBlockH = (showTank ? tankH : 0) + (showPlayer ? playerH : 0)

  for (const it of items) {
    if (!it || it.accountId == null || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue
    if (it.x < -margin || it.x > vw + margin || it.y < -margin || it.y > vh + margin) {
      result.set(it.accountId, {
        coreBox: null, selectedBox: null, destroyedBox: null, recorderBox: null,
        tankBox: null, tankDy: 0, blockHidden: false,
        playerBox: null, playerConflict: false, hpBox: null, hpHidden: false,
      })
      continue
    }

    const itemCoreSize = Number.isFinite(it.coreSize) && it.coreSize > 0 ? it.coreSize : coreSize
    const coreHalf = itemCoreSize / 2
    const markerTop = it.y - coreHalf
    const coreBox = { x: it.x - coreHalf, y: markerTop, w: itemCoreSize, h: itemCoreSize }
    const destroyedBox = it.destroyed === true
      ? { x: it.x - DESTROYED_X_PX / 2, y: it.y - DESTROYED_X_PX / 2, w: DESTROYED_X_PX, h: DESTROYED_X_PX }
      : null
    const recorderBox = it.recorder === true
      ? { x: it.x - RECORDER_DIAGONAL_PX / 2,
        y: it.y + (it.markerHeight ?? itemCoreSize) / 2 + RECORDER_GAP_PX - RECORDER_DIAGONAL_PX / 2,
        w: RECORDER_DIAGONAL_PX, h: RECORDER_DIAGONAL_PX }
      : null

    const hpRendered = it.hpRendered === true
    const hpText = it.hpDisplayText || ''
    const hpW = hpRendered ? Math.max(it.hpBoxW ?? HP_BAR_W_PX,
      estimateLabelWidth(hpText || '—', 10, 80)) : 0
    const hpH = hpRendered ? (it.hpBoxH ?? HP_HUD_H_PX) : 0
    const combatTop = hpRendered && hpW > 0
      ? markerTop - LABEL_GAP_PX - hpH
      : markerTop - LABEL_GAP_PX
    const hpBox = hpRendered && hpW > 0
      ? { x: it.x - hpW / 2, y: combatTop, w: hpW, h: hpH }
      : null

    const identityBottom = combatTop - (it.hpRing === true ? 0 : IDENTITY_TO_COMBAT_GAP_PX)
    const identityTop = identityBottom - identityBlockH
    const tankExtra = Number.isFinite(it.tankNameExtraWidth) ? Math.max(0, it.tankNameExtraWidth) : 0
    const tankW = showTank ? estimateLabelWidth(it.tankName, 10, TANK_MAX_WIDTH_PX) + tankExtra : 0
    const tankBox = showTank && tankW > 0
      ? { x: it.x - tankW / 2, y: identityBottom - tankH, w: tankW, h: tankH }
      : null
    const playerW = showPlayer && it.playerName
      ? estimateLabelWidth(it.playerName, 9, PLAYER_MAX_WIDTH_PX) : 0
    const playerBox = showPlayer && playerW > 0
      ? { x: it.x - playerW / 2, y: identityTop, w: playerW, h: playerH }
      : null

    const selectedBox = it.selected === true
      ? { x: it.x - SELECTED_MARK_W_PX / 2, y: identityTop - SELECTED_NAME_GAP_PX - SELECTED_MARK_H_PX, w: SELECTED_MARK_W_PX, h: SELECTED_MARK_H_PX }
      : null

    result.set(it.accountId, {
      accountId: it.accountId, x: it.x, y: it.y, selected: it.selected === true,
      coreBox, selectedBox, destroyedBox, recorderBox,
      tankBox, tankDy: 0, blockHidden: false,
      playerBox, playerConflict: false, hpBox, hpHidden: false,
    })
  }

  const ordered = [...result.values()]
    .filter(entry => entry.tankBox || entry.playerBox || entry.hpBox)
    .sort((a, b) => a.y - b.y || String(a.accountId).localeCompare(String(b.accountId)))
  const placed = []

  for (const entry of ordered) {
    const boxes = [entry.tankBox, entry.playerBox, entry.hpBox].filter(Boolean)
    const top = Math.min(...boxes.map(box => box.y))
    const bottom = Math.max(...boxes.map(box => box.y + box.h))
    let anchorBottom = entry.coreBox.y + entry.coreBox.h
    if (entry.recorderBox) anchorBottom = Math.max(anchorBottom, entry.recorderBox.y + entry.recorderBox.h)
    const stackTop = entry.recorderBox && entry.selectedBox ? Math.min(top, entry.selectedBox.y) : top
    const below = anchorBottom + LABEL_GAP_PX - stackTop
    // Keep the unit at its true projected position. Put its label below it when
    // the upper map edge would cut the name and there is room on the other side.
    const baseDy = entry.y >= 0 && top < 0 && bottom + below <= vh ? below : 0
    let bestDy = baseDy
    let bestScore = Number.POSITIVE_INFINITY

    for (const offset of LABEL_LANES_PX) {
      if (entry.recorderBox && baseDy > 0 && offset < 0) continue
      const laneDy = baseDy + offset
      if (entry.y >= 0 && entry.y <= vh && (top + laneDy < 0 || bottom + laneDy > vh)) continue
      const candidateBoxes = boxes.map(box => moved(box, laneDy))
      let score = 0
      for (const candidate of candidateBoxes) {
        for (const other of placed) {
          for (const obstacle of [other.tankBox, other.playerBox, other.hpBox]) {
            score += overlapArea(candidate, obstacle)
          }
        }
      }
      if (score < bestScore) {
        bestScore = score
        bestDy = laneDy
        if (score === 0) break
      }
    }

    entry.tankDy = bestDy
    // Anchor a flipped recorder label by its leading edge. Its rendered height
    // can change with names, HP and equipment while the badge stays fixed.
    if (entry.recorderBox && baseDy > 0) entry.labelTopFromCenter = top + bestDy - entry.y
    entry.tankBox = moved(entry.tankBox, bestDy)
    entry.playerBox = moved(entry.playerBox, bestDy)
    entry.hpBox = moved(entry.hpBox, bestDy)
    entry.selectedBox = moved(entry.selectedBox, bestDy)
    entry.blockHidden = false
    entry.playerConflict = false
    entry.hpHidden = false
    placed.push(entry)
  }

  return result
}
