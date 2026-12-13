// @vitest-environment happy-dom
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { describe, expect, it, vi } from 'vitest'
import { assetProvider } from '../../scene/assetProvider.js'
import ArmorAppearanceControls from './ArmorAppearanceControls.vue'
import ArmorAppearanceDialog from './ArmorAppearanceDialog.vue'

describe('armor appearance picker', () => {
  it('uses an opaque pulse-mask swatch while keeping native icons and ordinary swatches', async () => {
    const animation = { isAnimated: true, aniMask: true }
    const indexes: Record<string, unknown> = {
      '/camouflage/index.json': {
        schema: 1, profile: 'runtime',
        items: ['masked', 'ordinary', 'with-icon'].map(key => ({ key, names: {}, kind: [], tankIds: [1] })),
      },
      '/attachments/index.json': { schema: 1, items: [] },
      '/camouflage/icons.json': { 'with-icon': { file: 'icons/native.webp' } },
      '/camouflage/patterns.json': {
        shared: { file: 'patterns/shared.png', opaquePreviewFile: 'pattern-previews/shared.png' },
      },
      '/camouflage/catalog.json': {
        items: [
          { key: 'masked', appearance: { texture: 'shared', animation,
            override: { uk: { animation: { power: 2 } } } } },
          { key: 'ordinary', appearance: { texture: 'shared', animation,
            override: { uk: { general: { animation: { aniMask: false } } } } } },
          { key: 'with-icon', appearance: { texture: 'shared', animation } },
        ],
      },
      '/camouflage/vehicles/1.json': { vehicle: 'uk:test' },
    }
    const fetchJson = vi.spyOn(assetProvider, 'json').mockImplementation(async <T,>(url: string) => indexes[url] as T)
    const assetUrl = vi.spyOn(assetProvider, 'url').mockImplementation(path => path)
    const wrapper = shallowMount(ArmorAppearanceControls, {
      props: { tankId: 1, ready: true, apply: () => undefined },
      global: { plugins: [createI18n({
        legacy: false, locale: 'en', messages: { en: { armor: {
          appearance: 'Appearance', appearance_paint: 'Camouflage', appearance_default: 'Stock',
          appearance_attachment: 'Attachment', appearance_none: 'None',
          appearance_garage: 'Garage', appearance_no_garage: 'No garage',
        } } },
      })] },
    })
    try {
      await flushPromises()
      await wrapper.get('[data-testid="armor-appearance-paint"]').trigger('click')
      await flushPromises()
      expect(wrapper.getComponent(ArmorAppearanceDialog).props('options').map(({ value, preview }) => [value, preview]))
        .toEqual([
          ['stock', undefined],
          ['masked', '/camouflage/pattern-previews/shared.png'],
          ['ordinary', '/camouflage/patterns/shared.png'],
          ['with-icon', '/camouflage/icons/native.webp'],
        ])
    } finally {
      wrapper.unmount()
      assetUrl.mockRestore()
      fetchJson.mockRestore()
    }
  })

  it('retries a failed selection when the same card is chosen again', async () => {
    const indexes: Record<string, unknown> = {
      '/camouflage/index.json': {
        schema: 1, profile: 'runtime', items: [{ key: 'retry', names: {}, kind: [], tankIds: [1] }],
      },
      '/attachments/index.json': { schema: 1, items: [] },
      '/camouflage/icons.json': {},
      '/camouflage/catalog.json': { items: [] },
      '/camouflage/patterns.json': {},
      '/camouflage/vehicles/1.json': { vehicle: 'uk:test' },
    }
    const fetchJson = vi.spyOn(assetProvider, 'json').mockImplementation(async <T,>(url: string) => indexes[url] as T)
    const apply = vi.fn().mockResolvedValueOnce({ paint: 'error' }).mockResolvedValue({})
    const wrapper = shallowMount(ArmorAppearanceControls, {
      props: { tankId: 1, ready: true, apply },
      global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en: { armor: {
        appearance: 'Appearance', appearance_paint: 'Camouflage', appearance_default: 'Stock',
        appearance_attachment: 'Attachment', appearance_none: 'None', appearance_garage: 'Garage',
        appearance_no_garage: 'No garage', appearance_load_failed: 'Loading failed',
      } } } })] },
    })
    try {
      await flushPromises()
      const choose = async () => {
        await wrapper.get('[data-testid="armor-appearance-paint"]').trigger('click')
        wrapper.getComponent(ArmorAppearanceDialog).vm.$emit('select', 'retry')
        await flushPromises()
      }
      await choose()
      expect(wrapper.get('[role="status"]').text()).toBe('Loading failed')
      await choose()
      expect(apply).toHaveBeenCalledTimes(2)
      expect(apply.mock.calls[1][0].paint.key).toBe('retry')
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
      await choose()
      expect(apply).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
      fetchJson.mockRestore()
    }
  })

  it('selects and replays camouflage independently of the attachment', async () => {
    const indexes: Record<string, unknown> = {
      '/camouflage/index.json': { schema: 1, profile: 'runtime', items: [{
        key: 'skin', kind: [], names: {}, presets: { 1: { preview: {
          file: 'skin.glb', states: { battle: { scene: 0 }, shoot: { scene: 1 } },
        } } },
      }] },
      '/attachments/index.json': { schema: 1, items: [{
        key: 'prop', names: {}, tankIds: [1], placements: { 1: { parts: [{
          file: 'prop.glb', states: { battle: { file: 'prop.glb' }, destroyed: { file: 'prop-hit.glb' } },
        }] } },
      }] },
      '/camouflage/icons.json': {},
      '/camouflage/catalog.json': { items: [] },
      '/camouflage/patterns.json': {},
      '/camouflage/vehicles/1.json': { vehicle: 'uk:test' },
    }
    const fetchJson = vi.spyOn(assetProvider, 'json').mockImplementation(async <T,>(url: string) => indexes[url] as T)
    const apply = vi.fn().mockResolvedValue({})
    const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false,
      messages: { en: { armor: { appearance_paint_preview_replay: 'Replay camouflage' } } } })
    const wrapper = shallowMount(ArmorAppearanceControls, {
      props: { tankId: 1, ready: true, apply },
      global: { plugins: [i18n] },
    })
    try {
      await flushPromises()
      const choose = async (kind: string, key: string) => {
        await wrapper.get(`[data-testid="armor-appearance-${kind}"]`).trigger('click')
        wrapper.getComponent(ArmorAppearanceDialog).vm.$emit('select', key)
        await flushPromises()
      }
      await choose('paint', 'skin')
      const paint = wrapper.get('[data-testid="armor-paint-preview-state"]')
      await paint.setValue('shoot')
      await choose('attachment', 'prop')
      const attachment = wrapper.get('[data-testid="armor-attachment-preview-state"]')
      await attachment.setValue('destroyed')
      expect(paint.findAll('option').map(option => option.attributes('value'))).toEqual(['battle', 'shoot'])
      expect(attachment.findAll('option').map(option => option.attributes('value'))).toEqual(['battle', 'destroyed'])
      const replay = wrapper.findAll('button').find(button => button.text() === 'Replay camouflage')
      expect(replay).toBeDefined()
      await replay!.trigger('click')
      expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({
        paintState: 'shoot', paintReplay: 1, attachmentState: 'destroyed', attachmentReplay: 0,
      }))
    } finally {
      wrapper.unmount()
      fetchJson.mockRestore()
    }
  })

  it('pages image cards, searches the full list, and keeps the selected state', async () => {
    const options = Array.from({ length: 80 }, (_, i) => ({
      value: 'paint-' + i,
      label: 'Paint ' + i,
      search: 'Paint ' + i,
      preview: '/camouflage/' + i + '.webp',
      unavailable: i === 75,
    }))
    const wrapper = mount(ArmorAppearanceDialog, {
      props: { open: true, title: 'Camouflage', selected: 'paint-2', options },
      global: {
        plugins: [createI18n({
          legacy: false, locale: 'en', messages: {
            en: { armor: {
              appearance_search: 'Search by name', appearance_empty: 'No results',
              appearance_more: 'Show more ({n} left)', appearance_unsupported: 'Unavailable',
            } },
          },
        })],
        stubs: { AppDialog: { template: '<div><slot /></div>' } },
      },
    })
    const cards = () => wrapper.findAll('[data-testid="armor-appearance-card"]')
    expect(cards()).toHaveLength(32)
    expect(cards()[2].attributes('aria-pressed')).toBe('true')
    expect(cards()[2].get('img').attributes()).toMatchObject({
      src: '/camouflage/2.webp', loading: 'lazy',
    })
    await wrapper.get('.appearance-more button').trigger('click')
    expect(cards()).toHaveLength(64)
    await wrapper.get('input').setValue('pAiNt 79')
    expect(cards()).toHaveLength(1)
    await cards()[0].trigger('click')
    expect(wrapper.emitted('select')).toEqual([['paint-79']])
    await wrapper.get('input').setValue('paint 75')
    expect(cards()[0].attributes()).toHaveProperty('disabled')
  })
})
