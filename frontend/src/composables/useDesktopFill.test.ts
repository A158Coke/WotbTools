// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_FILL_QUERY, useDesktopFill } from './useDesktopFill.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubMatchMedia(matches: boolean) {
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return { matches, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
  })
  return queries
}

describe('useDesktopFill', () => {
  it('只在宽 ≥768px 且高 ≥700px 时启用固定外壳', () => {
    expect(DESKTOP_FILL_QUERY).toBe('(min-width: 768px) and (min-height: 700px)')
  })

  it('桌面视口返回 true', () => {
    const queries = stubMatchMedia(true)
    expect(useDesktopFill().value).toBe(true)
    expect(queries).toContain(DESKTOP_FILL_QUERY)
  })

  it('手机 / 矮窗口返回 false', () => {
    stubMatchMedia(false)
    expect(useDesktopFill().value).toBe(false)
  })
})
