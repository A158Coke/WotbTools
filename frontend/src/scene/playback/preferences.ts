import { QUALITY_PRESETS } from './quality.js'

export function boolPref(key: string, urlKey: string, dflt: boolean): boolean {
  try {
    const usp = new URLSearchParams(location.search)
    if (usp.has(urlKey)) return usp.get(urlKey) !== '0'
    const v = localStorage.getItem(key)
    return v == null ? dflt : v === '1'
  } catch (e) { return dflt }
}

export function persistBoolPref(key: string, on: boolean): void {
  try { localStorage.setItem(key, on ? '1' : '0') } catch (_) {}
}


export function isQualityKey(key: string): key is keyof typeof QUALITY_PRESETS {
  return Object.hasOwn(QUALITY_PRESETS, key)
}

export function resolveQualityKey(): keyof typeof QUALITY_PRESETS {
  const usp = new URLSearchParams(location.search)
  let q = (usp.get('q') || '').toLowerCase()
  if (!isQualityKey(q)) { try { q = localStorage.getItem('pb_quality') || '' } catch (e) {} }
  let quality: keyof typeof QUALITY_PRESETS
  if (isQualityKey(q)) quality = q
  else {
    const tauri = window.__TAURI__
    const mobile = !!tauri || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    quality = mobile ? 'mid' : 'high'
  }
  try { localStorage.setItem('pb_quality', quality) } catch (e) {}
  return quality
}
