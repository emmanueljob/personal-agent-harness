import * as THREE from 'three';

// Depth of field for the moment a book is in the hand. The eye leaves the shelf
// for the book, so everything well behind the book goes soft and a little darker.
// The scene is drawn once into an offscreen target and resolved by one gather
// pass; while every book is on the shelf the pass is skipped entirely.
const TAPS = 64;

export class Focus {
  private target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: THREE.ShaderMaterial;
  private size = new THREE.Vector2();

  constructor(private renderer: THREE.WebGLRenderer) {
    this.target = new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1)});
    this.material = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, transparent: true, blending: THREE.NoBlending,
      uniforms: {
        tColor: {value: this.target.texture}, tDepth: {value: this.target.depthTexture}, uTexel: {value: new THREE.Vector2()},
        uNear: {value: .05}, uFar: {value: 30}, uFocus: {value: 1}, uAmount: {value: 0}, uRadius: {value: 12},
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        #include <packing>
        uniform sampler2D tColor; uniform sampler2D tDepth; uniform vec2 uTexel;
        uniform float uNear, uFar, uFocus, uAmount, uRadius;
        varying vec2 vUv;
        // 0 in focus .. 1 as soft as it gets: only what lies well behind the book loses focus.
        float softness(vec2 at) {
          float distance = -perspectiveDepthToViewZ(texture2D(tDepth, at).x, uNear, uFar);
          return uAmount * smoothstep(uFocus + .16, uFocus + .56, distance);
        }
        void main() {
          float soft = softness(vUv);
          vec4 sum = texture2D(tColor, vUv); float weight = 1.0;
          if (soft > .004) {
            // The spiral of samples is turned by a different angle at every pixel: the same spiral
            // everywhere prints its own pattern over fine lettering.
            float spin = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
            for (int i = 0; i < ${TAPS}; i++) {
              float turn = spin + float(i) * 2.39996323, reach = sqrt((float(i) + .5) / ${TAPS}.0) * soft * uRadius;
              vec2 at = vUv + vec2(cos(turn), sin(turn)) * reach * uTexel;
              // A sharp book in front never smears into the blur behind it.
              float w = smoothstep(.25, .6, softness(at) / soft);
              sum += texture2D(tColor, at) * w; weight += w;
            }
          }
          // The page shows through wherever the scene left the canvas clear, so alpha is carried
          // along (premultiplied) and the color is graded on its own.
          sum /= weight;
          gl_FragColor = vec4(sum.rgb / max(sum.a, 1e-4) * (1.0 - .2 * soft), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          gl_FragColor = vec4(gl_FragColor.rgb * sum.a, sum.a);
        }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material); quad.frustumCulled = false; this.scene.add(quad);
  }

  // `amount` 0..1 is how far the book has come away from the shelf; `distance` is how far the book is from the eye.
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, amount: number, distance: number) {
    const {renderer, target} = this, size = renderer.getDrawingBufferSize(this.size), u = this.material.uniforms;
    if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
    renderer.setRenderTarget(target); renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    u.uTexel.value.set(1 / size.x, 1 / size.y); u.uNear.value = camera.near; u.uFar.value = camera.far;
    u.uFocus.value = distance; u.uAmount.value = amount; u.uRadius.value = .0105 * size.y;
    renderer.render(this.scene, this.camera);
  }

  // Materials compile a second variant for the offscreen target (no tone mapping there). Doing it
  // up front keeps the first frame of a pull-out as quick as the rest.
  prepare(scene: THREE.Scene, camera: THREE.PerspectiveCamera, extra?: THREE.Object3D) {
    const {renderer, target} = this, size = renderer.getDrawingBufferSize(this.size);
    if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
    renderer.setRenderTarget(target);
    const ready = [renderer.compileAsync(scene, camera)];
    if (extra) ready.push(renderer.compileAsync(extra, camera, scene));
    renderer.setRenderTarget(null);
    ready.push(renderer.compileAsync(this.scene, this.camera));
    return Promise.all(ready);
  }

  dispose() { this.target.depthTexture?.dispose(); this.target.dispose(); this.material.dispose(); (this.scene.children[0] as THREE.Mesh).geometry.dispose(); }
}
