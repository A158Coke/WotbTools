import * as THREE from 'three'
import { createAuthoredMuzzle } from '../../src/scene/playback/authoredMuzzle.js'

function load(host, file) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Muzzle preset did not load: ' + file)), 10000)
    host.prepare(file, () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function check(ok, file, event) {
  if (!ok) throw new Error(file + ': ' + event)
}

async function exercise(renderer, camera, file) {
  const scene = new THREE.Scene()
  const host = createAuthoredMuzzle(() => scene, () => {})
  const position = new THREE.Vector3()
  const direction = new THREE.Vector3(1, 0, 0)
  const gl = renderer.getContext()
  const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight
  const start = 3
  function draw(time) {
    host.update(time)
    renderer.render(scene, camera)
    const pixels = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    check(gl.getError() === gl.NO_ERROR && !gl.isContextLost(), file, 'WebGL error')
    return pixels
  }
  try {
    await load(host, file)
    const duration = host.maxDuration()
    const end = start + duration
    const times = [1 / 60, 2 / 60, .05, .1, duration / 2].filter(t => t < duration).sort((a, b) => a - b)
    const active = time => host.spawn(file, 1, start, time, position, direction)
    const complete = active(start)
    check(host.root.children.length === 1, file, 'missing shot')
    const layers = host.root.children[0].children.length
    const samples = []
    const emptyAt = []
    for (const dt of times) {
      const pixels = draw(start + dt)
      if (!pixels.some(value => value > 0)) emptyAt.push(dt)
      check(renderer.info.render.calls > 0, file, 'no draws')
      samples.push(pixels)
    }
    draw(end)
    check(!active(end) && !host.root.children.length, file, 'shot survived deadline')
    for (let i = times.length - 1; i >= 0; i--) {
      host.clear()
      const time = start + times[i]
      check(active(time) === complete && host.root.children.length === 1, file, 'restore failed')
      const restored = draw(time)
      check(samples[i].every((value, k) => value === restored[k]), file, 'pixels differ at ' + time)
    }
    host.spawn(file, 2, start, start, position, direction)
    check(host.root.children.length === 2, file, 'concurrent shot missing')
    draw(start - 1)
    check(!host.root.children.length, file, 'rewind retained shots')
    return { file, duration, complete, layers, samples: samples.length, visible: samples.length - emptyAt.length, emptyAt }
  } finally {
    host.dispose()
    check(!host.root.parent && !host.root.children.length, file, 'session retained')
  }
}

export async function verifyMuzzles(files) {
  const renderer = new THREE.WebGLRenderer({ alpha: true })
  renderer.setSize(128, 128)
  renderer.setClearColor(0, 0)
  const camera = new THREE.PerspectiveCamera(55, 1, .1, 50)
  camera.position.set(0, 1, 5)
  camera.lookAt(0, 0, 0)
  try {
    const results = []
    for (const file of files) results.push(await exercise(renderer, camera, file))
    return results
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
