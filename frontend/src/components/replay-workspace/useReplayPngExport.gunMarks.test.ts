// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import zh from '../../locales/zh.json'

const html2canvasMock = vi.fn()
vi.mock('html2canvas', () => ({ default: (...args: unknown[]) => html2canvasMock(...args) }))

const FAKE_ATLAS = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('useReplayPngExport GunMarks cold-cache coordination', () => {
  const origCreateObjectURL = URL.createObjectURL
  const origRevokeObjectURL = URL.revokeObjectURL

  beforeEach(() => {
    vi.resetModules()
    html2canvasMock.mockReset()
    html2canvasMock.mockImplementation(async () => ({
      toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })),
    }))
    URL.createObjectURL = vi.fn(() => 'blob:gun-marks-test')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      cb(0)
      return 1
    })
  })

  afterEach(() => {
    URL.createObjectURL = origCreateObjectURL
    URL.revokeObjectURL = origRevokeObjectURL
    vi.doUnmock('../../assets/gun-marks/gun-marks.png?inline')
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  function createExporter(targetEl: HTMLElement) {
    const error = ref('')
    return {
      error,
      async run() {
        const { useReplayPngExport } = await import('./useReplayPngExport.js')
        const exporter = useReplayPngExport({
          loading: ref(false),
          error,
          isSummaryView: computed(() => false),
          currentSingleIndex: computed(() => 0),
          resp: ref(null),
          aggregateRef: ref(null),
          battleRefs: ref([targetEl]),
          t: (key: string) => key,
          locale: ref('zh'),
          nextTick,
        })
        await exporter.downloadResultPng()
      },
    }
  }

  it('skips loading the GunMarks atlas when the exported region has no gun marks', async () => {
    let importCount = 0
    vi.doMock('../../assets/gun-marks/gun-marks.png?inline', () => {
      importCount++
      return { default: FAKE_ATLAS }
    })
    const host = document.createElement('div')
    host.innerHTML = '<table><tr><td>No marks</td></tr></table>'
    document.body.appendChild(host)

    const { error, run } = createExporter(host)
    await run()

    expect(importCount).toBe(0)
    expect(error.value).toBe('')
    expect(html2canvasMock).toHaveBeenCalledTimes(1)
  })

  it('waits for cold-cache GunMarks atlas load before cloning and passes inline PNG image into html2canvas', async () => {
    let resolveAtlas!: (value: { default: string }) => void
    const atlasGate = new Promise<{ default: string }>(resolve => { resolveAtlas = resolve })
    vi.doMock('../../assets/gun-marks/gun-marks.png?inline', () => atlasGate)

    const { default: GunMarksBadge } = await import('../GunMarksBadge.vue')
    const wrapper = mount(GunMarksBadge, {
      attachTo: document.body,
      props: { marks: 3 },
      global: { plugins: [createI18n({ legacy: false, locale: 'zh', messages: { zh } })] },
    })
    // Cold cache: <svg> exists immediately, <image> has not rendered yet.
    expect(wrapper.find('[data-gun-marks="3"] svg').exists()).toBe(true)
    expect(wrapper.find('image').exists()).toBe(false)

    let capturedHref: string | null = null
    html2canvasMock.mockImplementationOnce(async (clone: HTMLElement) => {
      capturedHref = clone.querySelector('[data-gun-marks="3"] svg image')?.getAttribute('href') ?? null
      return { toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })) }
    })

    const { error, run } = createExporter(wrapper.element.parentElement as HTMLElement)
    const exportPromise = run()
    await Promise.resolve()
    // Export must wait for atlas before calling html2canvas.
    expect(html2canvasMock).not.toHaveBeenCalled()

    resolveAtlas({ default: FAKE_ATLAS })
    await exportPromise

    expect(error.value).toBe('')
    expect(html2canvasMock).toHaveBeenCalledTimes(1)
    expect(capturedHref).toBe(FAKE_ATLAS)
    expect(wrapper.get('image').attributes('href')).toBe(FAKE_ATLAS)
    wrapper.unmount()
  })

  it('fails export instead of emitting a markless PNG when atlas fails, and recovers on retry', async () => {
    let shouldFail = true
    vi.doMock('../../assets/gun-marks/gun-marks.png?inline', async () => {
      if (shouldFail) return Promise.reject(new Error('atlas network failure'))
      return { default: FAKE_ATLAS }
    })

    const { default: GunMarksBadge } = await import('../GunMarksBadge.vue')
    const wrapper = mount(GunMarksBadge, {
      attachTo: document.body,
      props: { marks: 2 },
      global: { plugins: [createI18n({ legacy: false, locale: 'zh', messages: { zh } })] },
    })
    await vi.dynamicImportSettled()
    expect(wrapper.find('image').exists()).toBe(false)

    const { error, run } = createExporter(wrapper.element.parentElement as HTMLElement)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await run()

    expect(html2canvasMock).not.toHaveBeenCalled()
    expect(error.value).toBe('replay.png_export_failed')

    // Retry after network recovery: both the export clone and live GunMarksBadge recover.
    shouldFail = false
    let capturedHref: string | null = null
    html2canvasMock.mockImplementationOnce(async (clone: HTMLElement) => {
      capturedHref = clone.querySelector('[data-gun-marks="2"] svg image')?.getAttribute('href') ?? null
      return { toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })) }
    })
    await run()

    expect(error.value).toBe('')
    expect(html2canvasMock).toHaveBeenCalledTimes(1)
    expect(capturedHref).toBe(FAKE_ATLAS)
    expect(wrapper.get('image').attributes('href')).toBe(FAKE_ATLAS)
    wrapper.unmount()
  })
})
