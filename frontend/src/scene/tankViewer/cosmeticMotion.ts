import * as THREE from 'three'
import { relayCycle, validMotionClock, validMotionCue, validRelayPeriod } from '../motionClock.js'
import { turretMotion } from './turretMotion.js'
import { bindMotionClip } from '../motionTimeline.js'
import type { MotionCue } from '../motionTimeline.js'

// Client attachment motion (client materials-vp.sl 224-231 / pbr-vp.sl 247-253):
// with TEXTURE0_SHIFT_ENABLED uv0 += texture0Shift and with TEXTURE0_ANIMATION_SHIFT
// uv0 += frac(tex0ShiftPerSecond * globalTime); negatives wrap through x - floor(x).
// The exporter stores those as material extras "wotbTextureScroll"
// (tools/export_tank_attachments.py -> export_tank_glb.native_texture_scroll).
export type TextureScroll = {
  speed: [number, number]
  offset: [number, number]
  additiveTint?: [number, number, number, number]
  angleBlend?: [number, number, number, number]
}

type Binding = { texture: THREE.Texture; scroll: TextureScroll }
// Every processed mesh gets its own material clone so shared attachments and
// neighbouring parts never pick up this texture's scrolling offset.
type Swap = { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>; original: THREE.Material; material: THREE.Material }
export type Motion = { update(now: number): void; dispose(): void }
type RestartableMotion = Motion & {
  partial: boolean
  restart(): void
  sample(elapsed: number): void
  observeTurret(now: number): void
}

const pair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(item => Number.isFinite(item))

export function textureScroll(value: unknown): TextureScroll | null {
  if (!value || typeof value !== 'object') return null
  const { speed, offset, additiveTint, angleBlend } = value as Record<string, unknown>
  if (!pair(speed) || !pair(offset)) return null
  let tint: TextureScroll['additiveTint']
  if (additiveTint !== undefined) {
    if (!Array.isArray(additiveTint) || additiveTint.length !== 4 || !additiveTint.every(Number.isFinite)) return null
    tint = additiveTint as [number, number, number, number]
  }
  let blend: TextureScroll['angleBlend']
  if (angleBlend !== undefined) {
    if (!Array.isArray(angleBlend) || angleBlend.length !== 4 || !angleBlend.every(Number.isFinite)
        || angleBlend[0] >= angleBlend[1] || angleBlend[3] <= 0) return null
    blend = angleBlend as TextureScroll['angleBlend']
  }
  if (!tint && !blend && speed[0] === 0 && speed[1] === 0 && offset[0] === 0 && offset[1] === 0) return null
  return { speed, offset, ...(tint ? { additiveTint: tint } : {}), ...(blend ? { angleBlend: blend } : {}) }
}

function scrolledClone(map: THREE.Texture) {
  const clone = map.clone()
  clone.wrapS = clone.wrapT = THREE.RepeatWrapping
  clone.needsUpdate = true
  return clone
}

