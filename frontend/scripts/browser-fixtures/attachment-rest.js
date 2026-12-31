import { verifyRestParticles } from './rest-particles.js'

// The two branches can reuse joint names. Resolve each target only under
// the selected actor and check that its skin is actually submitted.
export function verifyRestPose(renderer, view, model, sample, camera, label, status) {
  const plan = sample.restPreview
  if (!plan) return
  if (status !== 'unsupported') throw new Error('Missing stationary preview limitation ' + label)
  const roles = new Map()
  for (const role of ['opening', 'idle']) {
    const nodes = []
    model.traverse(n => { if (n.userData.name === plan[role].name) nodes.push(n) })
    if (nodes.length !== 1) throw new Error('Missing or ambiguous actor ' + label + '/' + role)
    const [node] = nodes, meshes = [], joints = new Map()
    node.traverse(n => {
      if (!n.isSkinnedMesh) return
      meshes.push(n)
      for (const bone of n.skeleton.bones) {
        const name = bone.userData.name
        if (joints.has(name) && joints.get(name) !== bone) throw new Error('Ambiguous stationary joint ' + name)
        joints.set(name, bone)
      }
    })
    if (!meshes.length) throw new Error('Missing stationary mesh ' + role)
    roles.set(role, { node, meshes, joints })
  }
  let checks = 0, samples = 0, submissions = 0
  const rendered = new Set(), restore = []
  try {
    for (const { meshes } of roles.values()) for (const mesh of meshes) {
      const original = mesh.onBeforeRender
      mesh.onBeforeRender = function (...args) {
        rendered.add(mesh)
        original.apply(this, args)
      }
      restore.push(() => { mesh.onBeforeRender = original })
    }
    for (const { at, role, expected } of [...plan.samples, ...plan.samples.toReversed()]) {
      view.host.show(at)
      rendered.clear()
      view.host.renderScene(renderer, camera)
      for (const [key, { node, meshes }] of roles) {
        if (node.visible !== (role === key) || meshes.some(mesh => rendered.has(mesh) !== (role === key))) {
          throw new Error('Stationary skin submission mismatch ' + JSON.stringify({ label, at, role, key }))
        }
      }
      submissions += rendered.size
      const { joints } = roles.get(role)
      for (const [name, property, value] of expected) {
        const actual = joints.get(name)?.[property]?.toArray()
        const near = sign => actual?.length === value.length &&
          value.every((v, i) => Math.abs(sign * actual[i] - v) <= 2e-5 * Math.max(1, Math.abs(v)))
        if (!near(1) && (property !== 'quaternion' || !near(-1))) {
          throw new Error('Stationary pose mismatch ' + JSON.stringify({ label, at, role, name, property, value, actual }))
        }
        checks++
      }
      samples++
    }
  } finally {
    for (const reset of restore) reset()
    view.host.show(0)
  }
  const particles = verifyRestParticles(renderer, view, model, plan, camera, label)
  return { label, samples, submissions, checks, particles }
}
