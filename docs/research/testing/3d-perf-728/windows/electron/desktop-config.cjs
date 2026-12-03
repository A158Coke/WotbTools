const { site, identity, assets } = require('./hosted-policy.cjs')

const clientId = 'wotbtools-windows'
const callback = 'http://127.0.0.1:49173/windows/'
const providers = new Map([
  ['idp-qq', 'QQ'], ['wargaming-asia', 'Wargaming 亚洲'],
  ['wargaming-eu', 'Wargaming 欧洲'], ['wargaming-na', 'Wargaming 北美'], ['local', '运维登录'],
])
const production = { site, assets, issuer: identity + '/realms/wotbtools' }

function isAppPage(value) {
  const url = URL.parse(value)
  return !!url && url.protocol === 'wotbtools:' && url.host === 'app' && !url.username && !url.password &&
    ['/', '/index.html', '/sponsor'].includes(url.pathname)
}
module.exports = { clientId, callback, providers, production, isAppPage }
