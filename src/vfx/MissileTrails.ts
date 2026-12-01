import * as THREE from 'three';

export type RibbonStyle = 'contrail' | 'missile' | 'flare';

const DEFAULT_SUN_DIR = new THREE.Vector3(-0.35, 0.18, -0.92).normalize();

const STYLE_CODE: Record<RibbonStyle, number> = {
  contrail: 0,
  missile: 1,
  flare: 2,
};

const CONTRAIL_RIBBON_POOL_SIZE = 32;
const MISSILE_RIBBON_POOL_SIZE = 24;
const FLARE_RIBBON_POOL_SIZE = 48;

const RIBBON_VERT = /* glsl */ `
  attribute float aEdge;
  attribute vec4 aRibbonMeta; // x: progress, y: opacity * fade, z: prism, w: hueOffset
  attribute vec3 aBaseColor;

  varying float vEdge;
  varying vec4 vRibbonMeta;
  varying vec3 vBaseColor;
  varying vec3 vWorldPos;

  void main() {
    vEdge = aEdge;
    vRibbonMeta = aRibbonMeta;
    vBaseColor = aBaseColor;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const RIBBON_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uTrip;
  uniform vec3 uSunDir;
  uniform float uStyle;

  varying float vEdge;
  varying vec4 vRibbonMeta;
  varying vec3 vBaseColor;
  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm2(vec2 p) {
    float v = 0.0;
    float a = 0.55;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      v += a * noise2(p);
      p = rot * p * 2.04;
      a *= 0.48;
    }
    return v;
  }

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    float r = abs(vEdge);
    float alphaScale = vRibbonMeta.y;
    if (r >= 0.995 || alphaScale <= 0.005) discard;

    float prog = clamp(vRibbonMeta.x, 0.0, 1.0);
    float prism = vRibbonMeta.z;
    float hueOffset = vRibbonMeta.w;
    float cylZ = sqrt(max(1.0 - r * r, 1e-4));

    // Animated smoke turbulence expanding along the wake from tight nozzle to billowing tail
    float scrollSpeed = uStyle > 0.5 && uStyle < 1.5 ? 4.2 : 2.6;
    float freq = uStyle < 0.5 ? 10.0 : 16.0;
    vec2 nUv = vec2(prog * freq - uTime * scrollSpeed + hueOffset * 13.0, vEdge * 1.9 + sin(prog * 9.0 + hueOffset * 6.28) * 0.35);
    float turb = fbm2(nUv);

    // Cylindrical volumetric density: crisp core near emitter, wispy billowing smoke near tail
    float edgeSoft = mix(0.28, 0.72, prog);
    float radialDensity = 1.0 - smoothstep(1.0 - edgeSoft, 1.0, r + (0.5 - turb) * (0.22 + prog * 0.42));
    float coreThickness = pow(max(cylZ, 1e-4), 1.15);

    // Sunlit volumetric cross-section shading
    vec3 sunDir = normalize(uSunDir + vec3(1e-5, 0.0, 0.0));
    float sunBias = clamp(0.55 + 0.45 * (cylZ * 0.62 + (vEdge * 0.32 + 0.25) * (0.5 + 0.5 * sunDir.y)), 0.25, 1.25);
    vec3 sunTint = mix(vec3(1.18, 0.92, 0.72), vec3(1.05, 0.78, 1.22), clamp(uTrip * 0.5, 0.0, 0.7));

    vec3 col = vBaseColor;
    float alpha = 0.0;

    if (uStyle < 0.5) {
      // WINGTIP VORTEX CONTRAIL
      float headMask = smoothstep(0.0, 0.04, prog);
      float tailMask = pow(max(1.0 - prog, 1e-4), 1.35);
      float coreHot = pow(max(cylZ, 1e-4), 2.4);
      vec3 baseLit = vBaseColor * sunTint * (0.72 + 0.48 * coreThickness + 0.35 * turb);

      if (uTrip > 0.10 || prism > 0.5) {
        float prismAmt = clamp(max(prism, (uTrip - 0.10) * 1.1), 0.0, 1.0);
        vec3 rainbow = hsv2rgb(vec3(fract(hueOffset + prog * 1.6 - uTime * 0.32 + turb * 0.25), 0.92, 1.0)) * 1.85;
        baseLit = mix(baseLit, rainbow, prismAmt * (0.45 + 0.45 * coreHot));
      }

      col = baseLit + vec3(0.45, 0.65, 0.85) * coreHot * 0.45;
      alpha = radialDensity * (0.42 + 0.58 * coreThickness) * headMask * tailMask;
    } else if (uStyle < 1.5) {
      // CURVING SIDEWINDER / MACROSS VOLUMETRIC SMOKE & PRISM RIBBON
      float headMask = smoothstep(0.0, 0.015, prog);
      float tailMask = pow(max(1.0 - prog, 1e-4), 1.05);

      // Blazing rocket motor exhaust ignition right behind the nozzle
      float motorGlow = (1.0 - smoothstep(0.0, 0.13, prog)) * pow(max(cylZ, 1e-4), 1.5);
      vec3 ignitionCol = mix(vec3(2.2, 0.78, 0.18), vec3(3.6, 2.8, 1.75), 1.0 - smoothstep(0.0, 0.07, prog));

      // Thick billowing backlit exhaust smoke
      vec3 smokeLit = mix(vec3(0.26, 0.24, 0.30), vec3(0.92, 0.84, 0.78), sunBias * (0.62 + 0.42 * turb)) * sunTint;
      col = mix(smokeLit, ignitionCol, clamp(motorGlow * 0.92, 0.0, 1.0));

      if (prism > 0.5 || uTrip > 0.22) {
        float pStrength = prism > 0.5 ? 1.0 : clamp((uTrip - 0.22) * 1.15, 0.0, 0.85);
        vec3 prismCol = hsv2rgb(vec3(fract(hueOffset + prog * 1.85 - uTime * 0.48 + vEdge * 0.18), 0.94, 1.0));
        float streak = pow(max(cylZ, 1e-4), 2.1) * (0.72 + 0.45 * turb);
        col = mix(col, prismCol * 1.48 + smokeLit * 0.35, pStrength * (0.46 + 0.38 * streak));
        col += prismCol * streak * pStrength * 0.55 * (1.0 - prog * 0.58);
      }

      alpha = radialDensity * (0.58 + 0.42 * coreThickness) * headMask * tailMask;
    } else {
      // DECOY COUNTERMEASURE FLARE RIBBON
      float headMask = smoothstep(0.0, 0.02, prog);
      float tailMask = pow(max(1.0 - prog, 1e-4), 1.25);
      float flareCore = (1.0 - smoothstep(0.0, 0.24, prog)) * pow(max(cylZ, 1e-4), 1.6);

      vec3 smokeCol = vec3(0.92, 0.85, 0.76) * sunTint * (0.55 + 0.55 * turb) * sunBias;
      vec3 magCore = vec3(4.2, 2.75, 1.1);
      col = mix(smokeCol, magCore, clamp(flareCore * 0.92, 0.0, 1.0));
      alpha = radialDensity * (0.5 + 0.5 * coreThickness) * headMask * tailMask;
    }

    alpha = clamp(alpha * alphaScale, 0.0, 0.95);
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(clamp(col, 0.0, 12.0), alpha);
  }
`;

