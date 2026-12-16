// Shared with the comparison worker. Only the production cloud gateway has a paired Web catalog.
const cloud = 'https://wotbtools.com/cloud'
const small = 'https://assets.wotbtools.com/web/g2'

const latest = 'https://assets.wotbtools.com/web/g3'
const previous = '/v/11.4.0.138-r5-previous/'
const previousBinary = '/v/11.4.0.138-r5-previous-20261216-full1/'

export function routeAssetUrl(url: string): string {
  if (!url.startsWith(cloud + '/')) return url
  const suffix = url.slice(cloud.length)
  const path = suffix.split(/[?#]/, 1)[0]!.replace(/^\/v\/[a-z0-9._-]+\//, '/')
  const smallAsset = /\.(json|pb)$/.test(path) || /^\/(tank_images|cover|ui)\/.+\.webp$/.test(path)
  if (path === '/versions.json' && !suffix.startsWith('/v/')) return latest + suffix
  if (suffix.startsWith(previous)) {
    return smallAsset ? latest + suffix : cloud + previousBinary + suffix.slice(previous.length)
  }
  if (!smallAsset) return url
  // These cloud aliases shadow legacy datasets on the native origin. Use the frozen Web ID.
  return small + suffix.replace(/^\/v\/11\.4\.0\.(130|138)\//, '/v/11.4.0.138-r5/')
}
