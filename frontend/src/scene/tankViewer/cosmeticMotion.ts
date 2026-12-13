import * as THREE from 'three'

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
type RestartableMotion = Motion & { restart(): void }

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

export function setupAttachmentAnimation(model: THREE.Object3D, clips: THREE.AnimationClip[]): RestartableMotion | null {
  const previewClips: unknown = model.userData.wotbPreviewAnimations
  const selectedClips = Array.isArray(previewClips)
    ? previewClips.flatMap(index => Number.isInteger(index) && clips[index] ? [clips[index]] : [])
    : clips
  const playable = selectedClips.flatMap(clip => {
    const tracks = clip.tracks.filter(track => {
      const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name)
      return !!THREE.PropertyBinding.findNode(model, nodeName)
    })
    if (!tracks.length) return []
    return [tracks.length === clip.tracks.length
      ? clip : new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode)]
  })
  if (!playable.length) return null
  const mixer = new THREE.AnimationMixer(model)
  const previewMotion = model.userData.wotbAttachmentMotion
  if (previewMotion && typeof previewMotion === 'object' && !Array.isArray(previewMotion)) {
    const scheduled = playable.map(clip => {
      const raw: unknown = Object.hasOwn(previewMotion, clip.name) ? previewMotion[clip.name] : undefined
      const events: { at: number; repeats: number }[] = Array.isArray(raw) ? raw.filter(event => event && Number.isFinite(event.at)
        && event.at >= 0 && Number.isInteger(event.repeats) && event.repeats >= -1)
        .sort((a, b) => a.at - b.at) : [{ at: 0, repeats: -1 }]
      const action = mixer.clipAction(clip)
      action.play()
      action.paused = true
      return { action, duration: clip.duration, events }
    })
    let begin: number | undefined
    return {
      restart() { begin = undefined },
      update(now) {
        begin ??= now
        const previewTime = now - begin
        for (const { action, duration, events } of scheduled) {
          let event: typeof events[number] | undefined
          for (const next of events) {
            if (next.at > previewTime) break
            event = next
          }
          if (!event || event.repeats === 0) {
            // A native stop cue releases this track back to the exported rest pose.
            action.enabled = false
            continue
          }
          action.enabled = true
          if (duration <= 0) continue
          const elapsed = previewTime - event.at
          action.time = event.repeats > 0 && elapsed >= duration * event.repeats ? duration : elapsed % duration
        }
        mixer.update(0)
      },
      dispose() {
        mixer.stopAllAction()
        mixer.uncacheRoot(model)
      },
    }
  }

  const once = new Set<string>(Array.isArray(model.userData.wotbAttachmentOnce) ? model.userData.wotbAttachmentOnce : [])
  const actions = playable.map(clip => {
    const action = mixer.clipAction(clip)
    if (once.has(clip.name)) {
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    return action.play()
  })
  const duration = Math.max(...playable.map(clip => clip.duration))
  const start = model.userData.wotbAttachmentLoopStart
  const loopStart = typeof start === 'number' && start >= 0 && start < duration ? start : null
  let begin: number | undefined
  let previousElapsed = 0
  return {
    restart() {
      begin = undefined
      previousElapsed = 0
      mixer.setTime(0)
      for (const action of actions) action.reset().play()
    },
    update(now) {
      begin ??= now
      const elapsed = now - begin
      if (once.size) {
        mixer.update(Math.max(0, elapsed - previousElapsed))
        previousElapsed = elapsed
      } else {
        mixer.setTime(loopStart !== null && elapsed >= duration
          ? loopStart + (elapsed - duration) % (duration - loopStart) : elapsed)
      }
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