// The native halo layer is unlit (Textured.material / AlphaBlendAdditive):
// blend SrcAlpha + One, no depth write, sample * flatColor with the authored
// HDR rgb preserved; client evidence in docs/tank-camouflage-client-re.md.
function additiveHalo(source: THREE.Material, tint: [number, number, number, number], texture: THREE.Texture) {
  const halo = new THREE.MeshBasicMaterial({
    map: texture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  halo.color.setRGB(tint[0], tint[1], tint[2])
  halo.opacity = tint[3]
  halo.side = source.side
  return halo
}

function applyAngleBlend(material: THREE.Material, angleBlend: NonNullable<TextureScroll['angleBlend']>) {
  material.customProgramCacheKey = () => 'wotb-angle-blended-effect'
  material.onBeforeCompile = shader => {
    shader.uniforms.wotbAngleBlend = { value: new THREE.Vector4(...angleBlend) }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vWotbHaloNormal;
varying vec3 vWotbHaloView;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vWotbHaloNormal = normalize(normalMatrix * normal);
vWotbHaloView = mvPosition.xyz;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWotbHaloNormal;
varying vec3 vWotbHaloView;
uniform vec4 wotbAngleBlend;`)
      .replace('#include <opaque_fragment>', `
float wotbViewDot = abs(dot(normalize(vWotbHaloView), normalize(vWotbHaloNormal)));
wotbViewDot = mix(wotbViewDot, 1.0 - wotbViewDot, wotbAngleBlend.z);
float wotbAngle = clamp((wotbViewDot - wotbAngleBlend.x) / (wotbAngleBlend.y - wotbAngleBlend.x), 0.0, 1.0);
diffuseColor.a *= pow(wotbAngle, wotbAngleBlend.w);
#include <opaque_fragment>`)
  }
}

export function setupAttachmentAnimation(model: THREE.Object3D, clips: THREE.AnimationClip[], getTurretDeg?: () => number,
  schedule?: Record<string, MotionCue[]>): RestartableMotion | null {
  const period = model.userData.wotbAttachmentRelayPeriod
  const previewMotion = schedule ?? model.userData.wotbAttachmentMotion
  const relay = validRelayPeriod(period, previewMotion) ? period : null
  // A live viewer angle does not certify the original battle's history.
  const controlled = model.userData.wotbTurretMotion !== undefined
  const bindings = model.userData.wotbTurretMotion?.bindings
  const drivers: NonNullable<ReturnType<typeof turretMotion>>[] = []
  let partial = controlled || (period !== undefined && (relay === null || !clips.length))
  const playable = clips.flatMap(clip => {
    const clock = clip.userData?.wotbMotionClock
    if (clock !== undefined && !validMotionClock(clock, clip.duration)) {
      partial = true
      return []
    }
    const tracks = clip.tracks.filter(track => {
      const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name)
      return !!THREE.PropertyBinding.findNode(model, nodeName)
    })
    if (clock && tracks.length !== clip.tracks.length) partial = true
    if (!tracks.length) return []
    const selected = tracks.length === clip.tracks.length
      ? clip : new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode)
    return [{ clip: selected, clock }]
  })
  if (!playable.length && !partial) return null
  const mixer = new THREE.AnimationMixer(model)
  const scheduled = previewMotion && typeof previewMotion === 'object' && !Array.isArray(previewMotion)
  const once = new Set<string>(Array.isArray(model.userData.wotbAttachmentOnce) ? model.userData.wotbAttachmentOnce : [])
  const samples = playable.map(({ clip, clock }) => {
    let cues: MotionCue[]
    if (scheduled && Object.hasOwn(previewMotion, clip.name)) {
      const raw: unknown = previewMotion[clip.name]
      if (Array.isArray(raw) && raw.every(event => validMotionCue(event, clock))) {
        cues = raw.slice().sort((a, b) => a.at - b.at)
      } else {
        partial = true
        cues = []
      }
    } else if (controlled && (!bindings || !Object.keys(bindings).length || Object.hasOwn(bindings, clip.name))) {
      // Missing evidence must not fall through to an unconditional loop.
      const driver = getTurretDeg && turretMotion(model, clips, clip)
      if (!driver) return () => {}
      drivers.push(driver)
      const apply = bindMotionClip(mixer, clip, [{ at: 0, repeats: 1 }], clock)
      return (now: number) => apply(driver.frameAt(now))
    } else {
      if (relay !== null) partial = true
      // Unscheduled clips in a cue-based export loop from the start. Older
      // exports instead identify one-shot clips by name.
      cues = [{ at: 0, repeats: !scheduled && once.has(clip.name) ? 1 : -1 }]
    }
    if (relay !== null && cues.length === 2) {
      const { at, repeats } = cues[0]
      const apply = bindMotionClip(mixer, clip, [{ at: 0, repeats }], clock)
      return (now: number, origin: number) => {
        const cycle = relayCycle(now, origin, relay, at)
        apply(cycle < 0 ? -1 : now - (origin + (cycle * relay + at)))
      }
    }
    const apply = bindMotionClip(mixer, clip, cues, clock)
    return (now: number, origin: number) => apply(now - origin)
  })
  // A legacy intro + loop wraps the whole preview before each clip is sampled.
  const duration = Math.max(0, ...playable.map(({ clip, clock }) => clock ? clock.duration / clock.playbackRate : clip.duration))
  const start = model.userData.wotbAttachmentLoopStart
  const loopStart = !controlled && !scheduled && !once.size && typeof start === 'number' && start >= 0 && start < duration ? start : null
  let begin: number | undefined
  function sample(now: number, origin = 0) {
    const elapsed = now - origin
    if (loopStart !== null && elapsed >= duration) {
      now = loopStart + (elapsed - duration) % (duration - loopStart)
      origin = 0
    }
    for (const apply of samples) apply(now, origin)
    mixer.update(0)
  }
  function observeTurret(now: number) {
    // Hidden previews keep their alarm history but cannot start a session.
    if (!drivers.length || !getTurretDeg || begin === undefined || !Number.isFinite(now)) return
    const angle = getTurretDeg()
    for (const driver of drivers) driver.observe(now, begin, angle)
  }
  return {
    partial,
    observeTurret,
    sample(elapsed) {
      if (drivers.length && begin !== undefined) sample(begin + elapsed, begin)
      else sample(elapsed)
    },
    restart() {
      begin = undefined
      for (const driver of drivers) driver.reset()
    },
    update(now) {
      if (!Number.isFinite(now)) return
      begin ??= now
      observeTurret(now)
      sample(now, begin)
    },
    dispose() {
      mixer.stopAllAction()
      mixer.uncacheRoot(model)
    },
  }
}

export function setupCosmeticMotion(model: THREE.Object3D): Motion | null {
  const bindings: Binding[] = []
  const swaps: Swap[] = []
  model.traverse(node => {
    const mesh = node as THREE.Mesh<THREE.BufferGeometry, THREE.Material>
    const source = mesh.material
    if (!mesh.isMesh || !(source instanceof THREE.MeshStandardMaterial || source instanceof THREE.MeshBasicMaterial)
        || !mesh.geometry?.getAttribute('uv')) return
    const scroll = textureScroll(source.userData?.wotbTextureScroll)
    if (!scroll || !source.map) return
    const clone = scrolledClone(source.map)
    let material: THREE.Material
    if (scroll.additiveTint) {
      material = additiveHalo(source, scroll.additiveTint, clone)
      mesh.castShadow = mesh.receiveShadow = false
    } else {
      const painted = source.clone()
      painted.map = clone
      material = painted
    }
    if (scroll.angleBlend) applyAngleBlend(material, scroll.angleBlend)
    swaps.push({ mesh, original: source, material })
    mesh.material = material
    bindings.push({ texture: clone, scroll })
  })
  if (!swaps.length) return null
  return {
    update(now: number) {
      for (const { texture, scroll } of bindings) {
        // x - floor(x) also wraps negative authored offsets and rates.
        const u = scroll.offset[0] + scroll.speed[0] * now
        const v = scroll.offset[1] + scroll.speed[1] * now
        texture.offset.set(u - Math.floor(u), v - Math.floor(v))
      }
    },
    dispose() {
      for (const { mesh, original, material } of swaps) if (mesh.material === material) mesh.material = original
      for (const { texture } of bindings) texture.dispose()
      for (const { material } of swaps) material.dispose()
      bindings.length = 0
      swaps.length = 0
    },
  }
}
