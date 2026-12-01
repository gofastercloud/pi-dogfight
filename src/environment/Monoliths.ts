import * as THREE from 'three';

const CONDUIT_VERT = /* glsl */ `
  attribute float aPhase;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vPhase;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vUv = uv;
    vPhase = aPhase;
    #ifdef USE_INSTANCING
      mat4 worldMat = modelMatrix * instanceMatrix;
    #else
      mat4 worldMat = modelMatrix;
    #endif
    vec4 wp = worldMat * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = safeNormalize(mat3(worldMat) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CONDUIT_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vPhase;

  uniform float uTime;
  uniform float uTrip;
  uniform float uReveal;
  uniform float uLightning;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    vec3 V = safeNormalize(cameraPosition - vWorldPos);
    vec3 N = safeNormalize(vWorldNormal);
    float ndotv = abs(dot(N, V));
    float fresnel = pow(max(1.0 - ndotv, 1e-4), 2.4);

    // Counter-propagating circumferential energy pulses & glyph-like cadence
    float waveA = sin(vUv.x * 37.6991 - uTime * 4.2 + vPhase) * 0.5 + 0.5;
    float waveB = sin(vUv.x * 75.3982 + uTime * 2.7 - vPhase * 1.6) * 0.5 + 0.5;
    float pulse = pow(max(waveA, 1e-4), 5.0) * 0.78 + pow(max(waveB, 1e-4), 7.0) * 0.45;

    // Rhythmic architectural conduit node segments around the ring
    float segmentGate = smoothstep(0.18, 0.36, abs(sin(vUv.x * 56.5486)));

    // Iridescent LSD prism hue shifting with view angle and orbital phase
    float hue = fract(0.78 + vUv.x * 1.5 + fresnel * 0.36 - uTime * 0.14 + vPhase * 0.19);
    vec3 prismCol = hsv2rgb(vec3(hue, 0.94, 0.92));
    vec3 hotCore = vec3(0.95, 0.88, 1.15);

    // Controlled HDR radiance: crisp glowing neon energy veins without blooming out dark obsidian facets
    float intensity = (0.48 + pulse * 1.18 + fresnel * 0.45 + uLightning * 0.85) * (0.45 + min(uTrip, 1.1) * 0.52);
    vec3 col = mix(prismCol, hotCore, clamp(pulse * 0.45 + uLightning * 0.35, 0.0, 0.72)) * intensity;
    col *= (0.28 + 0.72 * segmentGate) * smoothstep(0.0, 0.35, uReveal);

    gl_FragColor = vec4(clamp(col, 0.0, 4.2), clamp(uReveal, 0.0, 1.0));
  }
`;

interface ShardOrbit {
  assemblyIndex: number;
  angleOffset: number;
  orbitRadius: number;
  orbitSpeed: number;
  verticalOffset: number;
  verticalAmp: number;
  verticalFreq: number;
  spinSpeed: number;
  tiltAngle: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

interface MonolithAssembly {
  basePosition: THREE.Vector3;
  radiusScale: number;
  tiltX: number;
  baseRotSpeedY: number;
  outerSpinZ: number;
  innerSpinX: number;
  pylonOffset: number;
  pylonLocalMatrices: THREE.Matrix4[];
}

/** Merges non-indexed BufferGeometries sharing position/normal/uv attributes into a single draw. */
function mergeNonIndexedGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const g of geos) {
    totalVerts += g.getAttribute('position').count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let vOffset = 0;
  for (const g of geos) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, vOffset * 3);
    normals.set(norm.array as Float32Array, vOffset * 3);
    uvs.set(uv.array as Float32Array, vOffset * 2);
    vOffset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return merged;
}

/**
 * Builds a faceted, bevelled megastructure ring by sweeping an 8-point chamfered
 * brutalist cross-section around a circle and computing crisp face normals.
 */
