// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { messages } from '../locales/messages'
import TankEquipmentGrid from './TankEquipmentGrid.vue'

function grid(locale) {
  // Deliberately reverse the visual order and leave one slot incomplete.
  const slots = [2, 1, 0].flatMap(level => ['specialization', 'defence', 'attack'].map(group =>
    ({ level, group, left: 'a', right: 'b' })))
  slots[0].right = null
  return mount(TankEquipmentGrid, {
    props: {
      detail: {}, selection: { devices: [0, ...Array(8).fill(null)] }, catalog: { devices: [] },
      slots, itemName: item => item.stem, lang: locale,
    },
    global: { plugins: [createI18n({ legacy: false, locale, messages })] },
  })
}

describe('equipment pairs', () => {
  it.each(['zh', 'en', 'ru'])('links each pair to both local headings (%s)', locale => {
    const wrapper = grid(locale)
    const pairs = wrapper.findAll('.tp-dev-slot')
    expect(pairs).toHaveLength(9)
    for (const pair of pairs) {
      const ids = pair.attributes('aria-labelledby').split(' ')
      expect(ids).toHaveLength(2)
      for (const id of ids) expect(wrapper.element.querySelector('[id="' + id + '"]').textContent).toBeTruthy()
    }
    wrapper.unmount()
  })

  it('writes one original slot per click, switches sides and clears without touching other slots', async () => {
    const wrapper = grid('zh')
    const [left, right] = wrapper.findAll('.tp-dev-btn')
    for (const [index, button, value] of [[0, left, 0], [1, right, 1], [2, right, null]]) {
      await button.trigger('click')
      const devices = [0, ...Array(7).fill(null), value]
      expect(wrapper.emitted('update')).toHaveLength(index + 1)
      expect(wrapper.emitted('update')[index]).toEqual([{ devices }])
      await wrapper.setProps({ selection: { devices } })
      expect(button.attributes('aria-pressed')).toBe(String(value !== null))
      expect(button.find('.tp-dev-check').exists()).toBe(value !== null)
    }
    expect(wrapper.get('[data-testid=tank-device-2-specialization-1]').element.disabled).toBe(true)
    wrapper.unmount()
  })
})
