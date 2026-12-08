const expected = {
  schemaVersion: 1,
  siteOrigin: 'https://wotbtools.com',
  authOrigin: 'https://auth.wotbtools.com',
  assetOrigin: 'https://assets.wotbtools.com',
  realm: 'wotbtools',
  windowsClientId: 'wotbtools-windows',
  callback: 'http://127.0.0.1:49173/windows/',
}

function validateConfig(input) {
  const config = { ...input }
  for (const [key, value] of Object.entries(expected)) {
    if (key.endsWith('Origin')) {
      const raw = config[key]
      // Only canonical spelling and an optional root slash survive URL normalization.
      if (typeof raw !== 'string' || URL.parse(raw)?.origin !== value ||
          (raw !== value && raw !== value + '/')) throw new Error('Invalid runtime origin: ' + key)
      config[key] = new URL(raw).origin
    }
    if (config[key] !== value) throw new Error('Invalid runtime-config.json field: ' + key)
  }
  if (Object.keys(config).length !== Object.keys(expected).length) throw new Error('Unexpected runtime-config.json field')
  return Object.freeze(config)
}

module.exports = { validateConfig }