function createBevelledRingGeometry(
  majorRadius: number,
  radialHalfWidth: number,
  axialHalfDepth: number,
  radialSegments: number,
  bevelRatio = 0.28,
): THREE.BufferGeometry {
  const w = radialHalfWidth;
  const d = axialHalfDepth;
  const bw = w * (1 - bevelRatio);
  const bd = d * (1 - bevelRatio);

  // Octagonal chamfered profile (rOffset, yOffset)
  const profile: [number, number][] = [
    [-w, -bd],
    [-bw, -d],
    [bw, -d],
    [w, -bd],
    [w, bd],
    [bw, d],
    [-bw, d],
    [-w, bd],
  ];

  const pCount = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s <= radialSegments; s++) {
    const u = s / radialSegments;
    const theta = u * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    for (let p = 0; p <= pCount; p++) {
      const [pr, py] = profile[p % pCount];
      const r = majorRadius + pr;
      positions.push(cosT * r, py, sinT * r);
      uvs.push(u, p / pCount);
    }
  }

  const ringStride = pCount + 1;
  for (let s = 0; s < radialSegments; s++) {
    for (let p = 0; p < pCount; p++) {
      const a = s * ringStride + p;
      const b = (s + 1) * ringStride + p;
      const c = (s + 1) * ringStride + (p + 1);
      const e = s * ringStride + (p + 1);

      indices.push(a, e, b);
      indices.push(b, e, c);
    }
  }

  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  indexed.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  indexed.setIndex(indices);

  // Convert to non-indexed so every bevelled architectural facet catches crisp highlights
  const faceted = indexed.toNonIndexed();
  indexed.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

/**
 * Builds a bevelled brutalist geometric obelisk shard (elongated double-pyramid
 * with chamfered hexagonal waist) for orbiting around the monolith rings.
 */