/**
 * Single pre-allocated dynamic BufferGeometry batch that renders an entire
 * style pool of volumetric ribbons (contrails, missiles, or flares) in 1 draw call
 * with compact dirty-range sub-buffer uploads via BufferAttribute.addUpdateRange().
 */
class RibbonBatch {
  public readonly mesh: THREE.Mesh;
  public readonly material: THREE.ShaderMaterial;
  public readonly style: RibbonStyle;
  public readonly ribbons: VolumetricRibbon[] = [];
  public dirty = false;

  private readonly geometry: THREE.BufferGeometry;
  private readonly posArray: Float32Array;
  private readonly metaArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly indexArray: Uint16Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly metaAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  private readonly indexAttr: THREE.BufferAttribute;
  private hasUploadedGeometry = false;

  constructor(
    style: RibbonStyle,
    maxRibbons: number,
    maxPointsPerRibbon: number,
    sunDir: THREE.Vector3,
  ) {
    this.style = style;
    const maxVerts = maxRibbons * maxPointsPerRibbon * 2;
    const maxIndices = maxRibbons * (maxPointsPerRibbon - 1) * 6;

    this.posArray = new Float32Array(maxVerts * 3);
    this.metaArray = new Float32Array(maxVerts * 4);
    this.colorArray = new Float32Array(maxVerts * 3);
    const edgeArray = new Float32Array(maxVerts);
    this.indexArray = new Uint16Array(maxIndices);

    // Every spine sample always emits an even (+1) and odd (-1) vertex pair
    for (let i = 0; i < maxVerts; i += 2) {
      edgeArray[i] = 1.0;
      edgeArray[i + 1] = -1.0;
    }

    const geo = new THREE.BufferGeometry();
    this.geometry = geo;

    this.posAttr = new THREE.BufferAttribute(this.posArray, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.metaAttr = new THREE.BufferAttribute(this.metaArray, 4);
    this.metaAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.colorArray, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.indexAttr = new THREE.BufferAttribute(this.indexArray, 1);
    this.indexAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aEdge', new THREE.BufferAttribute(edgeArray, 1));
    geo.setAttribute('aRibbonMeta', this.metaAttr);
    geo.setAttribute('aBaseColor', this.colorAttr);
    geo.setIndex(this.indexAttr);
    geo.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: style === 'contrail' ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uTrip: { value: 0 },
        uSunDir: { value: sunDir },
        uStyle: { value: STYLE_CODE[style] },
      },
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = `RibbonBatch_${style}`;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = style === 'contrail' ? 18 : 22;
  }

