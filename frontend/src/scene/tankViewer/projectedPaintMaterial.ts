import * as THREE from 'three'
import type { CamoAnimation } from './projectedPaint.js'

export type PhaseRow = [number, number, number, number]
export type Pulse = { params: CamoAnimation['params']; phase: PhaseRow }

const decimal = (value: number) => value.toFixed(8)

const SRGB_TO_LINEAR = `
float wotbSrgbToLinear(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
vec3 wotbSrgbToLinear(vec3 c) {
  return vec3(wotbSrgbToLinear(c.r), wotbSrgbToLinear(c.g), wotbSrgbToLinear(c.b));
}
`

export type PaintMaps = {
  normal?: THREE.Texture
  normalBlend?: number
  rm?: THREE.Texture
}

export type PaintExtras = {
  tint?: [number, number, number, number]
  decalTint?: [number, number, number, number]
  tileScale?: [number, number]
  tileShear?: [number, number]
  tileOffset?: [number, number]
  tileRotation?: number
  emission?: [number, number, number]
  emissionAlpha?: boolean
}

export function buildPaint(source: THREE.MeshStandardMaterial, tile: THREE.Texture, coverage: THREE.Texture,
                           channel: string, scale: [number, number], alpha: number,
                           pulse: Pulse | null, pbr: boolean,
                           timeUniform: { value: number }, projectedMaps?: PaintMaps,
                           extras?: PaintExtras): THREE.MeshStandardMaterial {
  const material = source.clone()
  // decalNormalMap and decalRMMap are defined only by the client PBR shader.
  const maps = pbr ? projectedMaps : undefined
  // The generated GLSL differs only by these code-shaping flags; all pulse
  // numbers are uniforms, so two looks with different constants may share a
  // program while keeping their own uniforms. `aniMask` changes the emitted
  // mask expression and must be part of the key (otherwise a cached program
  // from a sibling camo can be reused with the wrong branch).
  const cacheKey = 'tank-camouflage:' + channel + ':' + (pulse ? 'pulse' : 'static')
    + (pulse?.params.aniMask ? ':am' : pulse ? ':nm' : '')
    + (pbr ? ':pbr' : ':legacy')
    + (maps?.normal ? ':n' : '') + (maps?.rm ? ':r' : '') + (extras?.emission ? ':e' : '')
  material.customProgramCacheKey = () => cacheKey
  // The client keeps the tank's base normal (N) and UDN-blends the decal
  // normal into it (pbr-fp.sl 405–416). If the tank already has a normal map,
  // keep it so the tangent frame and the partial-mask blend use the real base
  // normal; otherwise bind the decal map only to establish the tangent frame.
  if (maps?.normal && !source.normalMap) {
    material.normalMap = maps.normal
    material.normalScale.set(0, 0)
  }
  material.onBeforeCompile = shader => {
    shader.uniforms.wotbCamoTile = { value: tile }
    shader.uniforms.wotbCamoCoverage = { value: coverage }
    shader.uniforms.wotbCamoScale = { value: new THREE.Vector2(...scale) }
    shader.uniforms.wotbCamoAlpha = { value: alpha }
    shader.uniforms.wotbCamoTint = { value: new THREE.Vector4(...(extras?.tint ?? [1, 1, 1, 1])) }
    shader.uniforms.wotbCamoDecalTint = { value: new THREE.Vector4(...(extras?.decalTint ?? [1, 1, 1, 1])) }
    shader.uniforms.wotbCamoTileScale = { value: new THREE.Vector2(...(extras?.tileScale ?? [1, 1])) }
    shader.uniforms.wotbCamoTileShear = { value: new THREE.Vector2(...(extras?.tileShear ?? [0, 0])) }
    shader.uniforms.wotbCamoTileOffset = { value: new THREE.Vector2(...(extras?.tileOffset ?? [0, 0])) }
    shader.uniforms.wotbCamoTileRotation = { value: extras?.tileRotation ?? 0 }
    if (extras?.emission) {
      shader.uniforms.wotbCamoEmission = { value: new THREE.Vector3(...extras.emission) }
      shader.uniforms.wotbCamoEmissionAlpha = { value: extras.emissionAlpha ? 1 : 0 }
    }
    if (maps?.normal) {
      shader.uniforms.wotbCamoNormal = { value: maps.normal }
      shader.uniforms.wotbCamoNormalBlend = { value: maps.normalBlend ?? 0.5 }
    }
    if (maps?.rm) shader.uniforms.wotbCamoRm = { value: maps.rm }
    if (pulse) {
      shader.uniforms.wotbCamoTime = timeUniform
      shader.uniforms.wotbCamoPhase = { value: new THREE.Vector4(...pulse.phase) }
      // Per-material pulse constants as uniforms: the program source is then
      // independent of the numbers, so sibling looks with different windows
      // can reuse the same program without inheriting each other's pulse.
      shader.uniforms.wotbCamoPulseA = { value: new THREE.Vector4(
        pulse.params.aniAmplitude, pulse.params.speed, pulse.params.middle, pulse.params.width) }
      shader.uniforms.wotbCamoPulseB = { value: new THREE.Vector4(
        pulse.params.smooth, pulse.params.power, pulse.params.waveLength, pulse.params.waveSpeed) }
    }
    // Client pulse window (wotblitz pbr-vp.sl 270-276): the wave reads the raw
    // vertex Y before any static transform, interpolated per vertex.
    shader.vertexShader = (pulse ? `
      varying vec2 vWotbCamoUv;
      varying float vWotbCamoX;
      varying float vWotbCamoY;
      varying float vWotbCamoZ;
      varying float vWotbCamoW;
varying vec2 vWotbCamoMaskUv;
      uniform float wotbCamoTime;
      uniform vec4 wotbCamoPhase;
      uniform vec4 wotbCamoPulseA; // amplitude, speed, middle, width
      uniform vec4 wotbCamoPulseB; // smooth, power, waveLength, waveSpeed
    ` : 'varying vec2 vWotbCamoUv;\nvarying vec2 vWotbCamoMaskUv;\n')
      + shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
vWotbCamoUv = uv;
vWotbCamoMaskUv = uv;` + (pulse ? `;
{
  float wotbNativeY = dot(wotbCamoPhase, vec4(position, 1.0));
  float wotbWindow = wotbCamoPulseA.x * sin(wotbCamoTime * wotbCamoPulseA.y);
  vWotbCamoZ = 1.0 / wotbCamoPulseB.x;
  vWotbCamoX = (wotbCamoPulseA.z - 0.5 * wotbCamoPulseA.w + wotbWindow - wotbCamoPulseB.x) * vWotbCamoZ;
  vWotbCamoY = (wotbCamoPulseA.z + 0.5 * wotbCamoPulseA.w + wotbWindow) * vWotbCamoZ;
  vWotbCamoW = 0.5 * wotbCamoPulseB.y * (1.0 + cos(wotbNativeY * wotbCamoPulseB.z + wotbCamoTime * wotbCamoPulseB.w));
}` : ''))
    const pulseFragmentPrelude = pulse ? `
      varying float vWotbCamoX;
      varying float vWotbCamoY;
      varying float vWotbCamoZ;
      varying float vWotbCamoW;
    ` : ''
    // Selector from the brightness band (pbr-fp.sl 372-385 / lit-materials-fp.sl 321-332).
    const selector = pulse ? `
      float wotbCamoBrightness = dot(wotbCamoTexel.rgb, vec3(${decimal(1 / 3)}));
      float wotbCamoSelector = clamp(wotbCamoBrightness * vWotbCamoZ - vWotbCamoX, 0.0, 1.0)
        - clamp(wotbCamoBrightness * vWotbCamoZ - vWotbCamoY, 0.0, 1.0);
      float wotbCamoCoverage = ${(pulse.params.aniMask
        ? 'clamp(wotbCamoStrength * wotbCamoAlpha, 0.0, 1.0)'
        : 'clamp(wotbCamoTexel.a * wotbCamoStrength * wotbCamoAlpha, 0.0, 1.0)')};
      float wotbCamoAnimMask = ${pulse.params.aniMask
        ? (pbr ? 'wotbCamoTexel.a' : 'wotbCamoTexel.a * wotbCamoCoverage')
        : 'wotbCamoCoverage'};
    ` : ''
    const baseBlend = !pulse
      ? [
        'float wotbCamoCoverage = clamp(wotbCamoTexel.a * wotbCamoStrength * wotbCamoAlpha, 0.0, 1.0);',
        'diffuseColor.rgb = mix(diffuseColor.rgb, wotbCamoTexel.rgb, wotbCamoCoverage);',
      ]
      : pbr
        // The client adds the pulse to the sRGB pattern before the linear
        // conversion (pbr-fp.sl 382-403), so pulse materials sample the tile undecoded.
        ? [
          'vec3 wotbCamoPattern = wotbCamoTexel.rgb;',
          'wotbCamoPattern += wotbCamoPattern * (wotbCamoAnimMask * vWotbCamoW * wotbCamoSelector);',
          'diffuseColor.rgb = mix(diffuseColor.rgb, wotbSrgbToLinear(wotbCamoPattern), wotbCamoCoverage);',
        ]
        : [
          'vec3 wotbCamoColorLinear = wotbSrgbToLinear(wotbCamoTexel.rgb);',
          'diffuseColor.rgb = mix(diffuseColor.rgb, wotbCamoColorLinear, wotbCamoCoverage);',
        ]
    const mapFragment = [
      '#include <map_fragment>',
      // `albedoFlatColor` is the client's flatColor/baseColorFactor: it tints the
      // vehicle albedo before the decal is composited (lit-materials-fp.sl 216,
      // pbr-fp.sl 275), not the decal layer itself.
      'diffuseColor.rgb *= wotbCamoTint.rgb;',
      'vec4 wotbCamoTexel = texture2D(wotbCamoTile, wotbCamoSampleUv(vWotbCamoUv));',
      'wotbCamoTexel *= wotbCamoDecalTint;',
      // The vehicle mask is sampled at the base UV; only the decal layer uses
      // varTexCoord0.zw (pbr-fp.sl 308, lit-materials-fp.sl 288).
      'float wotbCamoStrength = texture2D(wotbCamoCoverage, vWotbCamoMaskUv).' + channel.toLowerCase() + ';',
      ...selector.split('\n').filter(Boolean),
      ...baseBlend,
    ].join('\n')
shader.fragmentShader = pulseFragmentPrelude
      + 'uniform sampler2D wotbCamoTile;\nuniform sampler2D wotbCamoCoverage;\nuniform vec2 wotbCamoScale;\nuniform float wotbCamoAlpha;\n'
      + 'uniform vec4 wotbCamoTint;\nuniform vec4 wotbCamoDecalTint;\n'
      + 'uniform vec2 wotbCamoTileScale;\nuniform vec2 wotbCamoTileShear;\nuniform vec2 wotbCamoTileOffset;\n'
      + 'uniform float wotbCamoTileRotation;\n'
      + `vec2 wotbCamoSampleUv(vec2 uv) {
  vec2 p = uv * wotbCamoScale - 0.5;
  p *= wotbCamoTileScale;
  p += vec2(p.y * wotbCamoTileShear.x, p.x * wotbCamoTileShear.y);
  float c = cos(wotbCamoTileRotation);
  float s = sin(wotbCamoTileRotation);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  return p + wotbCamoTileOffset + 0.5;
}
`
      + (maps?.normal
        ? 'uniform sampler2D wotbCamoNormal;\nuniform float wotbCamoNormalBlend;\n' : '')
      + (maps?.rm ? 'uniform sampler2D wotbCamoRm;\n' : '')
      + (extras?.emission ? 'uniform vec3 wotbCamoEmission;\nuniform float wotbCamoEmissionAlpha;\n' : '')
      + SRGB_TO_LINEAR + '\n'
      + 'varying vec2 vWotbCamoUv;\nvarying vec2 vWotbCamoMaskUv;\n'
      + shader.fragmentShader.replace('#include <map_fragment>', mapFragment)
    if (pbr) {
      // Match pbr-fp.sl:502 after the linear albedo blend, before the BRDF.
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_fragment>', `
diffuseColor.rgb = clamp(diffuseColor.rgb, 0.0, 1.0);
#include <lights_physical_fragment>`)
    }
    if (maps?.normal) {
      // Client pbr-fp.sl reads the DXT5nm RG pair and reconstructs Z, then blends
      // in tangent space with NormalBlendUDN(n1,n2)=normalize((n1.xy+n2.xy,n1.z))
      // followed by the two-step lerp at 405–416. Reproduce that exactly; a
      // plain world-space mix leaves invalid normals in partial mask areas.
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifdef USE_NORMALMAP_TANGENTSPACE
{
  vec2 wotbCamoNormalXY = texture2D(wotbCamoNormal, wotbCamoSampleUv(vWotbCamoUv)).xy * 2.0 - 1.0;
  vec3 wotbCamoNormalT = vec3(wotbCamoNormalXY, sqrt(max(0.0, 1.0 - dot(wotbCamoNormalXY, wotbCamoNormalXY))));
  vec3 wotbCamoBaseT = normalize(transpose(tbn) * normal);
  vec3 wotbCamoBlendedT = normalize(vec3(wotbCamoBaseT.xy + wotbCamoNormalT.xy, wotbCamoBaseT.z));
  float wotbCamoBlend = clamp(wotbCamoNormalBlend * wotbCamoCoverage, 0.0, 1.0);
  vec3 wotbCamoOutT = mix(wotbCamoBaseT, wotbCamoBlendedT, clamp(2.0 * wotbCamoBlend, 0.0, 1.0));
  wotbCamoOutT = mix(wotbCamoOutT, wotbCamoNormalT, clamp(2.0 * (wotbCamoBlend - 0.5), 0.0, 1.0));
  normal = normalize(tbn * wotbCamoOutT);
}
#endif`)
    }
    if (maps?.rm) {
      // Decoded dual-channel RM (export_tank_glb decode_dds): R=roughness,
      // G=metallic, B=0. The client projects these through the same mask.
      shader.fragmentShader = shader.fragmentShader.replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
{
  vec4 wotbCamoRmTexel = texture2D(wotbCamoRm, wotbCamoSampleUv(vWotbCamoUv));
  roughnessFactor = mix(roughnessFactor, wotbCamoRmTexel.r, wotbCamoCoverage);
  metalnessFactor = mix(metalnessFactor, wotbCamoRmTexel.g, wotbCamoCoverage);
}`)
      // Blitz Ultra's pbr-lighting.slh clips the IBL reflection to the
      // hemisphere of the geometric normal. Sharp metallic decals expose
      // the missing clip as reflections from the wrong side of the surface.
      const lightsMaps = THREE.ShaderChunk.lights_fragment_maps
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_maps>',
        lightsMaps.replace(
          'radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );',
          `
            #ifdef ENVMAP_TYPE_CUBE_UV
              if (wotbCamoCoverage > 0.0) {
                float wotbCamoRoughness = clamp(roughnessFactor, 0.0, 1.0);
                float wotbNdotV = max(dot(geometryNormal, geometryViewDir), 0.0001);
                vec3 wotbReflection = normalize(2.0 * wotbNdotV * geometryNormal - geometryViewDir);
                wotbReflection = mix(geometryNormal, wotbReflection, clamp(1.35 * (1.0 - wotbCamoRoughness), 0.0, 1.0));
                wotbReflection += clamp(-dot(nonPerturbedNormal, wotbReflection), 0.0, 1.0) * nonPerturbedNormal;
                vec3 wotbReflectionWorld = transformDirectionByInverseViewMatrix(wotbReflection, viewMatrix);
                radiance += textureCubeUV(envMap, envMapRotation * wotbReflectionWorld, wotbCamoRoughness).rgb * envMapIntensity;
              } else
            #endif
            {
              radiance += getIBLRadiance(geometryViewDir, geometryNormal, material.roughness);
            }
          `))
    }
    if (extras?.emission) {
      // Client TILED_DECAL_EMISSIVE_COLOR: emission = mask * decalAlpha *
      // emissiveColor (pbr-fp.sl 366); `useBaseColorAlphaAsEmissive` selects
      // the decal alpha as the modulation source.
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
{
  float wotbCamoEmissionMask = mix(1.0, wotbCamoTexel.a, wotbCamoEmissionAlpha);
  totalEmissiveRadiance += wotbCamoEmission * (wotbCamoStrength * wotbCamoEmissionMask);
}
#include <opaque_fragment>`)
    }
    if (pulse && !pbr) {
      // Legacy client branch: the pulse joins the lit result as an emission
      // accumulation after lighting (lit-materials-fp.sl 319-339).
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
{
  vec3 wotbCamoEmission = wotbSrgbToLinear(wotbCamoTexel.rgb) * (wotbCamoAnimMask * vWotbCamoW * wotbCamoSelector);
  outgoingLight += wotbCamoEmission;
}
#include <opaque_fragment>`)
    }
  }
  return material
}
