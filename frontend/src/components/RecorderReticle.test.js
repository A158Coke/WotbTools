// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import RecorderReticle from './RecorderReticle.vue'

describe('RecorderReticle', () => {
  it('stays hidden until written, then places the aim dot and gun circle independently', () => {
    const wrapper = mount(RecorderReticle)
    const root = wrapper.get('[data-testid="recorder-reticle"]')
    expect(root.element.style.display).toBe('')
    wrapper.vm.update({ x: 120, y: 80 }, { x: 200, y: 90 }, 36)
    expect(root.element.style.display).toBe('block')
    expect(wrapper.get('.reticle-center').attributes()).toMatchObject({ cx: '120', cy: '80' })
    expect(wrapper.get('.reticle-circle').attributes()).toMatchObject({ cx: '200', cy: '90', r: '36' })
    wrapper.vm.hide()
    expect(root.element.style.display).toBe('none')
  })

  it('hides only the part that cannot be projected', () => {
    const wrapper = mount(RecorderReticle)
    wrapper.vm.update(null, { x: 200, y: 90 }, 36)
    expect(wrapper.get('.reticle-center').element.style.display).toBe('none')
    expect(wrapper.get('.reticle-circle').element.style.display).toBe('')
  })

  it('uses the green aim ring itself as the reload arc, closest-to-ready progress', () => {
    const wrapper = mount(RecorderReticle)
    wrapper.vm.update({ x: 120, y: 80 }, { x: 200, y: 90 }, 36, [
      { state: 'loading', progress: 0.25 },
      { state: 'full', progress: 1 },
    ])
    const ring = wrapper.get('.reticle-circle')
    const halo = wrapper.get('.reticle-halo')
    const circumference = 2 * Math.PI * 36
    expect(ring.attributes('r')).toBe('36')
    expect(Number(ring.attributes('stroke-dasharray'))).toBeCloseTo(circumference, 5)
    expect(Number(ring.attributes('stroke-dashoffset'))).toBeCloseTo(circumference * 0.75, 5)
    expect(ring.attributes('transform')).toBe('rotate(-90 200 90)')
    // 黑色描边环不是装填指示，保持完整（瞄准环轮廓不随进度消失）。
    expect(halo.attributes('stroke-dasharray')).toBeUndefined()

    wrapper.vm.update({ x: 120, y: 80 }, { x: 200, y: 90 }, 36, [{ state: 'full', progress: 1 }])
    expect(ring.attributes('stroke-dasharray')).toBeUndefined()
    expect(ring.attributes('stroke-dashoffset')).toBeUndefined()
    expect(ring.attributes('transform')).toBeUndefined()

    wrapper.vm.update({ x: 120, y: 80 }, { x: 200, y: 90 }, 36, [{ state: 'empty', progress: 0 }])
    expect(ring.attributes('stroke-dashoffset')).toBeUndefined()
  })

  it('stays hidden while UI is suppressed even if the scene keeps writing', async () => {
    const wrapper = mount(RecorderReticle, { props: { suppressed: true } })
    const root = wrapper.get('[data-testid="recorder-reticle"]')
    wrapper.vm.update({ x: 10, y: 20 }, { x: 10, y: 20 }, 30)
    expect(root.element.style.display).toBe('none')
    await wrapper.setProps({ suppressed: false })
    expect(root.element.style.display).toBe('block')
    await wrapper.setProps({ suppressed: true })
    expect(root.element.style.display).toBe('none')
  })
})
