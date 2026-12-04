// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import WindowsLoginDialog from './WindowsLoginDialog.vue'
import { closeWindowsLogin, requestWindowsLogin, requestWindowsLogout } from '../platform/windowsLogin.js'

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

it('offers a way out of browser logout without claiming remote success', async () => {
  wrapper = mount(WindowsLoginDialog, {
    attachTo: document.body,
    global: { mocks: { $t: key => key } },
  })
  let finish
  const logout = requestWindowsLogout({
    logout: () => new Promise(resolve => { finish = resolve }),
    cancel: async () => finish(false),
  })
  await flushPromises()
  expect(document.body.textContent).toContain('windowsLogin.stopWaiting')
  document.querySelector('[data-login-focus]').click()
  await logout
  await flushPromises()
  expect(document.body.textContent).toContain('windowsLogin.logoutIncomplete')
  document.querySelector('[data-login-focus]').click()
  await flushPromises()
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

for (const lang of ['en', 'ru', 'zh']) {
  it('localizes host errors and preserves verified names in ' + lang, async () => {
    const messages = (await import(`../locales/${lang}.json`)).default.windowsLogin
    wrapper = mount(WindowsLoginDialog, {
      attachTo: document.body,
      global: { mocks: { $t: key => key.split('.').slice(1).reduce((v, k) => v?.[k], messages) ?? key } },
    })
    for (const result of [{ error: 'timeout' }, { error: 'network' }, { error: 'unknown' }, { account: '已核验玩家' }]) {
      const done = requestWindowsLogin({ authorize: async () => result, cancel: vi.fn() })
      await flushPromises()
      document.querySelector('[data-testid=windows-asia]').click()
      await flushPromises()
      expect(document.body.textContent).toContain(result.account ?? messages.errors[result.error] ?? messages.failedHint)
      closeWindowsLogin()
      await done
    }
  })
}
