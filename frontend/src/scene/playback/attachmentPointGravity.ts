import { InstancedBufferAttribute, Vector3, Vector4, type InstancedBufferGeometry } from 'three'
import { spriteSegmentCode, spriteSegmentUniforms, type AlphaSegments } from './attachmentAlphaCurve.js'
import type { Vec3 } from './ambientParticleSchema.js'
import { softParticleVertex } from './softParticleShader.js'
import { hash } from './attachmentParticleBirths.js'

// Only the constant, unbounded, world-aligned attraction with a fixed
// random sphere target and removal on entry is represented here.
export type PointGravity = {
  center: Vec3
  radius: number
  power: Vec3
  powerVariation: Vec3
  spin: Vec3
  spinVariation: Vec3
  animation?: AlphaSegments
}

export function pointUniforms(force?: PointGravity) {
  if (!force) return {}
  const [x, y, z] = force.center
  return {
    uPointSphere: { value: new Vector4(x, z, -y, force.radius) },
    uPointForce: { value: new Vector3(...force.power) },
    uPointVariation: { value: new Vector3(...force.powerVariation) },
    ...spriteSegmentUniforms('PointAnimation', force.animation),
  }
}

export function pointAttributes(geometry: InstancedBufferGeometry, force: PointGravity, randomSign: boolean) {
  const target = new InstancedBufferAttribute(new Float32Array(geometry.instanceCount * 3), 3)
  const spin = new InstancedBufferAttribute(new Float32Array(geometry.instanceCount * 3), 3)
  geometry.setAttribute('aPointTarget', target)
  geometry.setAttribute('aPointSpin', spin)
  return (serial: number, slot: number) => {
    // The native table and pointer indices cannot be recovered from a replay.
    // Use a repeatable display table, stable for the lifetime of this birth.
    const key = Math.floor(hash(serial + .19) * 1024)
    const azimuth = 2 * Math.PI * hash(key + .25), z = 1 - 2 * hash(key + .75)
    const xy = Math.sqrt(1 - z * z)
    target.setXYZ(slot, xy * Math.cos(azimuth), z, -xy * Math.sin(azimuth))
    const sign = randomSign && hash(serial + .5) < .5 ? -1 : 1
    for (let axis = 0; axis < 3; axis++) {
      const value = force.spin[axis] + force.spinVariation[axis] * hash(serial + (axis + 1) / 8)
      spin.setComponent(slot, axis, randomSign ? sign * Math.abs(value) : value)
    }
  }
}