function createBevelledShardGeometry(radius: number, halfHeight: number): THREE.BufferGeometry {
  const sides = 6;
  const waistY = halfHeight * 0.22;
  const shoulderY = halfHeight * 0.68;
  const shoulderR = radius * 0.52;

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number,
  ) => {
    positions.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    uvs.push(au, av, cu, cv, bu, bv);
  };

  for (let i = 0; i < sides; i++) {
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    const a0 = u0 * Math.PI * 2;
    const a1 = u1 * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    // Top apex -> upper bevel shoulder
    pushTri(
      0, halfHeight, 0, 0.5, 1.0,
      c0 * shoulderR, shoulderY, s0 * shoulderR, u0, 0.78,
      c1 * shoulderR, shoulderY, s1 * shoulderR, u1, 0.78,
    );

    // Upper shoulder -> upper waist
    pushTri(
      c0 * shoulderR, shoulderY, s0 * shoulderR, u0, 0.78,
      c0 * radius, waistY, s0 * radius, u0, 0.58,
      c1 * radius, waistY, s1 * radius, u1, 0.58,
    );
    pushTri(
      c0 * shoulderR, shoulderY, s0 * shoulderR, u0, 0.78,
      c1 * radius, waistY, s1 * radius, u1, 0.58,
      c1 * shoulderR, shoulderY, s1 * shoulderR, u1, 0.78,
    );

    // Central bevelled waist band
    pushTri(
      c0 * radius, waistY, s0 * radius, u0, 0.58,
      c0 * radius, -waistY, s0 * radius, u0, 0.42,
      c1 * radius, -waistY, s1 * radius, u1, 0.42,
    );
    pushTri(
      c0 * radius, waistY, s0 * radius, u0, 0.58,
      c1 * radius, -waistY, s1 * radius, u1, 0.42,
      c1 * radius, waistY, s1 * radius, u1, 0.58,
    );

    // Lower waist -> lower bevel shoulder
    pushTri(
      c0 * radius, -waistY, s0 * radius, u0, 0.42,
      c0 * shoulderR, -shoulderY, s0 * shoulderR, u0, 0.22,
      c1 * shoulderR, -shoulderY, s1 * shoulderR, u1, 0.22,
    );
    pushTri(
      c0 * radius, -waistY, s0 * radius, u0, 0.42,
      c1 * shoulderR, -shoulderY, s1 * shoulderR, u1, 0.22,
      c1 * radius, -waistY, s1 * radius, u1, 0.42,
    );

    // Lower shoulder -> bottom apex
    pushTri(
      c0 * shoulderR, -shoulderY, s0 * shoulderR, u0, 0.22,
      0, -halfHeight, 0, 0.5, 0.0,
      c1 * shoulderR, -shoulderY, s1 * shoulderR, u1, 0.22,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

const REF_RING_RADIUS = 245;

export class Monoliths {
  public readonly group = new THREE.Group();

  private readonly assemblies: MonolithAssembly[] = [];
  private readonly shards: ShardOrbit[] = [];
  private readonly conduitMat: THREE.ShaderMaterial;

  // Consolidated GPU-instanced meshes (7 total draw calls when visible in Acts III-IV)
  private readonly outerRingInst: THREE.InstancedMesh;
  private readonly outerConduitInst: THREE.InstancedMesh;
  private readonly pylonInst: THREE.InstancedMesh;
  private readonly gimbalRingInst: THREE.InstancedMesh;
  private readonly gimbalConduitInst: THREE.InstancedMesh;
  private readonly shardBodyInst: THREE.InstancedMesh;
  private readonly shardConduitInst: THREE.InstancedMesh;

  // Pre-allocated scratch transforms (zero per-frame heap allocations)
  private readonly _rootMatrices: THREE.Matrix4[] = [];
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _euler = new THREE.Euler();
  private readonly _quat = new THREE.Quaternion();
  private readonly _localMat = new THREE.Matrix4();
  private readonly _outerMat = new THREE.Matrix4();
  private readonly _gimbalMat = new THREE.Matrix4();
  private readonly _ringScaleMat = new THREE.Matrix4();
  private readonly _instMat = new THREE.Matrix4();

  constructor() {
    this.group.visible = false;

    const obsidianMat = new THREE.MeshPhysicalMaterial({
      color: 0x060811,
      roughness: 0.16,
      metalness: 0.92,
      iridescence: 0.95,
      iridescenceIOR: 1.55,
      iridescenceThicknessRange: [180, 620],
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      flatShading: true,
    });

    this.conduitMat = new THREE.ShaderMaterial({
      vertexShader: CONDUIT_VERT,
      fragmentShader: CONDUIT_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uTrip: { value: 0 },
        uReveal: { value: 0 },
        uLightning: { value: 0 },
      },
    });

    const configs = [
      // Central Act IV cathedral arena megastructure framing Cobra & Supernova
      { pos: new THREE.Vector3(0, 520, -1550), radius: 245, tiltX: 0.24, tiltZ: 0.15, shards: 10, phase: 0.0 },
      // Port supercell sentinel ring
      { pos: new THREE.Vector3(-425, 615, -1880), radius: 170, tiltX: -0.35, tiltZ: 0.42, shards: 8, phase: 2.1 },
      // Starboard supercell sentinel ring
      { pos: new THREE.Vector3(465, 575, -1350), radius: 188, tiltX: 0.42, tiltZ: -0.28, shards: 8, phase: 4.2 },
      // Distant monumental horizon halo ring (deep Ridley Scott cathedral depth)
      { pos: new THREE.Vector3(0, 745, -2450), radius: 315, tiltX: 0.18, tiltZ: -0.14, shards: 10, phase: 5.5 },
    ];

    const ringCount = configs.length;
    const pylonsPerRing = 12;
    const totalPylons = ringCount * pylonsPerRing;
    let totalShards = 0;
    for (let i = 0; i < ringCount; i++) {
      totalShards += configs[i].shards;
    }

    // Shared canonical geometries (baked into vertical-tilted cathedral plane)
    const outerBodyGeo = createBevelledRingGeometry(REF_RING_RADIUS, 13.5, 11.0, 36, 0.30);
    outerBodyGeo.rotateX(Math.PI / 2);

    const innerConduitGeo = createBevelledRingGeometry(REF_RING_RADIUS - 13.8, 1.6, 1.9, 48, 0.25);
    innerConduitGeo.rotateX(Math.PI / 2);
    const outerConduitRingGeo = createBevelledRingGeometry(REF_RING_RADIUS + 13.6, 1.1, 1.4, 48, 0.25);
    outerConduitRingGeo.rotateX(Math.PI / 2);
    const outerConduitsGeo = mergeNonIndexedGeometries([innerConduitGeo, outerConduitRingGeo]);

    const gimbalRefRadius = REF_RING_RADIUS * 0.76;
    const gimbalBodyGeo = createBevelledRingGeometry(gimbalRefRadius, 5.8, 5.2, 24, 0.32);
    gimbalBodyGeo.rotateX(Math.PI / 2);

    const gimbalConduitGeo = createBevelledRingGeometry(gimbalRefRadius - 5.9, 1.1, 1.3, 36, 0.25);
    gimbalConduitGeo.rotateX(Math.PI / 2);

    const pylonGeo = new THREE.BoxGeometry(26, 28, 16);
    const shardGeo = createBevelledShardGeometry(13.5, 48.0);
    const shardConduitGeo = createBevelledRingGeometry(14.0, 0.9, 1.2, 6, 0.22);

    const ringPhases = new Float32Array(ringCount);
    const shardPhases = new Float32Array(totalShards);
    const dummy = new THREE.Object3D();

    let shardCursor = 0;
    for (let idx = 0; idx < ringCount; idx++) {
      const cfg = configs[idx];
      ringPhases[idx] = cfg.phase;
      this._rootMatrices.push(new THREE.Matrix4());

      // Precompute local pylon matrices around this ring's exact radius
      const pylonLocalMatrices: THREE.Matrix4[] = [];
      for (let p = 0; p < pylonsPerRing; p++) {
        const a = (p / pylonsPerRing) * Math.PI * 2;
        const r = cfg.radius + 4.0;
        dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
        dummy.rotation.set(0, 0, a);
        const s = p % 3 === 0 ? 1.35 : 0.92;
        dummy.scale.set(s, 1.0, s);
        dummy.updateMatrix();
        pylonLocalMatrices.push(dummy.matrix.clone());
      }

      this.assemblies.push({
        basePosition: cfg.pos.clone(),
        radiusScale: cfg.radius / REF_RING_RADIUS,
        tiltX: cfg.tiltX,
        baseRotSpeedY: (0.065 + idx * 0.022) * (idx % 2 === 0 ? 1 : -1),
        outerSpinZ: (0.16 + idx * 0.03) * (idx % 2 === 0 ? 1 : -1),
        innerSpinX: (0.24 + idx * 0.04) * (idx % 2 === 0 ? -1 : 1),
        pylonOffset: idx * pylonsPerRing,
        pylonLocalMatrices,
      });

      // Register orbiting bevelled obsidian geometric shards & waist conduits
      for (let k = 0; k < cfg.shards; k++) {
        const scaleVar = 0.68 + ((k * 37 + idx * 13) % 10) * 0.075;
        const angleOffset = (k / cfg.shards) * Math.PI * 2;
        shardPhases[shardCursor++] = cfg.phase;
        this.shards.push({
          assemblyIndex: idx,
          angleOffset,
          orbitRadius: cfg.radius + 42 + (k % 3) * 26,
          orbitSpeed: (0.14 + (k % 4) * 0.035) * (idx % 2 === 0 ? 1 : -1),
          verticalOffset: ((k % 5) - 2) * 32,
          verticalAmp: 22 + (k % 3) * 14,
          verticalFreq: 0.45 + (k % 4) * 0.14,
          spinSpeed: (0.35 + (k % 3) * 0.18) * (k % 2 === 0 ? 1 : -1),
          tiltAngle: ((k % 3) - 1) * 0.22,
          scaleX: scaleVar,
          scaleY: scaleVar * (0.9 + (k % 3) * 0.22),
          scaleZ: scaleVar,
        });
      }
    }

    // Attach per-instance conduit phase attributes so every ring & shard keeps its cadence
    outerConduitsGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ringPhases, 1));
    gimbalConduitGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ringPhases.slice(), 1));
    shardConduitGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(shardPhases, 1));

    this.outerRingInst = new THREE.InstancedMesh(outerBodyGeo, obsidianMat, ringCount);
    this.outerConduitInst = new THREE.InstancedMesh(outerConduitsGeo, this.conduitMat, ringCount);
    this.pylonInst = new THREE.InstancedMesh(pylonGeo, obsidianMat, totalPylons);
    this.gimbalRingInst = new THREE.InstancedMesh(gimbalBodyGeo, obsidianMat, ringCount);
    this.gimbalConduitInst = new THREE.InstancedMesh(gimbalConduitGeo, this.conduitMat, ringCount);
    this.shardBodyInst = new THREE.InstancedMesh(shardGeo, obsidianMat, totalShards);
    this.shardConduitInst = new THREE.InstancedMesh(shardConduitGeo, this.conduitMat, totalShards);

    const allInstanced = [
      this.outerRingInst,
      this.outerConduitInst,
      this.pylonInst,
      this.gimbalRingInst,
      this.gimbalConduitInst,
      this.shardBodyInst,
      this.shardConduitInst,
    ];
    for (let i = 0; i < allInstanced.length; i++) {
      allInstanced[i].frustumCulled = false;
      this.group.add(allInstanced[i]);
    }
  }

  public update(
    time: number,
    _dt: number,
    tripIntensity: number,
    _stormIntensity: number,
    lightningFlash: number,
  ): void {
    // Cleanly reveal colossal monolith rings strictly during Acts III-IV
    const reveal = THREE.MathUtils.smoothstep(tripIntensity, 0.28, 0.62);
    const isVisible = reveal > 0.005;
    this.group.visible = isVisible;
    if (!isVisible) return;

    const emergenceScale = 0.42 + reveal * 0.58;
    const emergenceDrop = (1.0 - reveal) * 110.0;

    // Update shared pulsing iridescent energy conduit shader uniforms
    const uniforms = this.conduitMat.uniforms;
    uniforms.uTime.value = time;
    uniforms.uTrip.value = tripIntensity;
    uniforms.uReveal.value = reveal;
    uniforms.uLightning.value = lightningFlash;

    for (let i = 0; i < this.assemblies.length; i++) {
      const a = this.assemblies[i];
      const rootMat = this._rootMatrices[i];

      this._pos.set(
        a.basePosition.x,
        a.basePosition.y - emergenceDrop + Math.sin(time * 0.45 + i * 1.4) * 12.0,
        a.basePosition.z,
      );
      this._euler.set(0, time * a.baseRotSpeedY, 0);
      this._quat.setFromEuler(this._euler);
      this._scale.setScalar(emergenceScale);
      rootMat.compose(this._pos, this._quat, this._scale);

      // 1. Outer bevelled ring + dual energy conduits + 12 radial pylons
      this._pos.set(0, 0, 0);
      this._euler.set(a.tiltX, 0, time * a.outerSpinZ);
      this._quat.setFromEuler(this._euler);
      this._scale.set(1, 1, 1);
      this._localMat.compose(this._pos, this._quat, this._scale);
      this._outerMat.multiplyMatrices(rootMat, this._localMat);

      this._ringScaleMat.makeScale(a.radiusScale, a.radiusScale, a.radiusScale);
      this._instMat.multiplyMatrices(this._outerMat, this._ringScaleMat);
      this.outerRingInst.setMatrixAt(i, this._instMat);
      this.outerConduitInst.setMatrixAt(i, this._instMat);

      const pylons = a.pylonLocalMatrices;
      for (let p = 0; p < pylons.length; p++) {
        this._instMat.multiplyMatrices(this._outerMat, pylons[p]);
        this.pylonInst.setMatrixAt(a.pylonOffset + p, this._instMat);
      }

      // 2. Counter-rotating inner chamfered gimbal ring + plasma conduit
      this._euler.set(time * a.innerSpinX, 0.35, -time * a.outerSpinZ * 1.35);
      this._quat.setFromEuler(this._euler);
      this._localMat.compose(this._pos, this._quat, this._scale);
      this._gimbalMat.multiplyMatrices(rootMat, this._localMat);
      this._instMat.multiplyMatrices(this._gimbalMat, this._ringScaleMat);
      this.gimbalRingInst.setMatrixAt(i, this._instMat);
      this.gimbalConduitInst.setMatrixAt(i, this._instMat);
    }

    // 3. All 36 orbiting geometric obsidian shards & waist conduits (zero heap allocations)
    for (let k = 0; k < this.shards.length; k++) {
      const s = this.shards[k];
      const theta = s.angleOffset + time * s.orbitSpeed;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const bob = Math.sin(time * s.verticalFreq + s.angleOffset * 2.0) * s.verticalAmp;

      this._pos.set(
        cosT * s.orbitRadius,
        s.verticalOffset + bob + sinT * s.orbitRadius * Math.sin(s.tiltAngle),
        sinT * s.orbitRadius,
      );
      this._euler.set(
        s.tiltAngle * 0.6,
        time * s.spinSpeed + s.angleOffset,
        Math.cos(theta) * 0.18,
      );
      this._quat.setFromEuler(this._euler);
      this._scale.set(s.scaleX, s.scaleY, s.scaleZ);
      this._localMat.compose(this._pos, this._quat, this._scale);

      this._instMat.multiplyMatrices(this._rootMatrices[s.assemblyIndex], this._localMat);
      this.shardBodyInst.setMatrixAt(k, this._instMat);
      this.shardConduitInst.setMatrixAt(k, this._instMat);
    }

    this.outerRingInst.instanceMatrix.needsUpdate = true;
    this.outerConduitInst.instanceMatrix.needsUpdate = true;
    this.pylonInst.instanceMatrix.needsUpdate = true;
    this.gimbalRingInst.instanceMatrix.needsUpdate = true;
    this.gimbalConduitInst.instanceMatrix.needsUpdate = true;
    this.shardBodyInst.instanceMatrix.needsUpdate = true;
    this.shardConduitInst.instanceMatrix.needsUpdate = true;
  }
}