  public markDirty(): void {
    this.dirty = true;
  }

  public rebuild(camPos: THREE.Vector3, simDt: number): void {
    if (simDt <= 0 && !this.dirty && this.hasUploadedGeometry) {
      return;
    }

    const pos = this.posArray;
    const meta = this.metaArray;
    const col = this.colorArray;
    const idxArr = this.indexArray;
    const camX = camPos.x;
    const camY = camPos.y;
    const camZ = camPos.z;
    const maxVerts = this.posArray.length / 3;
    const maxIndices = idxArr.length;

    let vertCursor = 0;
    let indexCursor = 0;

    for (let rIdx = 0; rIdx < this.ribbons.length; rIdx++) {
      const r = this.ribbons[rIdx];
      if (!r.active || r.count < 2) continue;

      const count = r.count;
      const neededVerts = count * 2;
      const neededIndices = (count - 1) * 6;
      if (vertCursor + neededVerts > maxVerts || indexCursor + neededIndices > maxIndices) {
        break;
      }

      const s = r.spine;
      const invSpan = 1 / Math.max(1, count - 1);
      const alphaScale = r.opacity * r.fade;
      const prismVal = r.prism ? 1.0 : 0.0;
      const hueOffset = r.hueOffset;
      const br = r.baseColor.r;
      const bg = r.baseColor.g;
      const bb = r.baseColor.b;
      const baseWidth = r.baseWidth;
      const style = r.style;

      let prevSideX = 1;
      let prevSideY = 0;
      let prevSideZ = 0;
      let hasPrev = false;

      let lastDirX = 0;
      let lastDirY = 0;
      let lastDirZ = 1;

      const ribbonVertStart = vertCursor;

      for (let i = 0; i < count; i++) {
        const pOff = i * 3;
        const px = s[pOff];
        const py = s[pOff + 1];
        const pz = s[pOff + 2];

        // Central-difference tangent along ribbon spine
        const prevIdx = i > 0 ? i - 1 : 0;
        const nextIdx = i < count - 1 ? i + 1 : count - 1;
        let dx = s[nextIdx * 3] - s[prevIdx * 3];
        let dy = s[nextIdx * 3 + 1] - s[prevIdx * 3 + 1];
        let dz = s[nextIdx * 3 + 2] - s[prevIdx * 3 + 2];
        let dLen = Math.hypot(dx, dy, dz);
        if (dLen < 1e-4) {
          dx = lastDirX;
          dy = lastDirY;
          dz = lastDirZ;
          dLen = 1;
        } else {
          dx /= dLen;
          dy /= dLen;
          dz /= dLen;
          lastDirX = dx;
          lastDirY = dy;
          lastDirZ = dz;
        }

        // View vector from spine point toward camera
        let vx = camX - px;
        let vy = camY - py;
        let vz = camZ - pz;
        const vLen = Math.hypot(vx, vy, vz);
        if (vLen < 1e-4) {
          vx = 0;
          vy = 1;
          vz = 0;
        } else {
          vx /= vLen;
          vy /= vLen;
          vz /= vLen;
        }

        // Camera-facing cross product dir x toCam
        let cx = dy * vz - dz * vy;
        let cy = dz * vx - dx * vz;
        let cz = dx * vy - dy * vx;
        const crossLen = Math.hypot(cx, cy, cz);

        let sideX: number;
        let sideY: number;
        let sideZ: number;

        if (!hasPrev) {
          if (crossLen > 1e-4) {
            sideX = cx / crossLen;
            sideY = cy / crossLen;
            sideZ = cz / crossLen;
          } else {
            const refY = Math.abs(dy) < 0.9 ? 1 : 0;
            const refX = refY === 0 ? 1 : 0;
            const fx = -dz * refY;
            const fy = dz * refX;
            const fz = dx * refY - dy * refX;
            const fLen = Math.hypot(fx, fy, fz) || 1;
            sideX = fx / fLen;
            sideY = fy / fLen;
            sideZ = fz / fLen;
          }
          hasPrev = true;
        } else {
          // Parallel-transport previous side onto the plane perpendicular to current tangent
          const dotPD = prevSideX * dx + prevSideY * dy + prevSideZ * dz;
          let tx = prevSideX - dx * dotPD;
          let ty = prevSideY - dy * dotPD;
          let tz = prevSideZ - dz * dotPD;
          let tLen = Math.hypot(tx, ty, tz);
          if (tLen > 1e-5) {
            tx /= tLen;
            ty /= tLen;
            tz /= tLen;
          } else {
            const refY = Math.abs(dy) < 0.9 ? 1 : 0;
            const refX = refY === 0 ? 1 : 0;
            tx = -dz * refY;
            ty = dz * refX;
            tz = dx * refY - dy * refX;
            tLen = Math.hypot(tx, ty, tz) || 1;
            tx /= tLen;
            ty /= tLen;
            tz /= tLen;
          }

          if (crossLen > 1e-4) {
            cx /= crossLen;
            cy /= crossLen;
            cz /= crossLen;

            // Enforce sign continuity with transported frame so ribbon never twists into a bowtie
            if (cx * tx + cy * ty + cz * tz < 0) {
              cx = -cx;
              cy = -cy;
              cz = -cz;
            }

            if (crossLen < 0.25) {
              // Smoothly blend through grazing head-on view rays
              const u = Math.max(0, Math.min(1, (crossLen - 0.03) / 0.22));
              const w = u * u * (3 - 2 * u);
              const bx = tx + (cx - tx) * w;
              const by = ty + (cy - ty) * w;
              const bz = tz + (cz - tz) * w;
              const bLen = Math.hypot(bx, by, bz) || 1;
              sideX = bx / bLen;
              sideY = by / bLen;
              sideZ = bz / bLen;
            } else {
              sideX = cx;
              sideY = cy;
              sideZ = cz;
            }
          } else {
            sideX = tx;
            sideY = ty;
            sideZ = tz;
          }
        }

        prevSideX = sideX;
        prevSideY = sideY;
        prevSideZ = sideZ;

        const t = i * invSpan;
        let widthMult: number;
        if (style === 'missile') {
          const billow = 0.42 + 1.48 * Math.sqrt(t);
          const tailPinch = 1 - Math.max(0, (t - 0.78) / 0.22) * 0.45;
          widthMult = billow * tailPinch;
        } else if (style === 'flare') {
          widthMult = (0.48 + 1.25 * Math.sqrt(t)) * (1 - t * 0.25);
        } else {
          widthMult = (0.52 + 0.92 * t) * (1 - Math.max(0, (t - 0.75) / 0.25) * 0.5);
        }

        const halfW = baseWidth * widthMult;
        const vOff3 = vertCursor * 3;
        pos[vOff3] = px + sideX * halfW;
        pos[vOff3 + 1] = py + sideY * halfW;
        pos[vOff3 + 2] = pz + sideZ * halfW;
        pos[vOff3 + 3] = px - sideX * halfW;
        pos[vOff3 + 4] = py - sideY * halfW;
        pos[vOff3 + 5] = pz - sideZ * halfW;

        const vOff4 = vertCursor * 4;
        meta[vOff4] = t;
        meta[vOff4 + 1] = alphaScale;
        meta[vOff4 + 2] = prismVal;
        meta[vOff4 + 3] = hueOffset;
        meta[vOff4 + 4] = t;
        meta[vOff4 + 5] = alphaScale;
        meta[vOff4 + 6] = prismVal;
        meta[vOff4 + 7] = hueOffset;

        col[vOff3] = br;
        col[vOff3 + 1] = bg;
        col[vOff3 + 2] = bb;
        col[vOff3 + 3] = br;
        col[vOff3 + 4] = bg;
        col[vOff3 + 5] = bb;

        vertCursor += 2;
      }

      // Emit triangle indices for this ribbon strip only (no degenerate bridges across ribbons)
      for (let i = 0; i < count - 1; i++) {
        const a = ribbonVertStart + i * 2;
        idxArr[indexCursor] = a;
        idxArr[indexCursor + 1] = a + 1;
        idxArr[indexCursor + 2] = a + 2;
        idxArr[indexCursor + 3] = a + 1;
        idxArr[indexCursor + 4] = a + 3;
        idxArr[indexCursor + 5] = a + 2;
        indexCursor += 6;
      }
    }

    this.geometry.setDrawRange(0, indexCursor);
    this.mesh.visible = indexCursor > 0;

    if (indexCursor > 0) {
      this.posAttr.clearUpdateRanges();
      this.posAttr.addUpdateRange(0, vertCursor * 3);
      this.posAttr.needsUpdate = true;

      this.metaAttr.clearUpdateRanges();
      this.metaAttr.addUpdateRange(0, vertCursor * 4);
      this.metaAttr.needsUpdate = true;

      this.colorAttr.clearUpdateRanges();
      this.colorAttr.addUpdateRange(0, vertCursor * 3);
      this.colorAttr.needsUpdate = true;

      this.indexAttr.clearUpdateRanges();
      this.indexAttr.addUpdateRange(0, indexCursor);
      this.indexAttr.needsUpdate = true;
    }

    this.dirty = false;
    this.hasUploadedGeometry = true;
  }
}

