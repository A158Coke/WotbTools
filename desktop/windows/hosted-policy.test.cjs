const assert = require('node:assert/strict')
const { test } = require('node:test')
const { preferWindowsGpu, site, identity, offline, allowsNavigation, externalLink, protectSiteDocument } = require('./hosted-policy.cjs')

const main = { hosted: true, mainFrame: true }
const sub = { hosted: true, mainFrame: false }
const local = { hosted: false, mainFrame: true }
const oidc = identity + '/realms/wotbtools/protocol/openid-connect/'

test('website, first-party login and offline replay have separate navigation rules', () => {
  assert.ok(allowsNavigation(site + '/?view=replay', main))
  assert.ok(allowsNavigation(oidc + 'auth', main))
  assert.ok(allowsNavigation(oidc + 'logout', main))
  assert.ok(allowsNavigation(oidc + '3p-cookies/step1.html', sub))
  assert.ok(allowsNavigation(identity + '/realms/wotbtools/login-actions/authenticate', main))
  assert.ok(allowsNavigation(offline + '/?view=replay', local))
  assert.equal(allowsNavigation(offline, main), false)
  assert.equal(allowsNavigation(site, local), false)
  assert.equal(allowsNavigation(identity + '/realms/wotbtools/login-actions/authenticate', sub), false)
})

test('unauthorized destinations are denied on the main frame and subframes', () => {
  for (const url of [
    'http://wotbtools.com/', 'https://wotbtools.com.example/', 'https://name@wotbtools.com/',
    'https://wotbtools.com:8443/', 'https://auth.wotbtools.com/admin/',
    'https://auth.wotbtools.com/realms/master/protocol/openid-connect/auth',
    'https://graph.qq.com/oauth2.0/authorize', 'file:///C:/example.txt', 'data:text/html,example',
  ]) {
    assert.equal(allowsNavigation(url, main), false, url)
    assert.equal(allowsNavigation(url, sub), false, url)
  }
})

test('native external link menu accepts only listed HTTPS origins', () => {
  assert.equal(externalLink('https://github.com/A158Coke/WotbTools'), 'https://github.com/A158Coke/WotbTools')
  for (const url of [site, identity, 'https://github.com.example/', 'https://name:pass@github.com/', 'mailto:demo@example.test']) {
    assert.equal(externalLink(url), null, url)
  }
})

test('the hosted CSP adds restrictions without replacing existing site or issuer headers', () => {
  const responseHeaders = { 'content-security-policy': ["object-src 'none'"], 'Content-Type': ['text/html'] }
  const page = protectSiteDocument({ url: site, resourceType: 'mainFrame', responseHeaders })
  assert.equal(page['content-security-policy'][0], "object-src 'none'")
  assert.match(page['content-security-policy'][1], /script-src 'self' 'wasm-unsafe-eval' 'sha256-/)
  assert.doesNotMatch(page['content-security-policy'][1], /script-src [^;]*'unsafe-inline'/)
  assert.match(page['content-security-policy'][1], /frame-ancestors 'none'/)
  assert.equal(protectSiteDocument({ url: identity, resourceType: 'mainFrame', responseHeaders }), responseHeaders)
  assert.equal(protectSiteDocument({ url: site, resourceType: 'xhr', responseHeaders }), responseHeaders)
  const silent = protectSiteDocument({ url: site + '/silent-check-sso.html', resourceType: 'subFrame' })
  assert.match(silent['Content-Security-Policy'][0], /frame-ancestors 'self' https:\/\/auth\.wotbtools\.com/)
})

test('Windows requests a high-performance GPU by default and respects explicit choices', () => {
  function added(platform, existing = []) {
    const switches = []
    preferWindowsGpu(platform, {
      hasSwitch: name => existing.includes(name),
      appendSwitch: name => switches.push(name),
    })
    return switches
  }
  assert.deepEqual(added('win32'), ['force_high_performance_gpu'])
  assert.deepEqual(added('win32', ['force_low_power_gpu']), [])
  assert.deepEqual(added('win32', ['force_high_performance_gpu']), [])
  assert.deepEqual(added('linux'), [])
})
