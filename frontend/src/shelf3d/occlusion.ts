import * as THREE from 'three';

// Ambient light reaches the inside of a bookcase only through its open front.
// Rather than bake that (books move, so a bake would hold stale shadows), each
// fragment works out how much of the opening it can see: the solid angle of a
// rectangular window, in closed form. Book sides add a second window for the
// slot between their neighbors, so a gap goes dark as it gets deeper and
// lightens again as soon as the neighbor leaves.

export type BayUniforms = {
  uBayMin: {value: THREE.Vector3}; uBayMax: {value: THREE.Vector3};
  uBayShape: {value: THREE.Vector2};      // x: gamma that stands in for bounced light, y: floor
  uBayPitch: {value: number};             // distance from one shelf to the next below it; the bounds above describe the top shelf
};
// free span x0..x1, slot front z, strength; `tops` is how high the neighbor on each side stands
export type SlotUniform = {value: THREE.Vector4; tops: {value: THREE.Vector2}};

export function bayUniforms(): BayUniforms {
  return {uBayMin: {value: new THREE.Vector3()}, uBayMax: {value: new THREE.Vector3()}, uBayShape: {value: new THREE.Vector2(.62, .035)}, uBayPitch: {value: 1000}};
}
export const openSlot = (): SlotUniform => ({value: new THREE.Vector4(-100, 100, 0, 0), tops: {value: new THREE.Vector2(1e3, 1e3)}});

const header = /* glsl */`
uniform vec3 uBayMin; uniform vec3 uBayMax; uniform vec2 uBayShape; uniform float uBayPitch; uniform vec4 uSlot; uniform vec2 uSlotTop;
varying vec3 vOccPosition; varying vec3 vOccNormal;
// How far the shelf this fragment belongs to sits below the top one. A shelf board's upper face
// belongs to the bay above it, its lower face to the bay beneath.
float bayDrop() { return floor((vOccPosition.y - uBayMin.y + .011) / uBayPitch) * uBayPitch; }
float shelfOcclusion() {
  vec3 p = vOccPosition; float visible = 1.0;
  float depth = uBayMax.z - p.z, drop = bayDrop(), low = uBayMin.y + drop, high = uBayMax.y + drop;
  if (depth > 0.0 && p.x > uBayMin.x - .002 && p.x < uBayMax.x + .002 && p.y > low - .002 && p.y < high + .002) {
    float d = max(depth, 1e-4);
    float across = (atan(max(p.x - uBayMin.x, 0.0) / d) + atan(max(uBayMax.x - p.x, 0.0) / d)) / PI;
    float upright = (atan(max(p.y - low, 0.0) / d) + atan(max(high - p.y, 0.0) / d)) / PI;
    visible = across * upright;
  }
  float slotDepth = uSlot.z - p.z;
  if (uSlot.w > 0.0 && slotDepth > 0.0) {
    float d = max(slotDepth, 1e-4);
    float slot = (atan(max(p.x - uSlot.x, 0.0) / d) + atan(max(uSlot.y - p.x, 0.0) / d)) / PI;
    // Above a shorter neighbor the side stands in the open bay again.
    float nx = normalize(vOccNormal).x, clear = smoothstep(-.004, .03, p.y - (nx > 0.0 ? uSlotTop.y : uSlotTop.x));
    visible *= mix(1.0, slot, uSlot.w * abs(nx) * (1.0 - .85 * clear));
  }
  return uBayShape.y + (1.0 - uBayShape.y) * pow(visible, uBayShape.x);
}`;

export function occlude<T extends THREE.Material>(material: T, bay: BayUniforms, slot: SlotUniform, extra?: (shader: THREE.WebGLProgramParametersWithUniforms) => void, key = '') {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, bay, {uSlot: slot, uSlotTop: slot.tops});
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOccPosition; varying vec3 vOccNormal;')
      .replace('#include <project_vertex>', /* glsl */`#include <project_vertex>
        vOccPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vOccNormal = mat3(modelMatrix) * objectNormal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + header)
      .replace('#include <aomap_fragment>', /* glsl */`#include <aomap_fragment>
        float shelfAo = shelfOcclusion();
        // Where a standing book meets the shelf the light dies in a tight line.
        float foot = mix(1.0, .4 + .6 * smoothstep(0.0, .006, vOccPosition.y - uBayMin.y - bayDrop()), uSlot.w);
        reflectedLight.directDiffuse *= foot;
        reflectedLight.indirectDiffuse *= shelfAo * foot;
        reflectedLight.indirectSpecular *= shelfAo;
        #if defined( USE_CLEARCOAT )
          clearcoatSpecularIndirect *= shelfAo;
        #endif
        #if defined( USE_SHEEN )
          sheenSpecularIndirect *= shelfAo;
        #endif`);
    extra?.(shader);
  };
  material.customProgramCacheKey = () => 'shelf-occlusion' + key;
  return material;
}
