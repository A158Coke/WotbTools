// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { activeFullscreenRoot, isElementFullscreen, isPseudoFullscreenElement } from './fullscreen.js'

afterEach(() => {
  document.body.innerHTML = ''
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
})

describe('fullscreen DOM contract', () => {
  it('recognises the pseudo root class', () => {
    const root = document.createElement('div')
    expect(isPseudoFullscreenElement(root)).toBe(false)
    root.classList.add('pb-pseudo-fullscreen')
    expect(isPseudoFullscreenElement(root)).toBe(true)
    expect(isElementFullscreen(root)).toBe(true)
  })

  it('prefers the native fullscreen element, then the pseudo root', () => {
    const native = document.createElement('div')
    const pseudo = document.createElement('div')
    pseudo.classList.add('pb-pseudo-fullscreen')
    document.body.append(native, pseudo)
    expect(activeFullscreenRoot()).toBe(pseudo)
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: native })
    expect(activeFullscreenRoot()).toBe(native)
  })
})
