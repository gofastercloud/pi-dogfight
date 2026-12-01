import * as THREE from 'three';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Renders the smoke/fireball puff layer into a half-resolution premultiplied-alpha target
 * (soft depth-tested against the resolved scene depth), then composites it over the scene
 * at full resolution. Explosion puffs can stack hundreds of near-full-screen quads, so
 * shading them at 1/4 of the pixels removes the fill-rate spikes after kills.
 *
 * Draw order is kept: transparent objects drawn after puffs in the forward pass (sparks,
 * flares, core flashes, missile/flare ribbons) move to OVERLAY_LAYER and are re-drawn after
 * the composite, depth-tested against the scene depth that the composite quad writes.
 *
 * The composite and the overlay share one renderer.render() call on purpose: three r172
 * invalidates a multisampled target's colour after each resolve, so a second render() into
 * the same MSAA target would start from undefined contents.
 */
export const SMOKE_LAYER = 1;
export const OVERLAY_LAYER = 2;

const COMPOSITE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tSceneDepth;
  uniform sampler2D tSmoke;
  uniform float uHasSmoke;
  varying vec2 vUv;
  void main() {
    vec4 sceneCol = texture2D(tScene, vUv);
    vec4 smoke = uHasSmoke > 0.5 ? texture2D(tSmoke, vUv) : vec4(0.0);
    smoke.a = clamp(smoke.a, 0.0, 1.0);
    smoke.rgb = max(smoke.rgb, vec3(0.0));
    gl_FragColor = vec4(sceneCol.rgb * (1.0 - smoke.a) + smoke.rgb, sceneCol.a);
    gl_FragDepth = texture2D(tSceneDepth, vUv).r;
  }