export class VolumetricRibbon {
  public readonly mesh: THREE.Mesh;
  public readonly material: THREE.ShaderMaterial;
  public readonly maxPoints: number;

  public active = false;
  public detached = false;
  public fadeAge = 0;
  public fadeDuration = 1.0;
  public fade = 1.0;
  public style: RibbonStyle = 'missile';
  public prism = false;
  public baseWidth = 1.2;
  public opacity = 0.75;
  public hueOffset = 0;
  public count = 0;

  /** @internal */
  public readonly spine: Float32Array;
  /** @internal */
  public readonly baseColor = new THREE.Color(0xf6f0e8);

  private readonly batch: RibbonBatch;

  constructor(maxPoints: number, style: RibbonStyle, batch: RibbonBatch) {
    this.maxPoints = maxPoints;
    this.style = style;
    this.batch = batch;
    this.mesh = batch.mesh;
    this.material = batch.material;
    this.spine = new Float32Array(maxPoints * 3);
  }

  public configure(
    style: RibbonStyle,
    colorHex: number,
    prism: boolean,
    baseWidth: number,
    opacity: number,
    hueOffset = 0,
  ): void {
    this.style = style;
    this.prism = prism;
    this.baseWidth = baseWidth;
    this.opacity = opacity;
    this.hueOffset = hueOffset;
    this.active = true;
    this.detached = false;
    this.fadeAge = 0;
    this.fadeDuration = 1.0;
    this.fade = 1.0;
    this.count = 0;
    this.baseColor.setHex(colorHex);
    this.batch.markDirty();
  }

