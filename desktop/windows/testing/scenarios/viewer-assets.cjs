const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const assets = {
  type: 'object', additionalProperties: false,
  required: ['datasetId', 'contentDigest', 'release', 'manifestSha256'],
  properties: {
    datasetId: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$' },
    contentDigest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
    release: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$' },
    manifestSha256: digest,
  },
}

module.exports = { assets }