`;

export class HalfResSmokePass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly smokeRT: THREE.WebGLRenderTarget;
  private readonly compositeMat: THREE.ShaderMaterial;
  private readonly compositeQuad: THREE.Mesh;
  private puffMesh: THREE.Mesh | null = null;
  private puffMat: THREE.ShaderMaterial | null = null;
  private overlay: THREE.Object3D[] = [];
  private active = false;
  private resScale = 0.5;
  private fullWidth: number;
  private fullHeight: number;
  private readonly clearColor = new THREE.Color();

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, width: number, height: number) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = true;
    this.enabled = false;
    this.fullWidth = width;
    this.fullHeight = height;

    this.smokeRT = new THREE.WebGLRenderTarget(Math.max(1, width >> 1), Math.max(1, height >> 1), {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: COMPOSITE_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        tScene: { value: null },
        tSceneDepth: { value: null },
        tSmoke: { value: this.smokeRT.texture },
        uHasSmoke: { value: 0 },
      },
      depthTest: false,
      depthWrite: true,
      transparent: false,
    });
    this.compositeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compositeMat);
    this.compositeQuad.frustumCulled = false;
    this.compositeQuad.renderOrder = -1e9;
    this.compositeQuad.layers.set(OVERLAY_LAYER);
    this.scene.add(this.compositeQuad);
  }

  /** Bind the puff layer. Overlay = transparent objects drawn after the puffs in the forward pass. */
  public attach(puffMesh: THREE.Mesh): void {
    this.puffMesh = puffMesh;
    this.puffMat = puffMesh.material as THREE.ShaderMaterial;
    this.overlay = [];
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh === puffMesh || mesh === this.compositeQuad) return;
      const mat = mesh.material as THREE.Material;
      if (mat && !Array.isArray(mat) && mat.transparent && mesh.renderOrder > puffMesh.renderOrder) {
        this.overlay.push(mesh);
      }
    });
  }

  public get isActive(): boolean {
    return this.active;
  }

  /**
   * 'auto' (default): use the offscreen path only while explosion-sized smoke is alive, so
   * ordinary frames don't pay for the extra full-res composite. 'on'/'off' force it (profiling A/B).
   */
  public mode: 'auto' | 'on' | 'off' = 'auto';

  /** Call once per frame before rendering. */
  public update(hasLargeSmoke: boolean): void {
    const want = this.mode === 'on' || (this.mode === 'auto' && hasLargeSmoke);
    if (want !== this.active) this.setActive(want);
  }

  /** Off-screen smoke target size relative to the drawing buffer (0.5 = half-res). */
  public setResolutionScale(scale: number): void {
    this.resScale = Math.min(1, Math.max(0.125, scale));
    this.setSize(this.fullWidth, this.fullHeight);
  }

  /** Switch between half-res offscreen smoke (true) and the original in-scene forward puffs (false). */
  private setActive(on: boolean): void {
    if (!this.puffMesh || !this.puffMat) return;
    this.active = on;
    this.enabled = on;
    const smokeLayer = on ? SMOKE_LAYER : 0;
    const overlayLayer = on ? OVERLAY_LAYER : 0;
    this.setLayerPreservingDebugHide(this.puffMesh, smokeLayer);
    for (const o of this.overlay) {
      this.setLayerPreservingDebugHide(o, overlayLayer);
    }
    const m = this.puffMat;
    m.uniforms.uOffscreen.value = on ? 1 : 0;
    if (on) {
      m.blending = THREE.CustomBlending;
      m.blendEquation = THREE.AddEquation;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneMinusSrcAlphaFactor;
      m.blendSrcAlpha = THREE.OneFactor;
      m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    } else {
      m.blending = THREE.NormalBlending;
    }
  }

  private setLayerPreservingDebugHide(obj: THREE.Object3D, layer: number): void {
    obj.userData.homeLayer = layer;
    // Preserve debug-hidden objects parked on layer 31 so toggling smoke doesn't un-hide them.
    if (!obj.layers.isEnabled(31)) {
      obj.layers.set(layer);
    }
  }

  public setSize(width: number, height: number): void {
    this.fullWidth = width;
    this.fullHeight = height;
    this.smokeRT.setSize(
      Math.max(1, Math.round(width * this.resScale)),
      Math.max(1, Math.round(height * this.resScale)),
    );
  }

  /**
   * Allocate the smoke target now (bind + clear) so the GPU allocation lands on a load or
   * resize frame rather than on the first explosion frame.
   */
  public prime(renderer: THREE.WebGLRenderer): void {
    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.smokeRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(this.clearColor, prevClearAlpha);
  }

  public render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const puffMesh = this.puffMesh;
    const puffMat = this.puffMat;
    if (!puffMesh || !puffMat) return;

    const camera = this.camera;
    const prevMask = camera.layers.mask;
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(this.clearColor);
    const prevClearAlpha = renderer.getClearAlpha();

    try {
      // Puffs with the debug layer off sit on layer 31; treat them as absent.
      const hasSmoke = puffMesh.visible && puffMesh.layers.isEnabled(SMOKE_LAYER);
      if (hasSmoke) {
        const u = puffMat.uniforms;
        u.tSceneDepth.value = readBuffer.depthTexture;
        (u.uInvTargetSize.value as THREE.Vector2).set(1 / this.smokeRT.width, 1 / this.smokeRT.height);
        (u.uCameraNearFar.value as THREE.Vector2).set(camera.near, camera.far);

        renderer.setRenderTarget(this.smokeRT);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, false, false);
        renderer.autoClear = false;
        camera.layers.set(SMOKE_LAYER);
        renderer.render(this.scene, camera);
      }

      this.compositeMat.uniforms.tScene.value = readBuffer.texture;
      this.compositeMat.uniforms.tSceneDepth.value = readBuffer.depthTexture;
      this.compositeMat.uniforms.uHasSmoke.value = hasSmoke ? 1 : 0;

      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      renderer.autoClear = true;
      camera.layers.set(OVERLAY_LAYER);
      renderer.render(this.scene, camera);
    } finally {
      camera.layers.mask = prevMask;
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(this.clearColor, prevClearAlpha);
    }
  }

  public dispose(): void {
    this.smokeRT.dispose();
    this.compositeMat.dispose();
    this.compositeQuad.geometry.dispose();
    this.scene.remove(this.compositeQuad);
  }
}
