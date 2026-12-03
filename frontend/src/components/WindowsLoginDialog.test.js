// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import WindowsLoginDialog from './WindowsLoginDialog.vue'
import { closeWindowsLogin, requestWindowsLogin } from '../platform/windowsLogin.js'

let wrapper
afterEach(() => {
  closeWindowsLogin(true)
  wrapper?.unmount()
  document.body.innerHTML = ''
})

it('keeps the result in the app, supports retry and waits for verified identity before showing success', async () => {
  wrapper = mount(WindowsLoginDialog, {
    attachTo: document.body,
    global: { mocks: { $t: key => key } },
  })
  let settle
  const authorize = vi.fn(() => new Promise(resolve => { settle = resolve }))
  const cancel = vi.fn(async () => settle({ cancelled: true }))
  const result = requestWindowsLogin({ authorize, cancel })
  const click = async selector => {
    await flushPromises()
    document.querySelector(selector).click()
    await flushPromises()
  }
  await click('[data-testid=windows-qq]')
  expect(authorize).toHaveBeenCalledWith('idp-qq')
  expect(document.body.textContent).toContain('windowsLogin.waiting')
  expect(document.body.textContent).not.toContain('windowsLogin.success')
  await click('[data-login-focus]')
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain('windowsLogin.cancelled')
  await click('[data-login-focus]')
  await click('[data-testid=windows-asia]')
  expect(authorize).toHaveBeenLastCalledWith('wargaming-asia')
  settle({ error: 'expired' })
  await flushPromises()
  expect(document.body.textContent).toContain('expired')
  await click('[data-login-focus]')
  await click('[data-testid=windows-asia]')
  settle({ account: 'Verified player' })
  await flushPromises()
  expect(document.body.textContent).toContain('windowsLogin.success')
  expect(document.body.textContent).toContain('Verified player')
  await click('[data-login-focus]')
  expect(await result).toBe(true)
})