export function pointVertex(force: PointGravity) {
  return /* glsl */ `
    uniform vec2 uPointClock;
    uniform vec4 uPointSphere;
    uniform vec3 uPointForce;
    uniform vec3 uPointVariation;
    attribute vec4 aPointStep;
    attribute vec3 aPointTarget;
    attribute vec3 aPointSpin;
    ${spriteSegmentCode('PointAnimation', force.animation)}

    // Separate repeatable draws by birth, step and axis. No mutable RNG
    // cursor is shared with another instance, camera or render pass.
    float pointDraw(uint index) {
      uint x = (index + 1u) * 0x9e3779b1u;
      x = (x ^ (x >> 15u)) * 0x85ebca6bu;
      x = (x ^ (x >> 13u)) * 0xc2b2ae35u;
      return float((x ^ (x >> 16u)) >> 8u) / 16777216.0;
    }

    vec3 pointPower(int tick) {
      uint n = (uint(aPointStep.w) * 192u + uint(tick)) * 3u;
      vec3 randoms = vec3(pointDraw(n), pointDraw(n + 1u), pointDraw(n + 2u));
      return (uPointForce + (randoms * 2.0 - 1.0) * uPointVariation).xzy;
    }

    void advancePointFrame(inout vec2 frame, float age, float dt) {
      float rate = ${force.animation ? 'segmentedPointAnimation(age / aState.y)' : '1.0'};
      frame.y += dt * uFrameFPS * rate;
      // Exactly one keeps the old frame and its full blend weight.
      if (frame.y > 1.0) {
        frame.x += floor(frame.y);
        frame.y = fract(frame.y);
        if (frame.x >= uFrameCount) frame.x = uLoopFrames > 0.5 ? 0.0 : uFrameCount - 1.0;
      }
    }

    vec3 orientedCorner(vec2 corner, vec3 angles) {
      vec3 s = sin(angles), c = cos(angles);
      // Rotate the camera basis around Z, then Y and X. DAVA stores
      // the first two angles in the opposite order to the rotation axes.
      vec2 r = mat2(c.z, s.z, -s.z, c.z) * vec2(corner.x, -corner.y);
      return vec3(c.x * r.x, c.y * r.y + s.y * s.x * r.x, s.y * r.y - c.y * s.x * r.x);
    }

    void main() {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      #if DISPLAY_LOD == 1
        float dist = length(center.xyz);
        int lod = dist < uLodDistances.x ? 0 : dist < uLodDistances.y ? 1 : dist < uLodDistances.z ? 2 : 3;
        if (uLodMask[lod] == 0.0) return;
      #endif
      int warm = int(aPointStep.y);
      int steps = warm + int(uPointClock.x - aPointStep.z);
      float age = aPointStep.x + float(warm) / 30.0 + float(steps - warm) / 60.0;
      if (age >= aState.y) return;
      // The exporter admits zero local emitter offset only. mesh.position
      // is the effect origin shared by spawn and sphere. Integrate both
      // relative to it and apply its translation once via center above.
      vec3 relativeWorld = mat3(modelMatrix) * aSpawn;
      vec3 velocity = vec3(0.0);
      vec2 animation = vec2(0.0);
      bool killed = false;
      vec3 destination = uPointSphere.xyz + aPointTarget * uPointSphere.w;
      // The first update consumes the within-batch age. At most another
      // 180 display ticks fit in the supported three-second lifetime.
      for (int tick = 0; tick <= 180; tick++) {
        if (tick > steps) break;
        float dt = tick == 0 ? aPointStep.x : (tick <= warm ? 1.0 / 30.0 : 1.0 / 60.0);
        relativeWorld += velocity * dt;
        vec3 delta = uPointSphere.xyz - relativeWorld;
        killed = dot(delta, delta) <= uPointSphere.w * uPointSphere.w;
        if (killed && tick < steps) return;
        if (!killed) velocity += normalize(destination - relativeWorld) * pointPower(tick) * dt;
        float t = aPointStep.x + float(min(tick, warm)) / 30.0 + float(max(0, tick - warm)) / 60.0;
        advancePointFrame(animation, t, dt);
      }
      if (!killed) {
        age += uPointClock.y;
        if (age >= aState.y) return;
        relativeWorld += velocity * uPointClock.y;
        advancePointFrame(animation, age, uPointClock.y);
      }
      // A hit marks the particle for release on the next tick. This draw
      // reads the terminal color, but keeps the just-computed size and frame.
      float overLife = age / aState.y;
      vOverLife = killed ? (aState.y + 0.1) / aState.y : overLife;
      #if ALPHA_SEGMENTS > 0
        vOpacity = clamp(segmentedAlpha(vOverLife), 0.0, 1.0);
      #else
        vOpacity = curveAt(uAlphaCurve, vOverLife);
      #endif
      if (vOpacity <= 0.0) return;
      vFrame = animation.x;
      vNextFrame = uLoopFrames > 0.5 ? mod(vFrame + 1.0, uFrameCount) : min(vFrame + 1.0, uFrameCount - 1.0);
      vFrameBlend = animation.y;
      vCornerUv = vec2(uv.x, 1.0 - uv.y);
      vec2 size = vec2(aState.z * curveAt(uSizeCurve, overLife), aSizeY * curveAt(uSizeCurveY, overLife));
      vec2 corner = (vCornerUv - 0.5 - 0.5 * uPivot) * size;
      vec3 angles = vec3(0.0, 0.0, aState.w) + aPointSpin * age;
      center.xyz += mat3(viewMatrix) * relativeWorld + orientedCorner(corner, angles);
      ${softParticleVertex}
      gl_Position = projectionMatrix * center;
      // @garageFogView
      // @mapFogView center.xyz
      #include <logdepthbuf_vertex>
    }`
}
