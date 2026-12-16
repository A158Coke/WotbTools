const registry = Object.freeze({
  'batch-parse': require('./batch-parse.cjs'),
  'armor-viewer': require('./armor-viewer.cjs'),
  'map-viewer': require('./map-viewer.cjs'),
  'version-compare': require('./version-compare.cjs'),
})
const capabilities = { taskSchemas: [1, 2], scenarios: Object.keys(registry), controls: ['status', 'stop'] }

function route(task) {
  const { scenario, assets, targets } = task
  if (task.schemaVersion === 1 || scenario === 'batch-parse') return { view: 'replay' }
  if (scenario === 'armor-viewer') return {
    view: 'agent-armor', data: assets.datasetId, tank: targets[0].tankId, config: targets[0].config, heatmap: 0,
  }
  if (scenario === 'map-viewer') return { view: 'map-preview', data: assets.datasetId, q: task.quality }
  if (scenario === 'version-compare') return { view: 'agent-version-diff', from: task.from.dataset, to: task.to.dataset }
  throw new Error('unknown-scenario')
}

function subjects(task) {
  return task.files?.map(file => ({ ...file, id: file.inputId })) ?? task.targets
}
module.exports = { registry, capabilities, route, subjects }
