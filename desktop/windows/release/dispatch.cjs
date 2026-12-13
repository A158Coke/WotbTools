// Resolve the release operation before any step receives repository secrets.
function requirePreviewShare(delivery) {
  if (delivery !== 'share') throw new Error('Preview 仅支持清华云盘（delivery=share）')
}

function plan(operation, delivery) {
  if (!['share', 'aliyun'].includes(delivery)) throw new Error('Unknown delivery')
  const preview = operation.startsWith('preview')
  if (preview) requirePreviewShare(delivery)
  const action = operation === 'preview' || operation === 'sign' ? 'build'
    : operation.startsWith('preview-') ? operation.slice(8) : operation
  if (!['stage', 'promote', 'withdraw'].includes(action) && !['preview-retry', 'preview-rollback'].includes(operation) &&
      !['preview', 'sign', 'preview-link'].includes(operation)) throw new Error('Unknown operation')
  const build = action === 'build'
  return {
    preview, build,
    restore: !build && action !== 'withdraw',
    write: !build && action !== 'link' && !(preview && action === 'stage'),
  }
}
if (require.main === module) {
  const flags = plan(process.env.OPERATION, process.env.DELIVERY)
  for (const [name, value] of Object.entries(flags)) {
    require('node:fs').appendFileSync(process.env.GITHUB_OUTPUT, name + '=' + value + '\n')
  }
}
module.exports = { plan, requirePreviewShare }