  public setDynamicAppearance(
    colorHex: number,
    opacity: number,
    baseWidth: number,
    prism: boolean,
    hueOffset?: number,
  ): void {
    this.baseColor.setHex(colorHex);
    this.opacity = opacity;
    this.baseWidth = baseWidth;
    this.prism = prism;
    if (hueOffset !== undefined) {
      this.hueOffset = hueOffset;
    }
    this.batch.markDirty();
  }

  public reset(): void {
    this.count = 0;
    this.active = false;
    this.detached = false;
    this.fadeAge = 0;
    this.fade = 1.0;
    this.batch.markDirty();
  }

  public clearPoints(): void {
    this.count = 0;
    this.active = true;
    this.detached = false;
    this.fadeAge = 0;
    this.fade = 1.0;
    this.batch.markDirty();
  }

  public detach(fadeDuration = 1.25): void {
    if (!this.active) return;
    this.detached = true;
    this.fadeAge = 0;
    this.fadeDuration = Math.max(0.1, fadeDuration);
    this.batch.markDirty();
  }

  /**
   * Pushes a live emitter position into the ribbon spine without allocating objects.
   * Slot 0 always tracks the exact emitter position; older samples shift back only once
   * the emitter moves beyond minStep so slow-mo never creates degenerate zero-length tangents.
   */
  public pushPoint(x: number, y: number, z: number, minStep = 0.85): void {
    const s = this.spine;
    if (this.count === 0) {
      s[0] = x;
      s[1] = y;
      s[2] = z;
      this.count = 1;
      this.batch.markDirty();
      return;
    }

    if (this.count === 1) {
      const dx = x - s[0];
      const dy = y - s[1];
      const dz = z - s[2];
      if (dx * dx + dy * dy + dz * dz < 1e-4) return;
      s[3] = s[0];
      s[4] = s[1];
      s[5] = s[2];
      s[0] = x;
      s[1] = y;
      s[2] = z;
      this.count = 2;
      this.batch.markDirty();
      return;
    }

    // Distance from previous committed anchor (index 1)
    const dx = x - s[3];
    const dy = y - s[4];
    const dz = z - s[5];
    if (dx * dx + dy * dy + dz * dz >= minStep * minStep) {
      const limit = Math.min(this.count, this.maxPoints - 1);
      for (let i = limit; i >= 1; i--) {
        const dst = i * 3;
        const src = (i - 1) * 3;
        s[dst] = s[src];
        s[dst + 1] = s[src + 1];
        s[dst + 2] = s[src + 2];
      }
      if (this.count < this.maxPoints) {
        this.count++;
      }
    }

    s[0] = x;
    s[1] = y;
    s[2] = z;
    this.batch.markDirty();
  }

