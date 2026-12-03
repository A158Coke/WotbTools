import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Offline asymmetric alpha fixture. Optionally replay the same probe with the original assets.
const directory = process.env.WOTB_CATALOG_IMAGES
const ids = [11057, 12849, 5681, 7297, 19825, 22129]
const crop = { canvas_w: 200, canvas_h: 100, x: 0, y: 0, w: 90, h: 80 }
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="90" height="80"/></svg>'
export function coverResponse(path) {
  const file = path.split('/').at(-1)
  const metadata = file === 'crops.json'
  const flag = directory && /^flag_tutor-tank_(china|european|other)@2x\.webp$/.test(file)
  const badge = directory && /^icon_tank-class_(medium|heavy)@2x\.webp$/.test(file) && existsSync(join(directory, file))
  if (!badge && !flag && !metadata && !ids.some(id => file === id + '.webp')) return null
  const type = metadata ? 'application/json' : directory ? 'image/webp' : 'image/svg+xml'
  const body = directory ? readFileSync(join(directory, file)) : Buffer.from(metadata
    ? JSON.stringify({ icons: Object.fromEntries(ids.map(id => [id, crop])) }) : svg)
  return { responseHeaders: [{ name: 'Content-Type', value: type }], body: body.toString('base64') }
}

export async function checkCovers(page, aligned = true) {
  if (aligned) await page.waitForValue('document.querySelectorAll(".tp-media > img[style*=transform]").length', n => n >= ids.length)
  const results = await page.callWith(async ids => Promise.all(ids.map(async id => {
    const card = document.querySelector('[data-tank-id="' + id + '"]')
    const img = card.querySelector('.tp-media > img')
    img.loading = 'eager'
    await img.decode()
    const canvas = document.createElement('canvas')
    const w = canvas.width = img.naturalWidth, h = canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const pixels = ctx.getImageData(0, 0, w, h).data
    let l = w, t = h, r = 0, b = 0
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!pixels[4 * (y * w + x) + 3]) continue
      l = Math.min(l, x); r = Math.max(r, x + 1)
      t = Math.min(t, y); b = Math.max(b, y + 1)
    }
    const box = img.parentElement.getBoundingClientRect(), rect = img.getBoundingClientRect()
    const scale = Math.min(rect.width / w, rect.height / h)
    const dx = rect.left - box.left + (rect.width - box.width + scale * (l + r - w)) / 2
    const dy = rect.top - box.top + (rect.height - box.height + scale * (t + b - h)) / 2
    const flag = card.querySelector('.tank-cover-flag-crop')
    const background = flag.getBoundingClientRect()
    const centeredFlag = Math.abs(background.left + background.width / 2 - box.left - box.width / 2) < 1 &&
      Math.abs(background.height - box.height) < 1 && background.width >= box.width
    const name = card.querySelector('.tp-card-name')
    const range = document.createRange()
    range.selectNodeContents(name)
    return { id, centeredFlag, dx, dy, width: box.width, height: box.height, visible: r > l && b > t,
      fits: (r - l) * scale <= box.width + 1 && (b - t) * scale <= box.height + 1,
      readable: range.getBoundingClientRect().bottom <= name.getBoundingClientRect().bottom + 1,
      asymmetric: Math.abs(l + r - w) + Math.abs(t + b - h) > 0 }
  })), ids)
  if (directory) console.log(JSON.stringify(results))
  if (!aligned) {
    assert.ok(results.some(row => Math.abs(row.dx) > row.width / 5), 'uncropped negative control must detect the left offset')
    return
  }
  for (const row of results) {
    assert.ok(row.centeredFlag && row.visible && row.asymmetric && row.fits && row.readable &&
      Math.abs(row.width / 1.6 - row.height) < 1 && Math.hypot(row.dx, row.dy) < 1, JSON.stringify(row))
  }
}
