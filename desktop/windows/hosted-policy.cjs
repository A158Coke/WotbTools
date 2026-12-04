const site = 'https://wotbtools.com'
const identity = 'https://auth.wotbtools.com'
const assets = 'https://assets.wotbtools.com'
const offline = 'wotbtools://app'
const realm = '/realms/wotbtools/'
const oidc = realm + 'protocol/openid-connect/'
const externalOrigins = new Set([
  'https://github.com', 'https://www.bilibili.com', 'https://space.bilibili.com', 'https://b23.tv',
  'https://www.youtube.com', 'https://youtu.be', 'https://beian.miit.gov.cn', 'https://www.beian.gov.cn',
])

function trustedUrl(value) {
  const url = URL.parse(value ?? '')
  return url && !url.username && !url.password ? url : null
}

function allowsNavigation(value, { hosted, mainFrame }) {
  const url = trustedUrl(value)
  if (!url) return false
  if (!hosted) return url.protocol === 'wotbtools:' && url.host === 'app'
  if (url.origin === site) return true
  if (url.origin !== identity) return false
  if (!mainFrame) return url.pathname === oidc + 'auth' ||
    [oidc + '3p-cookies/step1.html', oidc + '3p-cookies/step2.html'].includes(url.pathname)
  return [oidc + 'auth', oidc + 'logout'].includes(url.pathname) ||
    /^\/realms\/wotbtools\/login-actions\/(authenticate|required-action|reset-credentials|restart)$/.test(url.pathname) ||
    /^\/realms\/wotbtools\/broker\/(idp-qq|wargaming-(asia|eu|na))\/login$/.test(url.pathname)
}

function externalLink(value) {
  const url = trustedUrl(value)
  return url && externalOrigins.has(url.origin) ? url.href : null
}

// Keep the site's CSP when it supplies one. The only inline scripts allowed here
// are the production HTML theme bootstrap and Keycloak's silent-check callback.
function protectSiteDocument({ url, resourceType, responseHeaders }) {
  if (!['mainFrame', 'subFrame'].includes(resourceType) || trustedUrl(url)?.origin !== site) return responseHeaders
  const headers = { ...responseHeaders }
  const name = Object.keys(headers).find(key => key.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy'
  const silent = URL.parse(url).pathname === '/silent-check-sso.html'
  const inline = silent
    ? 'sha256-JXGej4mPACbE/fP5kuunldJEyMk62sNjNe85DtAcMoU='
    : 'sha256-BoPg/64vzff9G4agL9QRgnHOIzC398aLIYeSBUDyWQw='
  const policy = [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' '${inline}'`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' blob: ${identity} ${assets}`,
    `img-src 'self' data: blob: ${assets}`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    `frame-src 'self' ${identity}`,
    silent ? `frame-ancestors 'self' ${identity}` : "frame-ancestors 'none'",
    "base-uri 'self'",
    `form-action 'self' ${identity}`,
  ].join('; ')
  headers[name] = [...(headers[name] ?? []), policy]
  return headers
}

// Called before app.ready. Keep explicit power choices and Chromium's GPU safeguards.
function preferWindowsGpu(platform, commandLine) {
  if (platform !== 'win32' || commandLine.hasSwitch('force_low_power_gpu') ||
      commandLine.hasSwitch('force_high_performance_gpu')) return
  commandLine.appendSwitch('force_high_performance_gpu')
}

module.exports = { preferWindowsGpu, site, identity, assets, offline, allowsNavigation, externalLink, protectSiteDocument }
