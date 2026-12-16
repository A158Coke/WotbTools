const { existsSync, readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')

const electronVersion = '45.6.1'
const runtimeHash = 'e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d'

function checkPublicApp(app) {
  const pkg = JSON.parse(readFileSync(join(app, 'package.json')))
  if (pkg.main !== 'hosted-entry.cjs' || pkg.internalReplayLab ||
      ['testing', 'entry.cjs', 'preload.cjs', 'node_modules/playwright', 'node_modules/playwright-core',
        'node_modules/@playwright'].some(path => existsSync(join(app, path)))) {
    throw new Error('Unexpected test entry or dependency in public package')
  }
  const assets = join(app, 'ui', 'assets')
  for (const file of readdirSync(assets)) {
    const internal = /wotbReplayLab|local-replay-test-capability|replay-lab:|subject\.terminal|holdWorker|worker\.terminated|compare\.stopped|map\.settled|armor\.settled/
    if (file.endsWith('.js') && internal.test(readFileSync(join(assets, file), 'utf8'))) {
      throw new Error('Internal bridge found in public UI: ' + file)
    }
  }
}

module.exports = { electronVersion, runtimeHash, checkPublicApp }
