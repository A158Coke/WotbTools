import assert from 'node:assert/strict'
import { sourceScene } from './verify-ignored-actions.mjs'

// Use integer bit reversal as an independent check of the fixture input.
function fraction(id) {
  let value = 0
  for (let bit = 0; bit < 24; bit++) value = 2 * value + ((id >>> bit) & 1)
  return value / 2 ** 24
}

function sourceStart(node) {
  const owner = node.id
  assert(Number.isInteger(owner) && owner > 0 && owner < 2 ** 24 && !node['#hierarchy']?.length)
  const parts = node.components
  assert.equal(parts.count, 5)
  const names = Array.from({ length: 5 }, (_, i) => parts[String(i).padStart(4, '0')])
  assert.deepEqual(names.map(c => c['comp.typename']).sort(),
    ['ActionComponent', 'MotionComponent', 'RenderComponent', 'SkeletonComponent', 'TransformComponent'])
  const actions = names.find(c => c['comp.typename'] === 'ActionComponent')
  assert.equal(actions['ac.actionCount'], 1)
  const row = actions['0000']
  assert(row['act.type'] === 6 && row['act.event'] === 1 && row['act.entityName'] === '*** Self ***'
    && row['act.stopAfterNRepeats'] === -1 && row['act.stopWhenEmpty'] === false
    && !row['act.eventToTrigger'] && !row['act.userEventId'])
  const delay = row['act.delay'], variation = row['act.delayVariation']
  assert([delay, variation].every(x => Number.isFinite(x) && x >= 0 && x <= 60 && Math.fround(x) === x))
  return { owner, delay, variation }
}

export function verifyPreviewDelays(json, scene, registrations, read) {
  const extras = scene.extras, proof = extras?.wotbPreviewSupport
  const clips = json.animations ?? []
  const marked = clips.filter(c => c.extras?.wotbPreviewDelay !== undefined)
  if (!marked.length && proof?.requiresDelayInputs === undefined) return
  assert(json.scenes.length === 1 && marked.length && proof?.requiresDelayInputs === marked.length
    && proof.partial === true && proof.actionPartial === true, 'Missing or mismatched delay evidence')
  assert(registrations.length && registrations.every(({ part, state }) =>
    state == null && part.source === proof.source && part.partial === true))
  const raw = sourceScene(proof, read), roots = raw['#hierarchy']
  assert.deepEqual(raw['#sceneComponents'], { count: 0 })
  assert(Array.isArray(roots) && roots.length <= 64 && roots.length === scene.nodes.length)
  const seen = new Set()
  let expected = 0
  for (const [index, node] of roots.entries()) {
    const { owner, delay, variation } = sourceStart(node)
    assert(!seen.has(owner))
    seen.add(owner)
    const root = json.nodes[scene.nodes[index]]
    const skins = new Set([root, ...(root.children ?? []).map(id => json.nodes[id])]
      .filter(n => n.mesh !== undefined && n.skin !== undefined).map(n => n.skin))
    assert.equal(skins.size, 1)
    const [skin] = skins
    const bound = clips.filter(c => c.extras?.wotbMotionBinding?.skins?.includes(skin))
    assert.equal(bound.length, 1)
    const [clip] = bound, binding = clip.extras.wotbMotionBinding
    assert(binding.schema === 2 && binding.skins.length === binding.owners && !binding.unboundOwners)
    const draw = fraction(owner), input = clip.extras.wotbPreviewDelay
    if (variation > 0) {
      expected++
      assert.equal(binding.owners, 1)
      assert.deepEqual(input, { schema: 1, owner, skin, delay, variation, previewFraction: draw })
    } else assert.equal(input, undefined)
    const at = Math.fround(delay + Math.fround(draw * variation))
    assert.deepEqual(extras.wotbAttachmentMotion?.[clip.name], [{ at, repeats: -1 }])
  }
  assert.equal(expected, marked.length)
}
