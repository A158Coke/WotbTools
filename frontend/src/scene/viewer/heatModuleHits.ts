import * as THREE from 'three'

export const HEAT_DEPTH_EPSILON_GLSL = '1e-7'

const MODULE_HITS_FRAG = `
    precision highp float;
    uniform sampler2D trackHits;
    uniform sampler2D gunHits;
    uniform highp sampler2D trackDepth;
    uniform highp sampler2D gunDepth;
    uniform highp sampler2D previousDepth;
    uniform bool layered;
    uniform bool hasPrevious;
    uniform vec2 resolution;

    void main() {
      vec2 uv = gl_FragCoord.xy / resolution;
      vec4 track = texture2D(trackHits, uv);
      vec4 gun = texture2D(gunHits, uv);
      float td = track.a > 0.0 ? texture2D(trackDepth, uv).r : 1.0;
      float gd = gun.a > 0.0 ? texture2D(gunDepth, uv).r : 1.0;
      if (hasPrevious) {
        float cutoff = texture2D(previousDepth, uv).r + ${HEAT_DEPTH_EPSILON_GLSL};
        if (td <= cutoff) td = 1.0;
        if (gd <= cutoff) gd = 1.0;
      }
      float nearest = min(td, gd);
      if (nearest >= 1.0) discard;
      // 聚合保留两个种类的首个命中；分层只写当前候选深度，等深时两个种类各计一次。
      float amount = (td < 1.0 && (!layered || td == nearest) ? track.r : 0.0)
                   + (gd < 1.0 && (!layered || gd == nearest) ? gun.r : 0.0);
      gl_FragDepth = nearest;
      gl_FragColor = vec4(amount, 0.0, amount, 1.0);
    }
`

export function createHeatModuleHits(track: THREE.WebGLRenderTarget, gun: THREE.WebGLRenderTarget) {
  const material = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: MODULE_HITS_FRAG,
    blending: THREE.AdditiveBlending,
    uniforms: {
      trackHits: { value: track.texture }, gunHits: { value: gun.texture },
      trackDepth: { value: null }, gunDepth: { value: null }, previousDepth: { value: null },
      layered: { value: false }, hasPrevious: { value: false },
      resolution: { value: new THREE.Vector2() },
    },
  })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  quad.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(quad)

  return {
    targets: [track, gun],
    draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, pass: 'aggregate' | 'depth' | 'color',
      previousDepth: THREE.DepthTexture | null = null) {
      const uniforms = material.uniforms
      uniforms.trackDepth.value = track.depthTexture
      uniforms.gunDepth.value = gun.depthTexture
      uniforms.previousDepth.value = previousDepth
      uniforms.hasPrevious.value = !!previousDepth
      uniforms.layered.value = pass !== 'aggregate'
      uniforms.resolution.value.set(track.width, track.height)
      material.depthTest = pass !== 'aggregate'
      material.depthFunc = pass === 'color' ? THREE.EqualDepth : THREE.LessEqualDepth
      material.depthWrite = pass === 'depth'
      material.colorWrite = pass !== 'depth'
      renderer.render(scene, camera)
    },
    dispose() {
      material.dispose()
      quad.geometry.dispose()
    },
  }
}
