const { site, identity, assets } = require('./hosted-policy.cjs')

const { isDownloadPage } = require('./protocol.cjs')

const clientId = 'wotbtools-windows'
const callback = 'http://127.0.0.1:49173/windows/'
const providers = new Set(['idp-qq', 'wargaming-asia', 'wargaming-eu', 'wargaming-na', 'local'])
const production = { site, assets, issuer: identity + '/realms/wotbtools' }

function isAppPage(value) {
  const url = URL.parse(value)
  return !!url && url.protocol === 'wotbtools:' && url.host === 'app' && !url.username && !url.password &&
    (['/', '/index.html', '/sponsor'].includes(url.pathname) || isDownloadPage(url.pathname))
}
module.exports = { clientId, callback, providers, production, isAppPage }