  /**
   * Marks the owning RibbonBatch dirty when simulation advances so the batched
   * BufferGeometry is rebuilt once per frame inside MissileTrailSystem.update().
   */
  public rebuildGeometry(_camPos: THREE.Vector3, simDt = 1): void {
    if (simDt > 0 && this.active && this.count >= 2) {
      this.batch.markDirty();
    }
  }

  public getSpinePointCount(): number {
    return this.count;
  }
}

/**
 * Zero-GC manager for pre-allocated batched volumetric smoke & prism ribbons (3 draw calls total):
 *  - Draw 1: Wingtip vortex contrails (AdditiveBlending)
 *  - Draw 2: Curving Sidewinder & Macross prism missile wakes (NormalBlending)
 *  - Draw 3: Decoy countermeasure flare plumes (NormalBlending)
 */
export class MissileTrailSystem {
  public readonly group = new THREE.Group();

  private readonly sunDir = DEFAULT_SUN_DIR.clone();
  private readonly contrailBatch: RibbonBatch;
  private readonly missileBatch: RibbonBatch;
  private readonly flareBatch: RibbonBatch;

  private readonly missilePool: VolumetricRibbon[] = [];
  private readonly flarePool: VolumetricRibbon[] = [];
  private readonly contrailRibbons: VolumetricRibbon[] = [];
  private missileCursor = 0;
  private flareCursor = 0;

  constructor(parent: THREE.Object3D) {
    this.group.name = 'MissileTrailSystem';
    parent.add(this.group);

    this.contrailBatch = new RibbonBatch('contrail', CONTRAIL_RIBBON_POOL_SIZE, 56, this.sunDir);
    this.missileBatch = new RibbonBatch('missile', MISSILE_RIBBON_POOL_SIZE, 72, this.sunDir);
    this.flareBatch = new RibbonBatch('flare', FLARE_RIBBON_POOL_SIZE, 32, this.sunDir);

    this.group.add(this.contrailBatch.mesh);
    this.group.add(this.missileBatch.mesh);
    this.group.add(this.flareBatch.mesh);

    for (let i = 0; i < MISSILE_RIBBON_POOL_SIZE; i++) {
      const r = new VolumetricRibbon(72, 'missile', this.missileBatch);
      this.missilePool.push(r);
      this.missileBatch.ribbons.push(r);
    }

    for (let i = 0; i < FLARE_RIBBON_POOL_SIZE; i++) {
      const r = new VolumetricRibbon(32, 'flare', this.flareBatch);
      this.flarePool.push(r);
      this.flareBatch.ribbons.push(r);
    }
  }

