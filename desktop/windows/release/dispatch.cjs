// Resolve the release operation before any step receives repository secrets.
function plan(operation, delivery) {
  if (!['share', 'aliyun'].includes(delivery)) throw new Error('Unknown delivery')
  const preview = operation.startsWith('preview')
  const action = operation === 'preview' || operation === 'sign' ? 'build'
    : operation.startsWith('preview-') ? operation.slice(8) : operation
  if (!['stage', 'promote', 'withdraw'].includes(action) &&
      !['preview', 'sign', 'preview-link'].includes(operation)) throw new Error('Unknown operation')
  const build = action === 'build'
  const seal = build || action === 'link'
  return {
    preview, build, seal,
    restore: !build && action !== 'withdraw',
    archive: action !== 'withdraw',
    write: !seal && !(preview && action === 'stage' && delivery === 'share'),
  }
}
if (require.main === module) {
  const flags = plan(process.env.OPERATION, process.env.DELIVERY)
  for (const [name, value] of Object.entries(flags)) {
    require('node:fs').appendFileSync(process.env.GITHUB_OUTPUT, name + '=' + value + '\n')
  }
}
module.exports = { plan }
