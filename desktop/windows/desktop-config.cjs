const { site, identity, assets } = require('./hosted-policy.cjs')

const { isDownloadPage } = require('./protocol.cjs')

const { windowsClientId: clientId, callback, realm } = require('./bundle-policy.cjs').config
const providers = new Set(['idp-qq', 'wargaming-asia', 'wargaming-eu', 'wargaming-na', 'local'])
const production = { site, assets, issuer: identity + '/realms/' + realm }

function isAppPage(value) {
  const url = URL.parse(value)
  return !!url && url.protocol === 'wotbtools:' && url.host === 'app' && !url.username && !url.password &&
    (['/', '/index.html', '/sponsor'].includes(url.pathname) || isDownloadPage(url.pathname))
}
module.exports = { clientId, callback, providers, production, isAppPage }