  public createContrailRibbon(colorHex: number, hueOffset = 0): VolumetricRibbon {
    const r = new VolumetricRibbon(56, 'contrail', this.contrailBatch);
    r.configure('contrail', colorHex, false, 0.52, 0.42, hueOffset);
    this.contrailRibbons.push(r);
    if (this.contrailBatch.ribbons.length < CONTRAIL_RIBBON_POOL_SIZE) {
      this.contrailBatch.ribbons.push(r);
    }
    return r;
  }

  public acquireMissileRibbon(prism: boolean, hueOffset: number): VolumetricRibbon {
    // Prefer an inactive slot first, otherwise recycle oldest detached or ring slot
    let chosen: VolumetricRibbon | null = null;
    for (let i = 0; i < this.missilePool.length; i++) {
      const idx = (this.missileCursor + i) % this.missilePool.length;
      if (!this.missilePool[idx].active) {
        chosen = this.missilePool[idx];
        this.missileCursor = (idx + 1) % this.missilePool.length;
        break;
      }
    }
    if (!chosen) {
      chosen = this.missilePool[this.missileCursor];
      this.missileCursor = (this.missileCursor + 1) % this.missilePool.length;
    }

    const baseColorHex = prism ? 0xffffff : 0xf4eee6;
    chosen.configure('missile', baseColorHex, prism, prism ? 1.95 : 1.35, prism ? 0.90 : 0.78, hueOffset);
    return chosen;
  }

  public acquireFlareRibbon(hueOffset = 0): VolumetricRibbon {
    let chosen: VolumetricRibbon | null = null;
    for (let i = 0; i < this.flarePool.length; i++) {
      const idx = (this.flareCursor + i) % this.flarePool.length;
      if (!this.flarePool[idx].active) {
        chosen = this.flarePool[idx];
        this.flareCursor = (idx + 1) % this.flarePool.length;
        break;
      }
    }
    if (!chosen) {
      chosen = this.flarePool[this.flareCursor];
      this.flareCursor = (this.flareCursor + 1) % this.flarePool.length;
    }

    chosen.configure('flare', 0xffdfa8, false, 0.95, 0.72, hueOffset);
    return chosen;
  }

  public clearDynamic(): void {
    for (let i = 0; i < this.missilePool.length; i++) {
      this.missilePool[i].reset();
    }
    for (let i = 0; i < this.flarePool.length; i++) {
      this.flarePool[i].reset();
    }
    for (let i = 0; i < this.contrailRibbons.length; i++) {
      this.contrailRibbons[i].clearPoints();
    }
    this.missileCursor = 0;
    this.flareCursor = 0;
    this.contrailBatch.markDirty();
    this.missileBatch.markDirty();
    this.flareBatch.markDirty();
  }

  private updateBatch(
    batch: RibbonBatch,
    safeDt: number,
    time: number,
    camPos: THREE.Vector3,
    tripIntensity: number,
  ): void {
    batch.material.uniforms.uTime.value = time;
    batch.material.uniforms.uTrip.value = tripIntensity;

    const isAdvancing = safeDt > 0;
    if (isAdvancing) {
      const ribbons = batch.ribbons;
      for (let i = 0; i < ribbons.length; i++) {
        const r = ribbons[i];
        if (!r.active || !r.detached) continue;
        r.fadeAge += safeDt;
        const fade = Math.max(0, 1 - r.fadeAge / r.fadeDuration);
        r.fade = fade;
        if (fade <= 0.005) {
          r.reset();
        } else {
          batch.markDirty();
        }
      }
    }

    batch.rebuild(camPos, safeDt);
  }

  public update(
    dt: number,
    time: number,
    camPos: THREE.Vector3,
    tripIntensity: number,
  ): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    this.updateBatch(this.contrailBatch, safeDt, time, camPos, tripIntensity);
    this.updateBatch(this.missileBatch, safeDt, time, camPos, tripIntensity);
    this.updateBatch(this.flareBatch, safeDt, time, camPos, tripIntensity);
  }
}
