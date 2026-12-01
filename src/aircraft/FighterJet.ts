import * as THREE from 'three';
import { createHullTextureSet } from './textures';
import {
  buildAirfoilWingGeometry,
  buildLoftedGeometry,
  buildNozzlePetalGeometry,
  buildSductIntakeGeometries,
  createChinedSection,
  createSuperellipseSection,
  createTwinNacelleSection,
  LoftStation,
  MergeGeometryEntry,
  mergeSubGeometries,
  SductIntakeStation,
} from './loftGeometry';

export type FighterRole = 'hero' | 'bandit' | 'ace';

const AFTERBURNER_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uThrottle;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vUv = uv;
    vec3 p = position;
    // High-frequency exhaust flutter growing toward the far plume tip
    float flutter = sin(p.z * 8.0 - uTime * 55.0) * 0.045 * uv.y * uThrottle;
    p.x *= 1.0 + flutter;
    p.y *= 1.0 - flutter;
    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = safeNormalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const AFTERBURNER_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uThrottle;
  uniform float uTrip;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 0.0, 1.0);
  }

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    // vUv.y = 0 at wide nozzle base, 1 at far pointed tip
    float along = 1.0 - vUv.y;
    vec3 n = safeNormalize(vNormal);
    vec3 v = safeNormalize(vViewPos);
    float fresnel = pow(max(abs(dot(n, v)), 1e-4), 0.65);

    // Supersonic Mach shock diamonds pulsing along the jet wash
    float diamonds = pow(max(sin(along * 26.0 + uTime * 34.0) * 0.5 + 0.5, 1e-4), 2.4);
    float flicker = 0.85 + 0.15 * sin(uTime * 90.0 + along * 14.0);

    vec3 core = uCoreColor;
    vec3 outer = uOuterColor;
    if (uTrip > 0.05) {
      vec3 prism = hsv2rgb(vec3(fract(along * 1.4 - uTime * 0.9), 0.9, 1.0));
      outer = mix(outer, prism, clamp(uTrip * 0.72, 0.0, 0.85));
    }

    vec3 col = mix(outer, core, smoothstep(0.15, 0.85, along) * 0.75 + diamonds * 0.55);
    col *= (1.35 + diamonds * 1.85) * flicker * max(0.3, uThrottle);

    float fadeTip = smoothstep(0.0, 0.65, along);
    float fadeNozzle = 1.0 - smoothstep(0.92, 1.0, along);
    float alpha = fadeTip * fadeNozzle * (0.42 + fresnel * 0.68) * clamp(uThrottle, 0.15, 1.4);

    gl_FragColor = vec4(col, alpha);
  }
`;

const VAPOR_CONE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = safeNormalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VAPOR_CONE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uTrip;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 0.0, 1.0);
  }

  vec3 rainbow(float t) {
    return 0.55 + 0.45 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
  }

  void main() {
    if (uIntensity < 0.01) discard;
    float ndotv = clamp(abs(dot(safeNormalize(vNormal), safeNormalize(vViewPos))), 0.0, 1.0);
    float rim = pow(max(1.0 - ndotv, 1e-4), 1.85);
    float streak = 0.7 + 0.3 * sin(vUv.x * 38.0 + uTime * 16.0) * sin(vUv.y * 18.0 - uTime * 22.0);
    float edgeFade = smoothstep(0.0, 0.28, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));

    vec3 baseCol = vec3(0.95, 0.97, 1.0);
    vec3 prism = rainbow(vUv.x * 1.5 + vUv.y * 0.7 - uTime * 0.6);
    vec3 col = mix(baseCol, prism * 1.45, clamp(0.18 + uTrip * 0.82, 0.0, 1.0));

    float alpha = edgeFade * (0.22 + rim * 0.85) * streak * uIntensity;
    gl_FragColor = vec4(col * (1.0 + uTrip * 0.6), clamp(alpha, 0.0, 0.92));
  }
`;

// Schlick Fresnel canopy glass shader chunks (zero transmissionRenderTarget second pass)
const CANOPY_FRESNEL_PARS = /* glsl */ `
  uniform vec3 uCanopyFresnelColor;
  uniform float uCanopyF0;
  uniform float uCanopyBaseAlpha;
  uniform float uCanopyEdgeAlpha;
`;

const CANOPY_FRESNEL_FRAG = /* glsl */ `
  float canopyNdotV = clamp(abs(dot(geometryNormal, geometryViewDir)), 0.0, 1.0);
  float canopyFresnel = uCanopyF0 + (1.0 - uCanopyF0) * pow(max(1.0 - canopyNdotV, 1e-4), 5.0);
  outgoingLight += uCanopyFresnelColor * canopyFresnel * 0.45;
  diffuseColor.a = mix(uCanopyBaseAlpha, uCanopyEdgeAlpha, clamp(canopyFresnel, 0.0, 1.0));
`;

// GPU aeroelastic 9G cantilever wing flex + transonic buffet vibration shader chunks
const AERO_WING_PARS = /* glsl */ `
  uniform float uWingFlex;
  uniform float uBuffetAmp;
  uniform float uAeroTime;
  uniform float uWingRootX;
  uniform float uWingSpan;
`;

const AERO_WING_NORMAL = /* glsl */ `
  float aeroSpanN = clamp((abs(position.x) - uWingRootX) / max(uWingSpan, 1e-4), 0.0, 1.0);
  float aeroSlope = sign(position.x) * (uWingFlex / max(uWingSpan, 1e-4)) * (2.5 * aeroSpanN - 0.75 * aeroSpanN * aeroSpanN);
  float aeroCos = cos(aeroSlope);
  float aeroSin = sin(aeroSlope);
  objectNormal.xy = vec2(
    objectNormal.x * aeroCos - objectNormal.y * aeroSin,
    objectNormal.x * aeroSin + objectNormal.y * aeroCos
  );
`;

const AERO_WING_VERTEX = /* glsl */ `
  float aeroSpan = clamp((abs(position.x) - uWingRootX) / max(uWingSpan, 1e-4), 0.0, 1.0);
  float aeroBendShape = aeroSpan * aeroSpan * (1.25 - 0.25 * aeroSpan);
  float aeroBendY = uWingFlex * aeroBendShape;
  float aeroBuffetWave =
    sin(uAeroTime * 48.0 + abs(position.x) * 2.2) * 0.65 +
    sin(uAeroTime * 73.0 + position.z * 3.1 - abs(position.x) * 1.4) * 0.35;
  float aeroBuffetY = uBuffetAmp * aeroSpan * aeroSpan * aeroBuffetWave;
  transformed.y += aeroBendY + aeroBuffetY;
  transformed.x -= sign(position.x) * aeroBendY * aeroBendY * 0.08;
`;

// Leading-Edge Extension (LEX) high-AoA condensation vortex sheets
const LEX_VORTEX_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uIntensity;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vUv = uv;
    vec3 p = position;
    float aft = clamp(uv.y, 0.0, 1.0);
    float swirl = sin(aft * 11.0 - uTime * 22.0 + uv.x * 6.28318) * 0.09 * aft * uIntensity;
    float lift = aft * aft * 0.28 * uIntensity;
    p.y += lift + swirl;
    p.x += sign(p.x) * swirl * 0.65;
    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = safeNormalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const LEX_VORTEX_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uIntensity;
  uniform float uTrip;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 0.0, 1.0);
  }

  vec3 lexRainbow(float t) {
    return 0.58 + 0.42 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
  }

  void main() {
    if (uIntensity < 0.01) discard;
    float across = smoothstep(0.0, 0.26, vUv.x) * (1.0 - smoothstep(0.74, 1.0, vUv.x));
    float along = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));

    // Helical supersonic condensation filaments streaming aft
    float stream1 = 0.5 + 0.5 * sin(vUv.y * 22.0 - uTime * 30.0 + vUv.x * 14.0);
    float stream2 = 0.5 + 0.5 * sin(vUv.y * 37.0 - uTime * 44.0 - vUv.x * 19.0);
    float coreBand = pow(max(across, 1e-4), 0.72);
    float filaments = 0.42 + 0.38 * stream1 + 0.20 * stream2;

    float ndotv = clamp(abs(dot(safeNormalize(vNormal), safeNormalize(vViewPos))), 0.0, 1.0);
    float grazing = pow(max(ndotv, 1e-4), 0.38);

    vec3 mist = vec3(0.90, 0.95, 1.0);
    vec3 warmRim = vec3(1.0, 0.92, 0.84);
    vec3 col = mix(mist, warmRim, (1.0 - across) * 0.25);
    if (uTrip > 0.05) {
      vec3 prism = lexRainbow(vUv.y * 1.6 - uTime * 0.7 + vUv.x * 0.5);
      col = mix(col, prism * 1.25, clamp(uTrip * 0.62, 0.0, 0.75));
    }

    float alpha = coreBand * along * filaments * grazing * uIntensity * 0.76;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.78));
  }
`;

// Hero cockpit interior canopy glass: Schlick Fresnel periphery + high-G condensation streaks
const COCKPIT_CANOPY_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = safeNormalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const COCKPIT_CANOPY_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uLexIntensity;
  uniform float uTrip;

  vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 1e-5 ? v / len : vec3(0.0, 0.0, 1.0);
  }

  void main() {
    float ndotv = clamp(abs(dot(safeNormalize(vNormal), safeNormalize(vViewPos))), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 1e-4), 3.4);

    // Keep central forward combat sightline completely unobstructed
    vec2 centered = (vUv - vec2(0.5, 0.48)) * vec2(2.0, 2.0);
    float radial = length(centered);
    float edgeMask = smoothstep(0.56, 1.02, radial);

    // Subtle high-speed condensation streaks near outer canopy periphery
    float streakWave =
      0.5 + 0.5 * sin(vUv.x * 64.0 + sin(vUv.y * 12.0 - uTime * 9.0) * 1.4) *
      (0.5 + 0.5 * sin(vUv.y * 28.0 - uTime * 18.0));
    float streak = pow(max(streakWave, 1e-4), 3.2) * edgeMask * (0.28 + uLexIntensity * 0.72);

    vec3 goldTint = vec3(1.0, 0.84, 0.52);
    vec3 cyanTint = vec3(0.42, 0.92, 0.98);
    vec3 glassCol = mix(goldTint, cyanTint, smoothstep(0.35, 0.9, vUv.y) * 0.45 + clamp(uTrip * 0.35, 0.0, 0.45));
    vec3 streakCol = vec3(0.92, 0.97, 1.0);

    vec3 col = glassCol * (0.35 + fresnel * 0.95) + streakCol * streak * 0.55;
    float alpha = (fresnel * 0.24 + streak * 0.14) * edgeMask;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.32));
  }
`;

// Hero cockpit HUD combiner glass: razor-clear center with crisp emerald optical-bevel rim
const COCKPIT_HUD_COMBINER_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COCKPIT_HUD_COMBINER_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    float edgeX = min(vUv.x, 1.0 - vUv.x);
    float edgeY = min(vUv.y, 1.0 - vUv.y);
    float edgeDist = min(edgeX, edgeY);
    float bevel = 1.0 - smoothstep(0.0, 0.045, edgeDist);
    float bottomEmitter = (1.0 - smoothstep(0.0, 0.18, vUv.y)) * (1.0 - smoothstep(0.22, 0.48, abs(vUv.x - 0.5)));
    float shimmer = 0.92 + 0.08 * sin(uTime * 14.0 + vUv.x * 10.0);

    vec3 emerald = vec3(0.22, 0.98, 0.74);
    vec3 col = emerald * (0.45 + bevel * 1.15 + bottomEmitter * 0.6) * shimmer;
    float alpha = 0.025 + bevel * 0.26 + bottomEmitter * 0.08;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.34));
  }
`;

// Hero cockpit twin animated MFD tactical displays (left = Radar/RWR, right = Engine/G Telemetry)
const COCKPIT_MFD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COCKPIT_MFD_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uGForce;
  uniform float uThrottle;
  uniform float uTrip;

  void main() {
    bool isRight = vUv.x >= 0.5;
    vec2 uv = vec2(isRight ? (vUv.x - 0.5) * 2.0 : vUv.x * 2.0, vUv.y);

    // Deep military-avionics phosphor slate backdrop with subtle scanlines
    float scan = 0.94 + 0.06 * sin(uv.y * 96.0);
    vec3 bg = vec3(0.02, 0.055, 0.065) * scan;
    vec3 emerald = vec3(0.16, 0.94, 0.72);
    vec3 amber = vec3(1.0, 0.68, 0.18);
    vec3 crimson = vec3(1.0, 0.24, 0.28);

    // Crisp 1px screen border frame
    float borderX = min(uv.x, 1.0 - uv.x);
    float borderY = min(uv.y, 1.0 - uv.y);
    float border = 1.0 - smoothstep(0.015, 0.032, min(borderX, borderY));
    vec3 col = bg + emerald * border * 0.42;

    if (!isRight) {
      // LEFT MFD: Tactical Radar / RWR Scope
      vec2 p = (uv - vec2(0.5, 0.48)) * vec2(1.0, 0.76);
      float r = length(p);
      float ang = atan(p.y, p.x);

      // Concentric range rings & tactical crosshairs
      float ring1 = 1.0 - smoothstep(0.008, 0.018, abs(r - 0.14));
      float ring2 = 1.0 - smoothstep(0.008, 0.018, abs(r - 0.27));
      float ring3 = 1.0 - smoothstep(0.008, 0.018, abs(r - 0.39));
      float axisX = (1.0 - smoothstep(0.004, 0.010, abs(p.y))) * (1.0 - smoothstep(0.39, 0.41, r));
      float axisY = (1.0 - smoothstep(0.004, 0.010, abs(p.x))) * (1.0 - smoothstep(0.39, 0.41, r));
      float scope = max(max(ring1, ring2), ring3) * 0.45 + max(axisX, axisY) * 0.28;

      // Rotating radar sweep wedge with phosphor decay
      float sweepAng = mod(-uTime * 2.1, 6.28318) - 3.14159;
      float dAng = mod(ang - sweepAng + 6.28318, 6.28318);
      float wedge = (1.0 - smoothstep(0.0, 1.15, dAng)) * (1.0 - smoothstep(0.38, 0.40, r));
      float sweepLine = (1.0 - smoothstep(0.0, 0.07, dAng)) * (1.0 - smoothstep(0.38, 0.40, r));

      // Animated bandit contact blips
      vec2 b1 = vec2(0.16 * cos(uTime * 0.45), 0.18 + 0.05 * sin(uTime * 0.7));
      vec2 b2 = vec2(-0.21 + 0.04 * sin(uTime * 0.5), 0.08 * cos(uTime * 0.6));
      vec2 b3 = vec2(0.11, -0.14 + 0.05 * sin(uTime * 0.8));
      float blip1 = 1.0 - smoothstep(0.014, 0.032, length(p - b1));
      float blip2 = 1.0 - smoothstep(0.014, 0.032, length(p - b2));
      float blip3 = 1.0 - smoothstep(0.012, 0.026, length(p - b3));
      float pulse = 0.65 + 0.35 * sin(uTime * 9.0);

      col += emerald * (scope + wedge * 0.24 + sweepLine * 0.85);
      col += amber * (blip1 * pulse + blip2 * 0.85);
      col += crimson * blip3 * pulse;
    } else {
      // RIGHT MFD: Twin Engine / Throttle Bars + G-Load Arc + Wing Attitude Silhouette
      float thrNorm = clamp(uThrottle, 0.0, 1.0);
      float gNorm = clamp((uGForce - 1.0) / 8.0, 0.0, 1.0);

      // Left twin vertical engine thrust bars
      float barL = step(0.10, uv.x) * step(uv.x, 0.19) * step(0.12, uv.y) * step(uv.y, 0.12 + thrNorm * 0.74);
      float barR = step(0.22, uv.x) * step(uv.x, 0.31) * step(0.12, uv.y) * step(uv.y, 0.12 + clamp(thrNorm * 0.97 + 0.03 * sin(uTime * 11.0), 0.0, 1.0) * 0.74);
      float barFrameL = step(0.09, uv.x) * step(uv.x, 0.20) * step(0.11, uv.y) * step(uv.y, 0.87);
      float barFrameR = step(0.21, uv.x) * step(uv.x, 0.32) * step(0.11, uv.y) * step(uv.y, 0.87);
      vec3 thrCol = mix(emerald, amber, smoothstep(0.72, 0.92, thrNorm));

      col += emerald * max(barFrameL, barFrameR) * 0.12;
      col += thrCol * max(barL, barR) * 0.95;

      // Upper-right G-load arc gauge
      vec2 gp = uv - vec2(0.66, 0.56);
      float gr = length(gp);
      float gRing = 1.0 - smoothstep(0.016, 0.032, abs(gr - 0.20));
      float gAng = (atan(gp.y, gp.x) + 3.14159) / 6.28318;
      float gFill = gRing * step(gAng, 0.20 + gNorm * 0.65);
      vec3 gCol = mix(emerald, mix(amber, crimson, smoothstep(0.55, 0.88, gNorm)), smoothstep(0.35, 0.70, gNorm));
      col += emerald * gRing * 0.22;
      col += gCol * gFill * 1.05;

      // Lower-right fighter attitude & waveform telemetry strip
      float waveY = 0.20 + 0.045 * sin(uv.x * 26.0 - uTime * 8.5) * (0.4 + gNorm * 0.8);
      float waveLine = (1.0 - smoothstep(0.006, 0.016, abs(uv.y - waveY))) * step(0.38, uv.x) * step(uv.x, 0.92);
      float wingBar = (1.0 - smoothstep(0.006, 0.014, abs(gp.y))) * step(abs(gp.x), 0.11);
      col += emerald * (waveLine * 0.85 + wingBar * 0.75);
    }

    if (uTrip > 0.1) {
      col.rb += vec2(0.08, 0.12) * clamp(uTrip, 0.0, 1.0);
    }

    gl_FragColor = vec4(col, 0.96);
  }
`;

// Hero cockpit master-caution & afterburner annunciator strip (4 UV-segmented lamps)
const COCKPIT_ANNUNCIATOR_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COCKPIT_ANNUNCIATOR_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uCaution;
  uniform float uAfterburner;

  void main() {
    float seg = floor(clamp(vUv.x * 4.0, 0.0, 3.999));
    float localX = fract(vUv.x * 4.0);
    float inset = smoothstep(0.06, 0.14, localX) * (1.0 - smoothstep(0.86, 0.94, localX))
                * smoothstep(0.10, 0.22, vUv.y) * (1.0 - smoothstep(0.78, 0.90, vUv.y));

    vec3 dimHousing = vec3(0.04, 0.05, 0.06);
    vec3 lampCol = dimHousing;

    if (seg < 0.5) {
      // MASTER CAUTION (flashes amber under high-G / Cobra)
      float blink = 0.55 + 0.45 * sin(uTime * 16.0);
      float lit = clamp(uCaution, 0.0, 1.0);
      lampCol = mix(vec3(0.16, 0.10, 0.03), vec3(1.0, 0.68, 0.12) * (1.1 + blink * 0.55), lit);
    } else if (seg < 1.5) {
      // HIGH-G / AOA
      float lit = clamp(uCaution * 1.15, 0.0, 1.0);
      lampCol = mix(vec3(0.14, 0.06, 0.04), vec3(1.0, 0.34, 0.16) * 1.3, lit);
    } else if (seg < 2.5) {
      // FCS / LOCK READY (steady emerald)
      lampCol = vec3(0.14, 0.92, 0.68) * (0.78 + 0.12 * sin(uTime * 4.0));
    } else {
      // AFTERBURNER / MAX ENGAGED
      float lit = clamp(uAfterburner, 0.0, 1.0);
      lampCol = mix(vec3(0.12, 0.08, 0.04), vec3(1.0, 0.54, 0.14) * 1.35, lit);
    }

    vec3 col = mix(dimHousing, lampCol, inset);
    gl_FragColor = vec4(col, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// SHARED COMPONENT GEOMETRIES (CONSOLIDATED & CACHED ONCE ACROSS ALL JETS)
// ---------------------------------------------------------------------------

interface SharedParts {
  fanBladesGeo: THREE.BufferGeometry;
  spinnerGeo: THREE.BufferGeometry;
  nozzlePetalRingGeo: THREE.BufferGeometry;
  nozzleInnerLinerGeo: THREE.BufferGeometry;
  burnerCoreGeo: THREE.BufferGeometry;
  plumeGeo: THREE.BufferGeometry;
  vaporConeGeo: THREE.BufferGeometry;
  lexVortexGeo: THREE.BufferGeometry;
  strobeGeo: THREE.BufferGeometry;
  pylonAmraamDarkGeo: THREE.BufferGeometry;
  amraamBodyGeo: THREE.BufferGeometry;
  sidewinderDarkLeftGeo: THREE.BufferGeometry;
  sidewinderDarkRightGeo: THREE.BufferGeometry;
  sidewinderBodyLeftGeo: THREE.BufferGeometry;
  sidewinderBodyRightGeo: THREE.BufferGeometry;
  mfdScreensGeo: THREE.BufferGeometry;
  seatRailsGeo: THREE.BufferGeometry;
  hudGlassGeo: THREE.BufferGeometry;
  helmetGeo: THREE.BufferGeometry;
  visorGeo: THREE.BufferGeometry;
}

let sharedParts: SharedParts | null = null;

function buildSidewinderDarkGeo(side: -1 | 1): THREE.BufferGeometry {
  const tipRailGeo = new THREE.BoxGeometry(0.11, 0.09, 1.85);
  const seekerGeo = new THREE.SphereGeometry(0.068, 12, 8);
  seekerGeo.scale(1, 1, 1.55);
  const finGeo = new THREE.BoxGeometry(0.28, 0.014, 0.26);

  const sx = side * 0.09;
  const sy = -0.04;
  const sz = -0.15;

  const entries: MergeGeometryEntry[] = [
    { geometry: tipRailGeo, disposeSource: true },
    { geometry: seekerGeo, position: [sx, sy, sz - 1.24], disposeSource: true },
  ];

  for (const zPos of [-0.88, 1.02]) {
    entries.push({ geometry: finGeo, position: [sx, sy, sz + zPos] });
    entries.push({ geometry: finGeo, position: [sx, sy, sz + zPos], rotation: [0, 0, Math.PI / 2] });
  }

  const merged = mergeSubGeometries(entries);
  finGeo.dispose();
  return merged;
}

function buildSidewinderBodyGeo(side: -1 | 1): THREE.BufferGeometry {
  const bodyGeo = new THREE.CylinderGeometry(0.068, 0.068, 2.45, 12);
  bodyGeo.rotateX(Math.PI / 2);
  bodyGeo.translate(side * 0.09, -0.04, -0.15);
  bodyGeo.computeBoundingBox();
  bodyGeo.computeBoundingSphere();
  return bodyGeo;
}

function getSharedParts(): SharedParts {
  if (sharedParts) return sharedParts;

  // 16-blade titanium compressor fan rotor merged into a single GPU geometry
  const singleBladeGeo = new THREE.BoxGeometry(0.095, 0.44, 0.022);
  singleBladeGeo.translate(0, 0.24, 0);
  const bladeCount = 16;
  const bladeEntries: MergeGeometryEntry[] = [];
  for (let b = 0; b < bladeCount; b++) {
    const theta = (b / bladeCount) * Math.PI * 2;
    bladeEntries.push({
      geometry: singleBladeGeo,
      rotation: [0, 0.52, theta],
      rotationOrder: 'ZYX',
    });
  }
  const fanBladesGeo = mergeSubGeometries(bladeEntries);
  singleBladeGeo.dispose();

  const spinnerGeo = new THREE.ConeGeometry(0.14, 0.38, 12);
  spinnerGeo.rotateX(-Math.PI / 2);
  spinnerGeo.translate(0, 0, -0.14);
  spinnerGeo.computeBoundingSphere();

  // 14 overlapping turkey-feather titanium nozzle petals merged into 1 ring geometry
  const singlePetalGeo = buildNozzlePetalGeometry({
    length: 1.18,
    rootWidth: 0.31,
    tipWidth: 0.21,
    thickness: 0.055,
    arch: 0.032,
  });
  const petalCount = 14;
  const petalRadius = 0.65;
  const petalEntries: MergeGeometryEntry[] = [];
  for (let p = 0; p < petalCount; p++) {
    const theta = (p / petalCount) * Math.PI * 2;
    const r = petalRadius + (p % 2 === 0 ? 0.015 : -0.015);
    petalEntries.push({
      geometry: singlePetalGeo,
      position: [-Math.sin(theta) * r, Math.cos(theta) * r, 0],
      rotation: [0.04, 0, theta],
      rotationOrder: 'ZYX',
    });
  }
  const nozzlePetalRingGeo = mergeSubGeometries(petalEntries);
  singlePetalGeo.dispose();

  const nozzleInnerLinerGeo = new THREE.CylinderGeometry(0.55, 0.59, 1.12, 18, 1, true);
  nozzleInnerLinerGeo.rotateX(Math.PI / 2);
  nozzleInnerLinerGeo.translate(0, 0, 0.44);
  nozzleInnerLinerGeo.computeBoundingSphere();

  const burnerCoreGeo = new THREE.CircleGeometry(0.53, 18);
  burnerCoreGeo.translate(0, 0, 0.90);
  burnerCoreGeo.computeBoundingSphere();

  const plumeGeo = new THREE.ConeGeometry(0.66, 7.8, 20, 18, true);
  plumeGeo.translate(0, 3.9, 0);
  plumeGeo.rotateX(Math.PI / 2);
  plumeGeo.computeBoundingSphere();

  const vaporConeGeo = new THREE.ConeGeometry(5.6, 6.4, 36, 1, true);
  vaporConeGeo.rotateX(-Math.PI / 2);
  vaporConeGeo.computeBoundingSphere();

  const strobeGeo = new THREE.SphereGeometry(0.11, 8, 8);

  // Underwing swept airfoil pylon + launch rail + AMRAAM dark nose & fins consolidated
  const pylonGeo = buildAirfoilWingGeometry({
    side: 1,
    chordSegments: 6,
    bevelFactor: 0.7,
    stations: [
      { span: 0, chord: 1.85, sweepZ: -0.95, dihedralY: 0, thicknessRatio: 0.075, camber: 0 },
      { span: 0.52, chord: 1.45, sweepZ: -0.62, dihedralY: 0, thicknessRatio: 0.065, camber: 0 },
    ],
  });
  pylonGeo.rotateZ(-Math.PI / 2);

  const railBarGeo = new THREE.BoxGeometry(0.10, 0.06, 1.95);
  const amraamNoseGeo = new THREE.ConeGeometry(0.088, 0.62, 12);
  amraamNoseGeo.rotateX(-Math.PI / 2);
  const amraamFinGeo = new THREE.BoxGeometry(0.38, 0.018, 0.34);

  const pylonEntries: MergeGeometryEntry[] = [
    { geometry: pylonGeo, disposeSource: true },
    { geometry: railBarGeo, position: [0, -0.52, 0.05], disposeSource: true },
    { geometry: amraamNoseGeo, position: [0, -0.62, -1.78], disposeSource: true },
  ];
  for (const zPos of [0.05, 1.24]) {
    pylonEntries.push({ geometry: amraamFinGeo, position: [0, -0.62, zPos] });
    pylonEntries.push({
      geometry: amraamFinGeo,
      position: [0, -0.62, zPos],
      rotation: [0, 0, Math.PI / 2],
    });
  }
  const pylonAmraamDarkGeo = mergeSubGeometries(pylonEntries);
  amraamFinGeo.dispose();

  const amraamBodyGeo = new THREE.CylinderGeometry(0.088, 0.088, 2.95, 12);
  amraamBodyGeo.rotateX(Math.PI / 2);
  amraamBodyGeo.translate(0, -0.62, 0);
  amraamBodyGeo.computeBoundingSphere();

  const sidewinderDarkLeftGeo = buildSidewinderDarkGeo(-1);
  const sidewinderDarkRightGeo = buildSidewinderDarkGeo(1);
  const sidewinderBodyLeftGeo = buildSidewinderBodyGeo(-1);
  const sidewinderBodyRightGeo = buildSidewinderBodyGeo(1);

  // Backlit cockpit MFDs merged into 1 geometry
  const singleMfdGeo = new THREE.PlaneGeometry(0.20, 0.16);
  const mfdOffsets: readonly [number, number, number, number][] = [
    [-0.23, 0.75, -3.98, 0.18],
    [0.0, 0.73, -4.00, 0.0],
    [0.23, 0.75, -3.98, -0.18],
  ];
  const mfdEntries: MergeGeometryEntry[] = mfdOffsets.map(([mx, my, mz, ry]) => ({
    geometry: singleMfdGeo,
    position: [mx, my, mz],
    rotation: [-0.32, ry, 0],
  }));
  const mfdScreensGeo = mergeSubGeometries(mfdEntries);
  singleMfdGeo.dispose();

  // ACES-II twin metallic ejection seat rails merged into 1 geometry
  const singleRailGeo = new THREE.BoxGeometry(0.045, 0.88, 0.055);
  const seatRailsGeo = mergeSubGeometries([
    { geometry: singleRailGeo, position: [-0.26, 0.88, -2.56], rotation: [-0.24, 0, 0] },
    { geometry: singleRailGeo, position: [0.26, 0.88, -2.56], rotation: [-0.24, 0, 0] },
  ]);
  singleRailGeo.dispose();

  const hudGlassGeo = new THREE.PlaneGeometry(0.38, 0.24);
  hudGlassGeo.rotateX(-0.38);
  hudGlassGeo.translate(0, 0.94, -3.97);
  hudGlassGeo.computeBoundingSphere();

  const helmetGeo = new THREE.SphereGeometry(0.22, 16, 12);
  helmetGeo.translate(0, 1.04, -3.08);
  helmetGeo.computeBoundingSphere();

  const visorGeo = new THREE.SphereGeometry(
    0.228,
    14,
    10,
    -Math.PI * 0.36,
    Math.PI * 0.72,
    Math.PI * 0.26,
    Math.PI * 0.36,
  );
  visorGeo.rotateY(-Math.PI / 2);
  visorGeo.translate(0, 1.04, -3.08);
  visorGeo.computeBoundingSphere();

  const lexVortexGeo = buildLexVortexGeometry();

  sharedParts = {
    fanBladesGeo,
    spinnerGeo,
    nozzlePetalRingGeo,
    nozzleInnerLinerGeo,
    burnerCoreGeo,
    plumeGeo,
    vaporConeGeo,
    lexVortexGeo,
    strobeGeo,
    pylonAmraamDarkGeo,
    amraamBodyGeo,
    sidewinderDarkLeftGeo,
    sidewinderDarkRightGeo,
    sidewinderBodyLeftGeo,
    sidewinderBodyRightGeo,
    mfdScreensGeo,
    seatRailsGeo,
    hudGlassGeo,
    helmetGeo,
    visorGeo,
  };
  return sharedParts;
}

/**
 * Builds twin curved leading-edge extension (LEX) condensation vortex ribbons
 * streaming aft from the wing-glove apex over the inner wings and between the vertical fins.
 */
function buildLexVortexGeometry(): THREE.BufferGeometry {
  const segsAlong = 20;
  const segsAcross = 6;
  const sideEntries: MergeGeometryEntry[] = [];

  for (const side of [-1, 1] as const) {
    const verts: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segsAlong; i++) {
      const t = i / segsAlong; // 0 = LEX apex forward, 1 = aft past vertical fins
      const z = THREE.MathUtils.lerp(-3.65, 5.15, t);
      const centerX = side * (1.02 + Math.pow(t, 0.85) * 1.48);
      const centerY = 0.24 + Math.pow(t, 1.15) * 0.68;
      const halfWidth = 0.22 + t * 0.82;
      const archHeight = 0.10 + t * 0.34;

      for (let j = 0; j <= segsAcross; j++) {
        const u = j / segsAcross; // 0..1 across ribbon width
        const across = (u - 0.5) * 2.0; // -1..1
        // Arched vortex-sheet cross-section so it reads volumetrically from every camera angle
        const rx = centerX + side * across * halfWidth;
        const ry = centerY + (1.0 - across * across) * archHeight + across * 0.08 * t;
        verts.push(rx, ry, z);
        uvs.push(u, t);
      }
    }

    const rowStride = segsAcross + 1;
    for (let i = 0; i < segsAlong; i++) {
      for (let j = 0; j < segsAcross; j++) {
        const a = i * rowStride + j;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        indices.push(a, c, b);
        indices.push(b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    sideEntries.push({ geometry: geo, disposeSource: true });
  }

  return mergeSubGeometries(sideEntries);
}

// ---------------------------------------------------------------------------
// HERO COCKPIT INTERIOR GEOMETRIES (CAMERA-RELATIVE AT (0, 1.97, -4.98))
// ---------------------------------------------------------------------------

interface HeroCockpitGeometries {
  frameGeo: THREE.BufferGeometry;
  canopyGlassGeo: THREE.BufferGeometry;
  hudCombinerGeo: THREE.BufferGeometry;
  mfdDualGeo: THREE.BufferGeometry;
  annunciatorGeo: THREE.BufferGeometry;
}

let heroCockpitGeos: HeroCockpitGeometries | null = null;

function getHeroCockpitGeometries(): HeroCockpitGeometries {
  if (heroCockpitGeos) return heroCockpitGeos;

  const frameEntries: MergeGeometryEntry[] = [];

  // 1. Curved upper canopy bow arch (continuous frame extending cleanly into side sills)
  const bowArc = new THREE.TorusGeometry(1.48, 0.036, 10, 44, Math.PI * 1.08);
  frameEntries.push({
    geometry: bowArc,
    position: [0, -0.60, -1.26],
    rotation: [0.05, 0, -Math.PI * 0.04],
    disposeSource: true,
  });

  // Inner canopy bow reinforcement rib + twin latch lugs
  const innerBow = new THREE.TorusGeometry(1.445, 0.016, 8, 40, Math.PI * 1.06);
  frameEntries.push({
    geometry: innerBow,
    position: [0, -0.60, -1.23],
    rotation: [0.05, 0, -Math.PI * 0.03],
    disposeSource: true,
  });

  const latchGeo = new THREE.BoxGeometry(0.085, 0.036, 0.055);
  const railGeo = new THREE.BoxGeometry(0.065, 0.065, 0.62);
  for (const side of [-1, 1] as const) {
    frameEntries.push({
      geometry: latchGeo,
      position: [side * 0.98, 0.50, -1.25],
      rotation: [0, 0, side * -0.72],
    });
    frameEntries.push({
      geometry: railGeo,
      position: [side * 1.44, -0.68, -1.34],
      rotation: [0.10, side * 0.18, side * -0.14],
    });
  }
  latchGeo.dispose();
  railGeo.dispose();

  // 2. Sculpted anti-glare shield (coaming) & recessed instrument bulkhead
  frameEntries.push({
    geometry: new THREE.BoxGeometry(1.94, 0.065, 0.40),
    position: [0, -0.56, -1.46],
    rotation: [0.12, 0, 0],
    disposeSource: true,
  });
  const sideCoamingGeo = new THREE.BoxGeometry(0.84, 0.075, 0.42);
  for (const side of [-1, 1] as const) {
    frameEntries.push({
      geometry: sideCoamingGeo,
      position: [side * 1.24, -0.64, -1.38],
      rotation: [0.10, side * -0.16, side * -0.18],
    });
  }
  sideCoamingGeo.dispose();

  // Lower instrument bulkhead seated cleanly behind MFD bezels
  frameEntries.push({
    geometry: new THREE.BoxGeometry(2.65, 0.54, 0.14),
    position: [0, -0.82, -1.33],
    disposeSource: true,
  });

  // 3. HUD combiner frame (twin angled posts, open-top corner clips, optical projector shroud)
  const hudPostGeo = new THREE.BoxGeometry(0.022, 0.34, 0.028);
  const hudClipGeo = new THREE.BoxGeometry(0.062, 0.016, 0.024);
  for (const side of [-1, 1] as const) {
    frameEntries.push({
      geometry: hudPostGeo,
      position: [side * 0.32, -0.39, -1.36],
      rotation: [-0.22, 0, 0],
    });
    frameEntries.push({
      geometry: hudClipGeo,
      position: [side * 0.29, -0.23, -1.32],
      rotation: [-0.22, 0, 0],
    });
  }
  hudPostGeo.dispose();
  hudClipGeo.dispose();

  frameEntries.push({
    geometry: new THREE.CylinderGeometry(0.10, 0.13, 0.06, 16),
    position: [0, -0.53, -1.38],
    disposeSource: true,
  });

  // 4. Twin MFD machined bezels & annunciator hoods (positioned cleanly above control dock)
  const mfdBezelGeo = new THREE.BoxGeometry(0.42, 0.255, 0.036);
  const annHoodGeo = new THREE.BoxGeometry(0.25, 0.056, 0.042);
  for (const side of [-1, 1] as const) {
    frameEntries.push({
      geometry: mfdBezelGeo,
      position: [side * 0.60, -0.645, -1.24],
      rotation: [-0.14, side * -0.15, 0],
    });
    frameEntries.push({
      geometry: annHoodGeo,
      position: [side * 0.56, -0.495, -1.28],
      rotation: [-0.12, side * -0.12, 0],
    });
  }
  mfdBezelGeo.dispose();
  annHoodGeo.dispose();

  const frameGeo = mergeSubGeometries(frameEntries);

  // 5. Curved interior canopy glass dome (just outside the bow, facing inward)
  const canopyGlassGeo = new THREE.CylinderGeometry(
    1.51,
    1.56,
    1.10,
    32,
    8,
    true,
    -Math.PI * 0.46,
    Math.PI * 0.92,
  );
  canopyGlassGeo.rotateX(Math.PI / 2);
  canopyGlassGeo.translate(0, -0.56, -1.45);
  canopyGlassGeo.computeBoundingSphere();

  // 6. HUD combiner optical glass pane
  const hudCombinerGeo = new THREE.PlaneGeometry(0.62, 0.32);
  hudCombinerGeo.rotateX(-0.22);
  hudCombinerGeo.translate(0, -0.39, -1.36);
  hudCombinerGeo.computeBoundingSphere();

  // 7. Twin animated MFD screens merged into 1 geometry (left UV.x in [0,0.5], right in [0.5,1])
  const buildMfdPane = (side: -1 | 1): THREE.BufferGeometry => {
    const pane = new THREE.PlaneGeometry(0.375, 0.215);
    const uvAttr = pane.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      uvAttr.setX(i, side < 0 ? u * 0.5 : 0.5 + u * 0.5);
    }
    return pane;
  };
  const mfdDualGeo = mergeSubGeometries([
    {
      geometry: buildMfdPane(-1),
      position: [-0.60, -0.645, -1.218],
      rotation: [-0.14, 0.15, 0],
      disposeSource: true,
    },
    {
      geometry: buildMfdPane(1),
      position: [0.60, -0.645, -1.218],
      rotation: [-0.14, -0.15, 0],
      disposeSource: true,
    },
  ]);

  // 8. 4-lamp annunciator strip (left pair UV.x in [0,0.5], right pair UV.x in [0.5,1])
  const buildAnnStrip = (side: -1 | 1): THREE.BufferGeometry => {
    const strip = new THREE.PlaneGeometry(0.22, 0.038);
    const uvAttr = strip.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      uvAttr.setX(i, side < 0 ? u * 0.5 : 0.5 + u * 0.5);
    }
    return strip;
  };
  const annunciatorGeo = mergeSubGeometries([
    {
      geometry: buildAnnStrip(-1),
      position: [-0.56, -0.495, -1.255],
      rotation: [-0.12, 0.12, 0],
      disposeSource: true,
    },
    {
      geometry: buildAnnStrip(1),
      position: [0.56, -0.495, -1.255],
      rotation: [-0.12, -0.12, 0],
      disposeSource: true,
    },
  ]);

  heroCockpitGeos = {
    frameGeo,
    canopyGlassGeo,
    hudCombinerGeo,
    mfdDualGeo,
    annunciatorGeo,
  };
  return heroCockpitGeos;
}

// ---------------------------------------------------------------------------
// SHARED CACHED MATERIALS (PER ROLE + GLOBALLY SHARED COMMON MATERIALS)
// ---------------------------------------------------------------------------

interface CommonMaterialSet {
  intakeInnerMat: THREE.MeshStandardMaterial;
  railMat: THREE.MeshStandardMaterial;
  strobePortMat: THREE.MeshBasicMaterial;
  strobeStbdMat: THREE.MeshBasicMaterial;
}

interface RoleMaterialSet {
  hullMat: THREE.MeshPhysicalMaterial;
  darkMat: THREE.MeshPhysicalMaterial;
  intakeInnerMat: THREE.MeshStandardMaterial;
  fanBladeMat: THREE.MeshPhysicalMaterial;
  ordnanceMat: THREE.MeshPhysicalMaterial;
  canopyMat: THREE.MeshPhysicalMaterial;
  glowMat: THREE.MeshStandardMaterial;
  hotLinerMat: THREE.MeshStandardMaterial;
  mfdMat: THREE.MeshStandardMaterial;
  railMat: THREE.MeshStandardMaterial;
  hudGlassMat: THREE.MeshBasicMaterial;
  helmetMat: THREE.MeshPhysicalMaterial;
  visorMat: THREE.MeshPhysicalMaterial;
  burnerCoreMat: THREE.MeshBasicMaterial;
  strobePortMat: THREE.MeshBasicMaterial;
  strobeStbdMat: THREE.MeshBasicMaterial;
  iridescenceRange: [number, number];
  coreColor: THREE.Color;
  outerColor: THREE.Color;
}

interface WingAeroUniforms {
  uWingFlex: { value: number };
  uBuffetAmp: { value: number };
  uAeroTime: { value: number };
  uWingRootX: { value: number };
  uWingSpan: { value: number };
}

const ZERO_AERO_UNIFORMS: WingAeroUniforms = {
  uWingFlex: { value: 0 },
  uBuffetAmp: { value: 0 },
  uAeroTime: { value: 0 },
  uWingRootX: { value: 999 },
  uWingSpan: { value: 1 },
};

function attachAeroWingShaderHook(
  material: THREE.MeshPhysicalMaterial,
  uniforms: WingAeroUniforms,
): void {
  material.customProgramCacheKey = () => 'fighter-aero-wing-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWingFlex = uniforms.uWingFlex;
    shader.uniforms.uBuffetAmp = uniforms.uBuffetAmp;
    shader.uniforms.uAeroTime = uniforms.uAeroTime;
    shader.uniforms.uWingRootX = uniforms.uWingRootX;
    shader.uniforms.uWingSpan = uniforms.uWingSpan;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${AERO_WING_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${AERO_WING_NORMAL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${AERO_WING_VERTEX}`);
  };
}

let commonMaterials: CommonMaterialSet | null = null;
const roleMaterialCache: Partial<Record<FighterRole, RoleMaterialSet>> = {};

function getCommonMaterials(): CommonMaterialSet {
  if (commonMaterials) return commonMaterials;
  commonMaterials = {
    intakeInnerMat: new THREE.MeshStandardMaterial({
      color: 0x0b0d12,
      roughness: 0.76,
      metalness: 0.35,
    }),
    railMat: new THREE.MeshStandardMaterial({
      color: 0xb8c4d0,
      roughness: 0.28,
      metalness: 0.92,
    }),
    strobePortMat: new THREE.MeshBasicMaterial({ color: 0xff2244 }),
    strobeStbdMat: new THREE.MeshBasicMaterial({ color: 0x22ff88 }),
  };
  return commonMaterials;
}

function getRoleMaterialSet(role: FighterRole): RoleMaterialSet {
  const cached = roleMaterialCache[role];
  if (cached) return cached;

  const common = getCommonMaterials();
  const texSet = createHullTextureSet(role);
  const isHero = role === 'hero';
  const isAce = role === 'ace';
  const iridescenceRange: [number, number] = [160, 460];

  const hullMat = new THREE.MeshPhysicalMaterial({
    map: texSet.map,
    normalMap: texSet.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: texSet.roughnessMap,
    roughness: 1.0,
    metalnessMap: texSet.metalnessMap,
    metalness: 1.0,
    aoMap: texSet.aoMap,
    aoMapIntensity: 0.72,
    emissiveMap: texSet.emissiveMap,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: isHero ? 0.58 : isAce ? 2.15 : 1.35,
    clearcoat: isAce ? 0.65 : isHero ? 0.42 : 0.28,
    clearcoatRoughness: 0.2,
    iridescence: isAce ? 0.35 : 0.14,
    iridescenceIOR: 1.42,
    iridescenceThicknessRange: iridescenceRange,
  });
  // Share compiled WebGLProgram with aeroelastic wing material (zero flex on hull)
  attachAeroWingShaderHook(hullMat, ZERO_AERO_UNIFORMS);

  const darkMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0x202632 : 0x0d0e14,
    roughness: 0.38,
    metalness: 0.9,
    clearcoat: 0.28,
    clearcoatRoughness: 0.28,
  });

  const fanBladeMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0x9aa6b4 : 0x484d59,
    roughness: 0.24,
    metalness: 0.96,
    clearcoat: 0.4,
  });

  const ordnanceMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0xd8dee6 : 0x1a1c24,
    roughness: 0.36,
    metalness: isHero ? 0.42 : 0.72,
    clearcoat: 0.25,
  });

  // Physically based Schlick Fresnel + PMREM iridescent gold/crimson glass canopy
  // Explicitly transmission: 0 so Three.js executes zero transmissionRenderTarget second passes
  const canopyFresnelColor = new THREE.Color(
    isHero ? 0xffd478 : isAce ? 0xff2658 : 0xff6238,
  );
  const canopyF0 = isHero ? 0.08 : 0.11;
  const canopyBaseAlpha = isHero ? 0.34 : 0.40;
  const canopyEdgeAlpha = isHero ? 0.90 : 0.92;

  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0xffc85e : isAce ? 0xff1e4a : 0xff4e2c,
    roughness: 0.045,
    metalness: 0.14,
    transmission: 0,
    ior: 1.52,
    reflectivity: 1.0,
    iridescence: 1.0,
    iridescenceIOR: 1.48,
    iridescenceThicknessRange: [220, 680],
    clearcoat: 1.0,
    clearcoatRoughness: 0.025,
    envMapIntensity: isHero ? 2.45 : isAce ? 2.6 : 2.25,
    transparent: true,
    opacity: canopyBaseAlpha,
    depthWrite: false,
  });
  canopyMat.customProgramCacheKey = () => 'fighter-canopy-schlick-fresnel-v1';
  canopyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uCanopyFresnelColor = { value: canopyFresnelColor };
    shader.uniforms.uCanopyF0 = { value: canopyF0 };
    shader.uniforms.uCanopyBaseAlpha = { value: canopyBaseAlpha };
    shader.uniforms.uCanopyEdgeAlpha = { value: canopyEdgeAlpha };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CANOPY_FRESNEL_PARS}`)
      .replace('#include <opaque_fragment>', `${CANOPY_FRESNEL_FRAG}\n#include <opaque_fragment>`);
  };

  const glowMat = new THREE.MeshStandardMaterial({
    color: isHero ? 0x72f8dc : 0xff2848,
    emissive: isHero ? 0x4ae8c4 : 0xff183a,
    emissiveIntensity: isHero ? 1.15 : isAce ? 3.6 : 2.3,
    roughness: 0.18,
    metalness: 0.15,
  });

  const hotLinerMat = new THREE.MeshStandardMaterial({
    color: isHero ? 0x443228 : 0x381822,
    emissive: isHero ? 0xff7c2c : isAce ? 0xff1866 : 0xff3b1c,
    emissiveIntensity: 2.2,
    roughness: 0.45,
    metalness: 0.55,
    side: THREE.DoubleSide,
  });

  const mfdMat = new THREE.MeshStandardMaterial({
    color: isHero ? 0x183830 : 0x381218,
    emissive: isHero ? 0x26ffbe : 0xff2a48,
    emissiveIntensity: 2.4,
    roughness: 0.15,
    metalness: 0.1,
  });

  const hudGlassMat = new THREE.MeshBasicMaterial({
    color: isHero ? 0x44ffaa : 0xff3b58,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const helmetMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0xeef3fa : 0x16171f,
    roughness: 0.14,
    metalness: 0.72,
    clearcoat: 1.0,
  });

  const visorMat = new THREE.MeshPhysicalMaterial({
    color: isHero ? 0xffb833 : isAce ? 0xff2244 : 0xff6633,
    metalness: 0.96,
    roughness: 0.06,
    iridescence: 1.0,
    clearcoat: 1.0,
  });

  const burnerCoreMat = new THREE.MeshBasicMaterial({
    color: isHero ? 0x99f2ff : isAce ? 0xff4488 : 0xff6644,
  });

  const coreColor = isHero
    ? new THREE.Color(0xc8f4ff)
    : isAce
      ? new THREE.Color(0xff9eff)
      : new THREE.Color(0xffd2a8);
  const outerColor = isHero
    ? new THREE.Color(0xff741c)
    : isAce
      ? new THREE.Color(0xff1058)
      : new THREE.Color(0xff3314);

  const set: RoleMaterialSet = {
    hullMat,
    darkMat,
    intakeInnerMat: common.intakeInnerMat,
    fanBladeMat,
    ordnanceMat,
    canopyMat,
    glowMat,
    hotLinerMat,
    mfdMat,
    railMat: common.railMat,
    hudGlassMat,
    helmetMat,
    visorMat,
    burnerCoreMat,
    strobePortMat: common.strobePortMat,
    strobeStbdMat: common.strobeStbdMat,
    iridescenceRange,
    coreColor,
    outerColor,
  };
  roleMaterialCache[role] = set;
  return set;
}

/**
 * Builds an aeroelastic wing hull material sharing the cached 2K PBR texture set
 * and single compiled WebGL program (`fighter-aero-wing-v1`), while maintaining
 * independent per-aircraft flex and transonic buffet uniforms.
 */
function createAeroWingHullMaterial(
  role: FighterRole,
  roleMats: RoleMaterialSet,
  wingRootX: number,
  wingSpan: number,
): { material: THREE.MeshPhysicalMaterial; uniforms: WingAeroUniforms } {
  const texSet = createHullTextureSet(role);
  const isHero = role === 'hero';
  const isAce = role === 'ace';

  const uniforms: WingAeroUniforms = {
    uWingFlex: { value: 0 },
    uBuffetAmp: { value: 0 },
    uAeroTime: { value: 0 },
    uWingRootX: { value: wingRootX },
    uWingSpan: { value: wingSpan },
  };

  const material = new THREE.MeshPhysicalMaterial({
    map: texSet.map,
    normalMap: texSet.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: texSet.roughnessMap,
    roughness: 1.0,
    metalnessMap: texSet.metalnessMap,
    metalness: 1.0,
    aoMap: texSet.aoMap,
    aoMapIntensity: 0.72,
    emissiveMap: texSet.emissiveMap,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: isHero ? 0.58 : isAce ? 2.15 : 1.35,
    clearcoat: isAce ? 0.65 : isHero ? 0.42 : 0.28,
    clearcoatRoughness: 0.2,
    iridescence: isAce ? 0.35 : 0.14,
    iridescenceIOR: 1.42,
    iridescenceThicknessRange: roleMats.iridescenceRange,
  });

  attachAeroWingShaderHook(material, uniforms);

  return { material, uniforms };
}

// ---------------------------------------------------------------------------
// FUSELAGE & CANOPY LOFT PROFILES PER ROLE
// ---------------------------------------------------------------------------

function buildHeroFuselageGeometry(): THREE.BufferGeometry {
  const segs = 32;
  const stations: LoftStation[] = [
    // Needle radome tip (-Z forward)
    { z: -9.55, centerY: -0.02, points: createChinedSection({ halfWidth: 0.035, topHeight: 0.032, bottomDepth: 0.032, chineSharpness: 0.1, segments: segs }) },
    { z: -8.85, centerY: -0.01, points: createChinedSection({ halfWidth: 0.24, topHeight: 0.18, bottomDepth: 0.15, chineY: -0.02, chineSharpness: 0.35, segments: segs }) },
    { z: -7.75, centerY: 0.0, points: createChinedSection({ halfWidth: 0.56, topHeight: 0.34, bottomDepth: 0.26, chineY: -0.04, dorsalFullness: 0.52, bellyFlatness: 0.58, chineSharpness: 0.68, segments: segs }) },
    { z: -6.35, centerY: 0.02, points: createChinedSection({ halfWidth: 0.94, topHeight: 0.49, bottomDepth: 0.38, chineY: -0.04, dorsalFullness: 0.58, bellyFlatness: 0.74, chineSharpness: 0.85, segments: segs }) },
    // Forebody chine sweep ahead of canopy windscreen
    { z: -4.95, centerY: 0.04, points: createChinedSection({ halfWidth: 1.24, topHeight: 0.58, bottomDepth: 0.48, chineY: 0.02, dorsalFullness: 0.66, bellyFlatness: 0.82, chineSharpness: 0.92, segments: segs }) },
    // Recessed cockpit saddle flanked by flared LERX chines
    { z: -3.75, centerY: 0.04, points: createChinedSection({ halfWidth: 1.54, topHeight: 0.62, bottomDepth: 0.54, chineY: 0.06, dorsalFullness: 0.72, bellyFlatness: 0.86, chineSharpness: 0.95, dorsalValley: 0.14, segments: segs }) },
    { z: -2.45, centerY: 0.05, points: createChinedSection({ halfWidth: 1.82, topHeight: 0.76, bottomDepth: 0.58, chineY: 0.08, dorsalFullness: 0.68, bellyFlatness: 0.88, chineSharpness: 0.92, dorsalValley: 0.04, segments: segs }) },
    // Dorsal avionics spine & broad blended lifting-body mid-fuselage
    { z: -1.05, centerY: 0.06, points: createChinedSection({ halfWidth: 2.02, topHeight: 0.96, bottomDepth: 0.60, chineY: 0.06, dorsalFullness: 0.54, bellyFlatness: 0.88, chineSharpness: 0.86, segments: segs }) },
    { z: 0.65, centerY: 0.05, points: createChinedSection({ halfWidth: 2.04, topHeight: 0.94, bottomDepth: 0.60, chineY: 0.04, dorsalFullness: 0.58, bellyFlatness: 0.86, chineSharpness: 0.84, segments: segs }) },
    { z: 2.35, centerY: 0.03, points: createTwinNacelleSection({ halfWidth: 1.96, topHeight: 0.74, bottomDepth: 0.54, chineY: 0.02, nacelleX: 0.94, nacelleBump: 0.24, valleyDepth: 0.16, segments: segs }) },
    // Twin sculpted rear engine nacelles with recessed inter-nozzle beaver-tail valley
    { z: 4.15, centerY: 0.01, points: createTwinNacelleSection({ halfWidth: 1.86, topHeight: 0.56, bottomDepth: 0.44, chineY: 0.0, nacelleX: 0.94, nacelleBump: 0.34, valleyDepth: 0.28, segments: segs }) },
    { z: 5.45, centerY: -0.01, points: createTwinNacelleSection({ halfWidth: 1.66, topHeight: 0.44, bottomDepth: 0.36, chineY: -0.01, nacelleX: 0.94, nacelleBump: 0.34, valleyDepth: 0.34, segments: segs }) },
    { z: 5.92, centerY: -0.02, points: createTwinNacelleSection({ halfWidth: 1.48, topHeight: 0.38, bottomDepth: 0.32, chineY: -0.02, nacelleX: 0.92, nacelleBump: 0.30, valleyDepth: 0.32, segments: segs }) },
  ];

  return buildLoftedGeometry(stations, {
    subdivisionsPerSpan: 2,
    capFront: true,
    capBack: true,
    uScale: 1,
    vScale: 1,
    smoothSeamNormals: true,
  });
}

function buildStealthBanditFuselageGeometry(isAce: boolean): THREE.BufferGeometry {
  const segs = 32;
  const spineBoost = isAce ? 0.12 : 0.0;
  const stations: LoftStation[] = [
    // Razor-sharp stealth needle nose (-Z forward)
    { z: -10.25, centerY: -0.02, points: createChinedSection({ halfWidth: 0.03, topHeight: 0.026, bottomDepth: 0.024, chineSharpness: 0.15, segments: segs }) },
    { z: -9.35, centerY: -0.01, points: createChinedSection({ halfWidth: 0.25, topHeight: 0.15, bottomDepth: 0.12, chineY: -0.02, chineSharpness: 0.55, segments: segs }) },
    { z: -8.0, centerY: 0.0, points: createChinedSection({ halfWidth: 0.62, topHeight: 0.30, bottomDepth: 0.22, chineY: -0.04, dorsalFullness: 0.46, bellyFlatness: 0.72, chineSharpness: 0.88, segments: segs }) },
    { z: -6.3, centerY: 0.02, points: createChinedSection({ halfWidth: 1.06, topHeight: 0.44, bottomDepth: 0.34, chineY: -0.03, dorsalFullness: 0.52, bellyFlatness: 0.84, chineSharpness: 0.96, segments: segs }) },
    // Sharp faceted diamond chine deck at canard mount
    { z: -4.7, centerY: 0.04, points: createChinedSection({ halfWidth: 1.38, topHeight: 0.54, bottomDepth: 0.44, chineY: 0.02, dorsalFullness: 0.62, bellyFlatness: 0.90, chineSharpness: 0.98, segments: segs }) },
    { z: -3.4, centerY: 0.04, points: createChinedSection({ halfWidth: 1.66, topHeight: 0.58, bottomDepth: 0.48, chineY: 0.05, dorsalFullness: 0.66, bellyFlatness: 0.92, chineSharpness: 0.98, dorsalValley: 0.12, segments: segs }) },
    { z: -1.9, centerY: 0.05, points: createChinedSection({ halfWidth: 1.88, topHeight: 0.84 + spineBoost, bottomDepth: 0.52, chineY: 0.05, dorsalFullness: 0.48, bellyFlatness: 0.92, chineSharpness: 0.96, segments: segs }) },
    // Broad stealth lifting-body deck
    { z: 0.25, centerY: 0.04, points: createChinedSection({ halfWidth: 1.98, topHeight: 0.86 + spineBoost, bottomDepth: 0.54, chineY: 0.03, dorsalFullness: 0.52, bellyFlatness: 0.90, chineSharpness: 0.94, segments: segs }) },
    { z: 2.4, centerY: 0.02, points: createTwinNacelleSection({ halfWidth: 1.94, topHeight: 0.68 + spineBoost * 0.5, bottomDepth: 0.48, chineY: 0.0, nacelleX: 0.96, nacelleBump: 0.26, valleyDepth: 0.22, segments: segs }) },
    { z: 4.5, centerY: 0.0, points: createTwinNacelleSection({ halfWidth: 1.82, topHeight: 0.50, bottomDepth: 0.40, chineY: -0.02, nacelleX: 0.96, nacelleBump: 0.34, valleyDepth: 0.34, segments: segs }) },
    { z: 5.8, centerY: -0.01, points: createTwinNacelleSection({ halfWidth: 1.62, topHeight: 0.40, bottomDepth: 0.34, chineY: -0.02, nacelleX: 0.96, nacelleBump: 0.32, valleyDepth: 0.36, segments: segs }) },
    { z: 6.22, centerY: -0.02, points: createTwinNacelleSection({ halfWidth: 1.46, topHeight: 0.36, bottomDepth: 0.30, chineY: -0.02, nacelleX: 0.95, nacelleBump: 0.28, valleyDepth: 0.34, segments: segs }) },
  ];

  return buildLoftedGeometry(stations, {
    subdivisionsPerSpan: 2,
    capFront: true,
    capBack: true,
    uScale: 1,
    vScale: 1,
    smoothSeamNormals: true,
  });
}

function buildSculptedCanopyGeometry(isHero: boolean): THREE.BufferGeometry {
  const segs = 24;
  const zFront = isHero ? -4.85 : -4.95;
  const zBack = isHero ? -1.55 : -1.45;
  const len = zBack - zFront;

  const profile: { t: number; rx: number; ry: number; y: number }[] = [
    { t: 0.0, rx: 0.08, ry: 0.04, y: 0.54 },
    { t: 0.14, rx: 0.46, ry: 0.34, y: 0.62 },
    { t: 0.36, rx: 0.64, ry: 0.66, y: 0.72 },
    { t: 0.58, rx: 0.66, ry: 0.72, y: 0.74 },
    { t: 0.80, rx: 0.54, ry: 0.56, y: 0.72 },
    { t: 0.94, rx: 0.32, ry: 0.32, y: 0.68 },
    { t: 1.0, rx: 0.06, ry: 0.05, y: 0.64 },
  ];

  const stations: LoftStation[] = profile.map((p) => ({
    z: zFront + p.t * len,
    centerY: p.y,
    points: createSuperellipseSection({
      rx: p.rx,
      ry: p.ry,
      exp: isHero ? 2.15 : 2.55,
      topTaper: isHero ? 0.12 : 0.26,
      segments: segs,
    }),
  }));

  return buildLoftedGeometry(stations, {
    subdivisionsPerSpan: 2,
    capFront: true,
    capBack: true,
    smoothSeamNormals: true,
  });
}

// ---------------------------------------------------------------------------
// CONSOLIDATED ROLE GEOMETRY CACHE (ONE SET PER ROLE SHARED ACROSS WINGMEN)
// ---------------------------------------------------------------------------

interface RoleGeometrySet {
  staticHullGeo: THREE.BufferGeometry;
  staticDarkGeo: THREE.BufferGeometry;
  staticIntakeInnerGeo: THREE.BufferGeometry;
  staticGlowGeo: THREE.BufferGeometry;
  staticOrdnanceGeo: THREE.BufferGeometry | null;
  canopyGeo: THREE.BufferGeometry;
  leftWingGeo: THREE.BufferGeometry | null;
  rightWingGeo: THREE.BufferGeometry | null;
  mergedWingsGeo: THREE.BufferGeometry | null;
  heroLeftStripGeo: THREE.BufferGeometry | null;
  heroRightStripGeo: THREE.BufferGeometry | null;
  leftAileronGeo: THREE.BufferGeometry;
  rightAileronGeo: THREE.BufferGeometry;
  leftStabGeo: THREE.BufferGeometry;
  rightStabGeo: THREE.BufferGeometry;
  rudderGeo: THREE.BufferGeometry;
  leftCanardGeo: THREE.BufferGeometry | null;
  rightCanardGeo: THREE.BufferGeometry | null;
  leftCanardTrimGeo: THREE.BufferGeometry | null;
  rightCanardTrimGeo: THREE.BufferGeometry | null;
}

const roleGeometryCache: Partial<Record<FighterRole, RoleGeometrySet>> = {};

function getRoleGeometrySet(role: FighterRole): RoleGeometrySet {
  const cached = roleGeometryCache[role];
  if (cached) return cached;

  const parts = getSharedParts();
  const isHero = role === 'hero';
  const isAce = role === 'ace';

  const hullEntries: MergeGeometryEntry[] = [];
  const darkEntries: MergeGeometryEntry[] = [];
  const intakeInnerEntries: MergeGeometryEntry[] = [];
  const glowEntries: MergeGeometryEntry[] = [];
  const ordnanceEntries: MergeGeometryEntry[] = [];

  // 1. Fuselage loft
  hullEntries.push({
    geometry: isHero ? buildHeroFuselageGeometry() : buildStealthBanditFuselageGeometry(isAce),
    disposeSource: true,
  });

  // Nose pitot boom
  const noseTipZ = isHero ? -9.55 : -10.25;
  darkEntries.push({
    geometry: new THREE.CylinderGeometry(0.015, 0.042, 1.35, 10),
    position: [0, -0.02, noseTipZ - 0.65],
    rotation: [Math.PI / 2, 0, 0],
    disposeSource: true,
  });

  let chineSeamGeo: THREE.BoxGeometry | null = null;
  let dorsalTraceGeo: THREE.BoxGeometry | null = null;
  let aceBladeGeo: THREE.BoxGeometry | null = null;

  if (isHero) {
    // Starboard M61A2 Vulcan 20mm flush gun fairing
    darkEntries.push({
      geometry: new THREE.CylinderGeometry(0.11, 0.14, 1.75, 10),
      position: [0.84, -0.18, -5.45],
      rotation: [Math.PI / 2, 0, 0],
      disposeSource: true,
    });
  } else {
    // Glowing stealth dorsal & chine seam accents on WRAITH / CRIMSON-1
    chineSeamGeo = new THREE.BoxGeometry(0.055, 0.04, 6.2);
    dorsalTraceGeo = new THREE.BoxGeometry(0.045, 0.035, 5.4);
    for (const side of [-1, 1] as const) {
      glowEntries.push({
        geometry: chineSeamGeo,
        position: [side * 1.44, 0.08, -3.55],
        rotation: [0, side * 0.14, 0],
      });
      glowEntries.push({
        geometry: dorsalTraceGeo,
        position: [side * 0.42, 0.72 + (isAce ? 0.11 : 0), 0.75],
      });
    }

    if (isAce) {
      aceBladeGeo = new THREE.BoxGeometry(0.04, 0.48, 1.1);
      for (const side of [-1, 1] as const) {
        darkEntries.push({
          geometry: aceBladeGeo,
          position: [side * 0.28, 1.06, 0.6],
          rotation: [-0.35, 0, side * -0.18],
        });
      }
    }
  }

  // 2. Curved S-duct stealth intakes (outer cowl -> hull, inner throat -> intakeInner, splitter -> dark)
  const splitterGeo = new THREE.BoxGeometry(0.06, 0.72, 1.35);
  const throatAccentGeo = new THREE.BoxGeometry(
    isHero ? 0.62 : 0.74,
    isHero ? 0.045 : 0.085,
    0.05,
  );
  const lipGlowGeo = isHero ? null : new THREE.BoxGeometry(0.76, 0.055, 0.08);

  for (const side of [-1, 1] as const) {
    const intakeStations: SductIntakeStation[] = isHero
      ? [
          { z: -3.05, centerX: side * 1.56, centerY: -0.14, halfWidth: 0.56, halfHeight: 0.48, cantRad: -0.22, topSkewZ: -0.34, inboardSkewZ: -0.22 },
          { z: -1.75, centerX: side * 1.52, centerY: -0.12, halfWidth: 0.58, halfHeight: 0.50, cantRad: -0.18, topSkewZ: -0.10 },
          { z: 0.15, centerX: side * 1.38, centerY: -0.08, halfWidth: 0.58, halfHeight: 0.50, cantRad: -0.12 },
          { z: 2.35, centerX: side * 1.14, centerY: -0.04, halfWidth: 0.56, halfHeight: 0.48, cantRad: -0.06 },
          { z: 4.65, centerX: side * 0.96, centerY: -0.02, halfWidth: 0.52, halfHeight: 0.44, cantRad: 0.0 },
        ]
      : [
          { z: -2.85, centerX: side * 1.48, centerY: -0.16, halfWidth: 0.54, halfHeight: 0.42, cantRad: -0.32, topSkewZ: -0.42, inboardSkewZ: -0.28 },
          { z: -1.45, centerX: side * 1.44, centerY: -0.14, halfWidth: 0.55, halfHeight: 0.44, cantRad: -0.24, topSkewZ: -0.12 },
          { z: 0.55, centerX: side * 1.28, centerY: -0.08, halfWidth: 0.55, halfHeight: 0.45, cantRad: -0.14 },
          { z: 2.85, centerX: side * 1.08, centerY: -0.04, halfWidth: 0.53, halfHeight: 0.43, cantRad: -0.06 },
          { z: 4.95, centerX: side * 0.96, centerY: -0.02, halfWidth: 0.48, halfHeight: 0.40, cantRad: 0.0 },
        ];

    const { outer, inner } = buildSductIntakeGeometries({
      side,
      stations: intakeStations,
      wallThickness: 0.075,
      segments: 24,
      ductDepthFraction: 0.58,
    });
    hullEntries.push({ geometry: outer, disposeSource: true });
    intakeInnerEntries.push({ geometry: inner, disposeSource: true });

    darkEntries.push({
      geometry: splitterGeo,
      position: [side * 1.04, -0.12, -2.55],
      rotation: [0, 0, side * -0.18],
    });

    glowEntries.push({
      geometry: throatAccentGeo,
      position: [
        side * (isHero ? 1.54 : 1.46),
        isHero ? -0.44 : -0.42,
        isHero ? -2.68 : -2.52,
      ],
      rotation: [0, 0, side * (isHero ? -0.2 : -0.3)],
    });

    if (lipGlowGeo) {
      glowEntries.push({
        geometry: lipGlowGeo,
        position: [side * 1.48, 0.16, -2.92],
        rotation: [0, 0, side * -0.32],
      });
    }
  }

  // 3. Static dark cockpit structure consolidated into staticDarkGeo
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.98, 0.42, 2.85),
    position: [0, 0.48, -3.35],
    disposeSource: true,
  });
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.80, 0.14, 0.62),
    position: [0, 0.77, -4.16],
    rotation: [0.22, 0, 0],
    disposeSource: true,
  });

  const bezelGeo = new THREE.BoxGeometry(0.23, 0.19, 0.04);
  const mfdOffsets: readonly [number, number, number, number][] = [
    [-0.23, 0.75, -3.98, 0.18],
    [0.0, 0.73, -4.00, 0.0],
    [0.23, 0.75, -3.98, -0.18],
  ];
  for (let i = 0; i < mfdOffsets.length; i++) {
    const [mx, my, mz, ry] = mfdOffsets[i];
    darkEntries.push({
      geometry: bezelGeo,
      position: [mx, my, mz - 0.025],
      rotation: [-0.32, ry, 0],
    });
  }

  const hudPostGeo = new THREE.BoxGeometry(0.026, 0.26, 0.03);
  for (const side of [-1, 1] as const) {
    darkEntries.push({
      geometry: hudPostGeo,
      position: [side * 0.20, 0.94, -3.98],
      rotation: [-0.38, 0, 0],
    });
  }
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.43, 0.024, 0.03),
    position: [0, 1.06, -3.93],
    disposeSource: true,
  });
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.50, 0.72, 0.18),
    position: [0, 0.86, -2.66],
    rotation: [-0.24, 0, 0],
    disposeSource: true,
  });
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.34, 0.22, 0.20),
    position: [0, 1.24, -2.58],
    rotation: [-0.18, 0, 0],
    disposeSource: true,
  });
  darkEntries.push({
    geometry: new THREE.BoxGeometry(0.46, 0.26, 0.28),
    position: [0, 0.76, -3.02],
    disposeSource: true,
  });
  darkEntries.push({
    geometry: new THREE.TorusGeometry(0.62, 0.036, 8, 18, Math.PI),
    position: [0, 0.68, -3.76],
    rotation: [0.28, 0, 0],
    scale: [1.02, 1.12, 1.0],
    disposeSource: true,
  });

  // 4. Fixed wing-glove strakes (LERX) consolidated into staticHullGeo
  for (const side of [-1, 1] as const) {
    const lerxGeo = buildAirfoilWingGeometry({
      side,
      chordSegments: 8,
      bevelFactor: 0.75,
      stations: [
        { span: 0.0, chord: 4.8, sweepZ: -4.65, dihedralY: 0.04, thicknessRatio: 0.085 },
        { span: 0.72, chord: 3.1, sweepZ: -2.4, dihedralY: 0.05, thicknessRatio: 0.07 },
        { span: 1.32, chord: 1.55, sweepZ: -0.95, dihedralY: 0.06, thicknessRatio: 0.055 },
      ],
    });
    hullEntries.push({
      geometry: lerxGeo,
      position: [side * 0.92, 0.08, 0.0],
      disposeSource: true,
    });
  }

  // 5. Fixed canted vertical stabilisers / V-tails (with trailing-edge cut-out for articulated rudders)
  const finLightGeo = new THREE.BoxGeometry(0.06, 0.38, 0.14);
  const vStrakeGeo = isHero ? new THREE.BoxGeometry(0.06, 0.44, 2.25) : null;
  for (const side of [-1, 1] as const) {
    const finGeo = buildAirfoilWingGeometry({
      side: 1,
      chordSegments: 10,
      bevelFactor: 0.64,
      stations: isHero
        ? [
            { span: 0.0, chord: 2.40, sweepZ: -0.25, dihedralY: 0, thicknessRatio: 0.062, camber: 0 },
            { span: 1.45, chord: 1.62, sweepZ: 0.78, dihedralY: 0, thicknessRatio: 0.052, camber: 0 },
            { span: 2.75, chord: 0.90, sweepZ: 1.72, dihedralY: 0, thicknessRatio: 0.044, camber: 0 },
          ]
        : [
            { span: 0.0, chord: 2.65, sweepZ: -0.35, dihedralY: 0, thicknessRatio: 0.058, camber: 0 },
            { span: 1.65, chord: 1.58, sweepZ: 0.95, dihedralY: 0, thicknessRatio: 0.048, camber: 0 },
            { span: 3.15, chord: 0.62, sweepZ: 2.12, dihedralY: 0, thicknessRatio: 0.042, camber: 0 },
          ],
    });
    finGeo.rotateZ(Math.PI / 2); // Span +X -> +Y
    hullEntries.push({
      geometry: finGeo,
      position: [side * (isHero ? 1.44 : 1.38), 0.38, isHero ? 2.85 : 3.05],
      rotation: [0, 0, side * (isHero ? -0.34 : -0.64)],
      disposeSource: true,
    });

    glowEntries.push({
      geometry: finLightGeo,
      position: [
        side * (isHero ? 2.26 : 2.98),
        isHero ? 2.72 : 2.52,
        isHero ? 4.92 : 5.38,
      ],
      rotation: [0, 0, side * (isHero ? -0.34 : -0.64)],
    });

    if (vStrakeGeo) {
      darkEntries.push({
        geometry: vStrakeGeo,
        position: [side * 1.34, -0.52, 3.85],
        rotation: [0, 0, side * 0.28],
      });
    }
  }

  // 6. Fixed machined titanium nozzle shroud collars consolidated into staticDarkGeo
  const nozzleX = isHero ? 0.94 : 0.96;
  const nozzleZ = isHero ? 5.82 : 6.12;
  const collarGeo = new THREE.CylinderGeometry(0.68, 0.72, 0.48, 20, 1, false);
  for (const side of [-1, 1] as const) {
    darkEntries.push({
      geometry: collarGeo,
      position: [side * nozzleX, -0.02, nozzleZ + 0.16],
      rotation: [Math.PI / 2, 0, 0],
    });
  }

  // 7. Non-hero (bandit/ace) fixed-sweep underwing pylons, AMRAAMs & wing root glow strips
  if (!isHero) {
    const stripGeo = new THREE.BoxGeometry(2.85, 0.032, 0.09);
    for (const side of [-1, 1] as const) {
      // Underwing pylon + AMRAAM at wing-local (side * 2.15, -0.04, -0.65) -> body (side * 3.83, 0.06, -1.00)
      darkEntries.push({
        geometry: parts.pylonAmraamDarkGeo,
        position: [side * 3.83, 0.06, -1.00],
      });
      ordnanceEntries.push({
        geometry: parts.amraamBodyGeo,
        position: [side * 3.83, 0.06, -1.00],
      });
      glowEntries.push({
        geometry: stripGeo,
        position: [side * 3.83, 0.195, -1.17],
        rotation: [0, side * 0.36, 0],
      });
    }
    stripGeo.dispose();
  }

  const staticHullGeo = mergeSubGeometries(hullEntries);
  const staticDarkGeo = mergeSubGeometries(darkEntries);
  const staticIntakeInnerGeo = mergeSubGeometries(intakeInnerEntries);
  const staticGlowGeo = mergeSubGeometries(glowEntries);
  const staticOrdnanceGeo = ordnanceEntries.length > 0 ? mergeSubGeometries(ordnanceEntries) : null;

  // Dispose temporary reusable primitive geometries used in merge batches
  if (chineSeamGeo) chineSeamGeo.dispose();
  if (dorsalTraceGeo) dorsalTraceGeo.dispose();
  if (aceBladeGeo) aceBladeGeo.dispose();
  splitterGeo.dispose();
  throatAccentGeo.dispose();
  if (lipGlowGeo) lipGlowGeo.dispose();
  bezelGeo.dispose();
  hudPostGeo.dispose();
  finLightGeo.dispose();
  if (vStrakeGeo) vStrakeGeo.dispose();
  collarGeo.dispose();

  // 8. Main aeroelastic wings (Hero: separate sweepable port/starboard; Bandit/Ace: merged single mesh)
  const buildWingGeo = (side: -1 | 1): THREE.BufferGeometry =>
    isHero
      ? buildAirfoilWingGeometry({
          side,
          chordSegments: 14,
          bevelFactor: 0.52,
          uScale: 1,
          vScale: 1,
          stations: [
            // Variable-sweep supersonic F-14/F-22 hybrid wing
            { span: 0.0, chord: 4.15, sweepZ: -1.55, dihedralY: 0.0, thicknessRatio: 0.072, camber: 0.012 },
            { span: 1.9, chord: 3.35, sweepZ: -0.35, dihedralY: -0.02, thicknessRatio: 0.062, camber: 0.010 },
            { span: 4.2, chord: 2.35, sweepZ: 1.15, dihedralY: -0.06, thicknessRatio: 0.052, camber: 0.008, twistRad: -0.02 },
            { span: 6.32, chord: 1.32, sweepZ: 2.48, dihedralY: -0.10, thicknessRatio: 0.044, camber: 0.005, twistRad: -0.04 },
          ],
        })
      : buildAirfoilWingGeometry({
          side,
          chordSegments: 14,
          bevelFactor: 0.68,
          uScale: 1,
          vScale: 1,
          stations: [
            // Menacing Su-47 forward-swept stealth wing
            { span: 0.0, chord: 4.05, sweepZ: -0.85, dihedralY: 0.0, thicknessRatio: 0.068, camber: 0.010 },
            { span: 1.85, chord: 2.95, sweepZ: -1.62, dihedralY: 0.04, thicknessRatio: 0.058, camber: 0.008 },
            { span: 4.1, chord: 2.02, sweepZ: -2.42, dihedralY: 0.08, thicknessRatio: 0.048, camber: 0.006, twistRad: 0.025 },
            { span: 6.12, chord: 1.18, sweepZ: -2.98, dihedralY: 0.12, thicknessRatio: 0.042, camber: 0.004, twistRad: 0.04 },
          ],
        });

  let leftWingGeo: THREE.BufferGeometry | null = null;
  let rightWingGeo: THREE.BufferGeometry | null = null;
  let mergedWingsGeo: THREE.BufferGeometry | null = null;
  let heroLeftStripGeo: THREE.BufferGeometry | null = null;
  let heroRightStripGeo: THREE.BufferGeometry | null = null;

  if (isHero) {
    leftWingGeo = buildWingGeo(-1);
    rightWingGeo = buildWingGeo(1);

    const buildHeroStrip = (side: -1 | 1): THREE.BufferGeometry => {
      const g = new THREE.BoxGeometry(2.15, 0.032, 0.055);
      g.rotateY(side * -0.54);
      g.translate(side * 2.15, 0.095, 1.15);
      g.computeBoundingSphere();
      return g;
    };
    heroLeftStripGeo = buildHeroStrip(-1);
    heroRightStripGeo = buildHeroStrip(1);
  } else {
    mergedWingsGeo = mergeSubGeometries([
      { geometry: buildWingGeo(-1), position: [-1.68, 0.10, -0.35], disposeSource: true },
      { geometry: buildWingGeo(1), position: [1.68, 0.10, -0.35], disposeSource: true },
    ]);
  }

  // 9. Articulated control surface geometries (ailerons, stabilators, twin rudders, stealth canards)
  const buildAileron = (side: -1 | 1): THREE.BufferGeometry =>
    buildAirfoilWingGeometry({
      side,
      chordSegments: 6,
      bevelFactor: 0.68,
      stations: [
        { span: -1.18, chord: 0.44, sweepZ: 0.0, dihedralY: 0, thicknessRatio: 0.095, camber: 0 },
        { span: 1.18, chord: 0.38, sweepZ: 0.02, dihedralY: 0, thicknessRatio: 0.085, camber: 0 },
      ],
    });
  const leftAileronGeo = buildAileron(-1);
  const rightAileronGeo = buildAileron(1);

  const buildStab = (side: -1 | 1): THREE.BufferGeometry =>
    isHero
      ? buildAirfoilWingGeometry({
          side,
          chordSegments: 10,
          bevelFactor: 0.62,
          stations: [
            { span: 0.0, chord: 2.25, sweepZ: -0.95, dihedralY: 0, thicknessRatio: 0.06, camber: 0 },
            { span: 1.75, chord: 1.52, sweepZ: 0.05, dihedralY: -0.04, thicknessRatio: 0.048, camber: 0 },
            { span: 3.25, chord: 0.84, sweepZ: 0.92, dihedralY: -0.08, thicknessRatio: 0.04, camber: 0 },
          ],
        })
      : buildAirfoilWingGeometry({
          side,
          chordSegments: 8,
          bevelFactor: 0.72,
          stations: [
            { span: 0.0, chord: 1.85, sweepZ: -0.78, dihedralY: 0, thicknessRatio: 0.056, camber: 0 },
            { span: 2.15, chord: 0.78, sweepZ: 0.42, dihedralY: -0.14, thicknessRatio: 0.04, camber: 0 },
          ],
        });
  const leftStabGeo = buildStab(-1);
  const rightStabGeo = buildStab(1);

  // Articulated bevelled airfoil rudder hinged along the vertical fin / V-tail trailing edge
  const rudderGeo = buildAirfoilWingGeometry({
    side: 1,
    chordSegments: 6,
    bevelFactor: 0.68,
    stations: isHero
      ? [
          { span: 0.14, chord: 0.62, sweepZ: -0.04, dihedralY: 0, thicknessRatio: 0.095, camber: 0 },
          { span: 2.42, chord: 0.36, sweepZ: -0.02, dihedralY: 0, thicknessRatio: 0.085, camber: 0 },
        ]
      : [
          { span: 0.16, chord: 0.64, sweepZ: -0.04, dihedralY: 0, thicknessRatio: 0.090, camber: 0 },
          { span: 2.84, chord: 0.36, sweepZ: -0.02, dihedralY: 0, thicknessRatio: 0.080, camber: 0 },
        ],
  });
  rudderGeo.rotateZ(Math.PI / 2); // Span +X -> +Y (hinge along local Y, chord along +Z)

  let leftCanardGeo: THREE.BufferGeometry | null = null;
  let rightCanardGeo: THREE.BufferGeometry | null = null;
  let leftCanardTrimGeo: THREE.BufferGeometry | null = null;
  let rightCanardTrimGeo: THREE.BufferGeometry | null = null;

  if (!isHero) {
    const buildCanard = (side: -1 | 1): THREE.BufferGeometry =>
      buildAirfoilWingGeometry({
        side,
        chordSegments: 10,
        bevelFactor: 0.72,
        stations: [
          { span: 0.0, chord: 1.52, sweepZ: -0.62, dihedralY: 0.0, thicknessRatio: 0.068, camber: 0.004 },
          { span: 1.2, chord: 1.04, sweepZ: -0.04, dihedralY: 0.05, thicknessRatio: 0.055, camber: 0.002 },
          { span: 2.25, chord: 0.56, sweepZ: 0.58, dihedralY: 0.10, thicknessRatio: 0.045, camber: 0.0 },
        ],
      });
    leftCanardGeo = buildCanard(-1);
    rightCanardGeo = buildCanard(1);

    if (isAce) {
      const buildTrim = (side: -1 | 1): THREE.BufferGeometry => {
        const g = new THREE.BoxGeometry(1.4, 0.032, 0.06);
        g.rotateY(side * -0.46);
        g.translate(side * 0.95, 0.06, 0.04);
        g.computeBoundingSphere();
        return g;
      };
      leftCanardTrimGeo = buildTrim(-1);
      rightCanardTrimGeo = buildTrim(1);
    }
  }

  const canopyGeo = buildSculptedCanopyGeometry(isHero);

  const set: RoleGeometrySet = {
    staticHullGeo,
    staticDarkGeo,
    staticIntakeInnerGeo,
    staticGlowGeo,
    staticOrdnanceGeo,
    canopyGeo,
    leftWingGeo,
    rightWingGeo,
    mergedWingsGeo,
    heroLeftStripGeo,
    heroRightStripGeo,
    leftAileronGeo,
    rightAileronGeo,
    leftStabGeo,
    rightStabGeo,
    rudderGeo,
    leftCanardGeo,
    rightCanardGeo,
    leftCanardTrimGeo,
    rightCanardTrimGeo,
  };
  roleGeometryCache[role] = set;
  return set;
}

// ---------------------------------------------------------------------------
// FIGHTER JET CLASS
// ---------------------------------------------------------------------------

export class FighterJet {
  public readonly id: string;
  public readonly callsign: string;
  public readonly role: FighterRole;
  public readonly group: THREE.Group;
  public readonly cockpitAnchor: THREE.Object3D;
  public readonly chaseAnchor: THREE.Object3D;
  public readonly gunMuzzle: THREE.Object3D;
  public readonly wingtipLeft: THREE.Object3D;
  public readonly wingtipRight: THREE.Object3D;

  public alive = true;
  public health = 1.0;
  public velocity = new THREE.Vector3(0, 0, -180);
  public speed = 180;
  public gForce = 1.0;
  public throttle = 1.0;
  public vaporIntensity = 0.0;
  public lexIntensity = 0.0;
  public rollRate = 0.0;
  public pitchRate = 0.0;
  public yawRate = 0.0;

  private readonly roleMats: RoleMaterialSet;
  private readonly hullMat: THREE.MeshPhysicalMaterial;
  private readonly wingHullMat: THREE.MeshPhysicalMaterial;
  private readonly wingAeroUniforms: WingAeroUniforms;
  private readonly darkMat: THREE.MeshPhysicalMaterial;
  private readonly canopyMat: THREE.MeshPhysicalMaterial;
  private readonly glowMat: THREE.MeshStandardMaterial;
  private readonly hotLinerMat: THREE.MeshStandardMaterial;

  private readonly leftWingPivot: THREE.Group | null = null;
  private readonly rightWingPivot: THREE.Group | null = null;
  private readonly leftTipFlexGroup: THREE.Group;
  private readonly rightTipFlexGroup: THREE.Group;
  private readonly leftTipBaseY: number;
  private readonly rightTipBaseY: number;
  private readonly leftAileronPivot: THREE.Group;
  private readonly rightAileronPivot: THREE.Group;
  private readonly aileronBaseY: number;
  private readonly leftStabPivot: THREE.Group;
  private readonly rightStabPivot: THREE.Group;
  private readonly leftRudderPivot: THREE.Group;
  private readonly rightRudderPivot: THREE.Group;
  private readonly leftCanardPivot: THREE.Group | null = null;
  private readonly rightCanardPivot: THREE.Group | null = null;
  private readonly counterPylonPivots: THREE.Group[] = [];
  private readonly counterPylonSigns: number[] = [];
  private readonly counterPylonBaseY: number[] = [];
  private readonly counterPylonBendFactor: number[] = [];
  private readonly fanRotors: THREE.Group[] = [];
  private readonly nozzleGimbalPivots: THREE.Group[] = [];
  private readonly nozzlePetalRings: THREE.Mesh[] = [];
  private readonly afterburnerMat: THREE.ShaderMaterial;
  private readonly afterburnerMeshes: THREE.Mesh[] = [];
  private readonly afterburnerLight: THREE.PointLight;
  private readonly vaporMat: THREE.ShaderMaterial;
  private readonly vaporMesh: THREE.Mesh;
  private readonly lexMat: THREE.ShaderMaterial;
  private readonly lexMesh: THREE.Mesh;
  private readonly strobeMeshes: THREE.Mesh[] = [];
  private readonly lodDetailObjects: THREE.Object3D[] = [];
  private readonly exteriorCockpitObjects: THREE.Object3D[] = [];
  private readonly cockpitInteriorGroup: THREE.Group | null = null;
  private readonly cockpitCanopyMat: THREE.ShaderMaterial | null = null;
  private readonly cockpitHudMat: THREE.ShaderMaterial | null = null;
  private readonly cockpitMfdMat: THREE.ShaderMaterial | null = null;
  private readonly cockpitAnnMat: THREE.ShaderMaterial | null = null;

  // Pre-allocated state & scratch objects (zero per-frame heap allocations)
  private readonly wingSpan: number;
  private aeroFlex = 0;
  private fanPhase = 0;
  private lastVisualTime = -1;
  private hasPrevPose = false;
  private lodNear = true;
  private lexOverride: number | null = null;
  private cockpitViewActive = false;
  private cockpitViewOverride: boolean | null = null;
  private readonly _cockpitWorldPos = new THREE.Vector3();
  private readonly prevPos = new THREE.Vector3();
  private readonly prevVel = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly _accel = new THREE.Vector3();
  private readonly _lookTarget = new THREE.Vector3();
  private readonly _upAxis = new THREE.Vector3(0, 1, 0);
  private readonly _rollAxis = new THREE.Vector3(0, 0, -1);
  private readonly _pitchAxis = new THREE.Vector3(1, 0, 0);
  private readonly _lookMat = new THREE.Matrix4();
  private readonly _poseQ = new THREE.Quaternion();
  private readonly _rollQ = new THREE.Quaternion();
  private readonly _pitchQ = new THREE.Quaternion();
  private readonly _deltaQ = new THREE.Quaternion();

  constructor(id: string, callsign: string, role: FighterRole) {
    this.id = id;
    this.callsign = callsign;
    this.role = role;
    this.group = new THREE.Group();
    this.group.name = `Fighter_${id}`;

    const isHero = role === 'hero';
    const isAce = role === 'ace';
    const parts = getSharedParts();
    const roleMats = getRoleMaterialSet(role);
    const roleGeos = getRoleGeometrySet(role);

    this.roleMats = roleMats;
    this.hullMat = roleMats.hullMat;
    this.darkMat = roleMats.darkMat;
    this.canopyMat = roleMats.canopyMat;
    this.glowMat = roleMats.glowMat;
    // Per-aircraft hot liner clone avoids shared-material throttle contention across wingmen
    // while sharing the exact same compiled MeshStandardMaterial WebGL program
    this.hotLinerMat = roleMats.hotLinerMat.clone();
    this.wingSpan = isHero ? 6.32 : 6.12;

    const wingAero = createAeroWingHullMaterial(
      role,
      roleMats,
      isHero ? 0.0 : 1.68,
      this.wingSpan,
    );
    this.wingHullMat = wingAero.material;
    this.wingAeroUniforms = wingAero.uniforms;

    const scale = isAce ? 1.28 : 1.0;
    this.group.scale.setScalar(scale);

    const body = new THREE.Group();
    this.group.add(body);

    // ------------------------------------------------------------------
    // 1. CONSOLIDATED STATIC HULL, INTAKES, COCKPIT, FINS & ACCENTS
    // ------------------------------------------------------------------
    const staticHullMesh = new THREE.Mesh(roleGeos.staticHullGeo, this.hullMat);
    body.add(staticHullMesh);
    body.add(new THREE.Mesh(roleGeos.staticDarkGeo, this.darkMat));

    const intakeInnerMesh = new THREE.Mesh(roleGeos.staticIntakeInnerGeo, roleMats.intakeInnerMat);
    body.add(intakeInnerMesh);
    this.lodDetailObjects.push(intakeInnerMesh);

    body.add(new THREE.Mesh(roleGeos.staticGlowGeo, this.glowMat));
    if (roleGeos.staticOrdnanceGeo) {
      const staticOrdnanceMesh = new THREE.Mesh(roleGeos.staticOrdnanceGeo, roleMats.ordnanceMat);
      body.add(staticOrdnanceMesh);
      this.lodDetailObjects.push(staticOrdnanceMesh);
    }

    // Consolidated backlit cockpit interior & Schlick Fresnel PMREM canopy
    const extMfdMesh = new THREE.Mesh(parts.mfdScreensGeo, roleMats.mfdMat);
    const extSeatRailsMesh = new THREE.Mesh(parts.seatRailsGeo, roleMats.railMat);
    const extHudGlassMesh = new THREE.Mesh(parts.hudGlassGeo, roleMats.hudGlassMat);
    const extHelmetMesh = new THREE.Mesh(parts.helmetGeo, roleMats.helmetMat);
    const extVisorMesh = new THREE.Mesh(parts.visorGeo, roleMats.visorMat);
    const extCanopyMesh = new THREE.Mesh(roleGeos.canopyGeo, this.canopyMat);
    body.add(
      extMfdMesh,
      extSeatRailsMesh,
      extHudGlassMesh,
      extHelmetMesh,
      extVisorMesh,
      extCanopyMesh,
    );
    this.exteriorCockpitObjects.push(
      extMfdMesh,
      extSeatRailsMesh,
      extHudGlassMesh,
      extHelmetMesh,
      extVisorMesh,
      extCanopyMesh,
    );
    this.lodDetailObjects.push(
      extMfdMesh,
      extSeatRailsMesh,
      extHudGlassMesh,
      extHelmetMesh,
      extVisorMesh,
      extCanopyMesh,
    );

    // ------------------------------------------------------------------
    // 2. SPINNING 16-BLADE 3D TITANIUM COMPRESSOR FANS (MERGED BLADES)
    // ------------------------------------------------------------------
    for (const side of [-1, 1] as const) {
      const fanRotor = new THREE.Group();
      fanRotor.position.set(
        side * (isHero ? 1.52 : 1.44),
        isHero ? -0.12 : -0.14,
        isHero ? -2.02 : -1.85,
      );
      fanRotor.scale.setScalar(isHero ? 0.86 : 0.74);
      fanRotor.add(new THREE.Mesh(parts.fanBladesGeo, roleMats.fanBladeMat));
      fanRotor.add(new THREE.Mesh(parts.spinnerGeo, this.darkMat));
      body.add(fanRotor);
      this.fanRotors.push(fanRotor);
      this.lodDetailObjects.push(fanRotor);
    }

    // ------------------------------------------------------------------
    // 3. AEROELASTIC MAIN WINGS, ARTICULATED AILERONS & ORDNANCE
    // ------------------------------------------------------------------
    const buildWingtipMount = (
      side: -1 | 1,
      parent: THREE.Group,
      tipX: number,
      tipY: number,
      tipZ: number,
    ): { tipFlexGroup: THREE.Group; tipAnchor: THREE.Object3D } => {
      const tipFlexGroup = new THREE.Group();
      tipFlexGroup.position.set(tipX, tipY, tipZ);

      tipFlexGroup.add(
        new THREE.Mesh(
          side < 0 ? parts.sidewinderDarkLeftGeo : parts.sidewinderDarkRightGeo,
          this.darkMat,
        ),
      );
      tipFlexGroup.add(
        new THREE.Mesh(
          side < 0 ? parts.sidewinderBodyLeftGeo : parts.sidewinderBodyRightGeo,
          roleMats.ordnanceMat,
        ),
      );

      const strobe = new THREE.Mesh(
        parts.strobeGeo,
        side < 0 ? roleMats.strobePortMat : roleMats.strobeStbdMat,
      );
      strobe.position.set(0, 0.08, 0.62);
      tipFlexGroup.add(strobe);
      this.strobeMeshes.push(strobe);

      const tipAnchor = new THREE.Object3D();
      tipAnchor.position.set(side * 0.12, 0, 0.85);
      tipFlexGroup.add(tipAnchor);

      parent.add(tipFlexGroup);
      this.lodDetailObjects.push(tipFlexGroup);
      return { tipFlexGroup, tipAnchor };
    };

    if (isHero) {
      this.leftWingPivot = new THREE.Group();
      this.rightWingPivot = new THREE.Group();
      this.leftWingPivot.position.set(-1.68, 0.10, -0.35);
      this.rightWingPivot.position.set(1.68, 0.10, -0.35);
      body.add(this.leftWingPivot, this.rightWingPivot);

      this.aileronBaseY = -0.04;
      this.leftTipBaseY = -0.10;
      this.rightTipBaseY = -0.10;

      const buildHeroWingSide = (
        side: -1 | 1,
        wingPivot: THREE.Group,
        wingGeo: THREE.BufferGeometry,
        stripGeo: THREE.BufferGeometry,
        aileronGeo: THREE.BufferGeometry,
      ) => {
        wingPivot.add(new THREE.Mesh(wingGeo, this.wingHullMat));
        const stripMesh = new THREE.Mesh(stripGeo, this.glowMat);
        wingPivot.add(stripMesh);
        this.lodDetailObjects.push(stripMesh);

        const aileronPivot = new THREE.Group();
        aileronPivot.rotation.order = 'YXZ';
        aileronPivot.position.set(side * 2.85, this.aileronBaseY, 2.94);
        aileronPivot.rotation.y = side * -0.188;
        aileronPivot.add(new THREE.Mesh(aileronGeo, this.hullMat));
        wingPivot.add(aileronPivot);
        this.lodDetailObjects.push(aileronPivot);

        const pylonStations: readonly [number, number, number][] = [
          [1.65, -0.08, 0.65],
          [3.45, -0.10, 1.75],
        ];
        for (let p = 0; p < pylonStations.length; p++) {
          const [px, py, pz] = pylonStations[p];
          const pylonPivot = new THREE.Group();
          pylonPivot.position.set(side * px, py, pz);
          pylonPivot.add(new THREE.Mesh(parts.pylonAmraamDarkGeo, this.darkMat));
          pylonPivot.add(new THREE.Mesh(parts.amraamBodyGeo, roleMats.ordnanceMat));
          wingPivot.add(pylonPivot);
          this.lodDetailObjects.push(pylonPivot);

          const sFrac = THREE.MathUtils.clamp(px / this.wingSpan, 0, 1);
          this.counterPylonPivots.push(pylonPivot);
          this.counterPylonSigns.push(side);
          this.counterPylonBaseY.push(py);
          this.counterPylonBendFactor.push(sFrac * sFrac * (1.25 - 0.25 * sFrac));
        }

        const tip = buildWingtipMount(side, wingPivot, side * 6.36, -0.10, 2.95);
        return { aileronPivot, ...tip };
      };

      const leftHero = buildHeroWingSide(
        -1,
        this.leftWingPivot,
        roleGeos.leftWingGeo!,
        roleGeos.heroLeftStripGeo!,
        roleGeos.leftAileronGeo,
      );
      const rightHero = buildHeroWingSide(
        1,
        this.rightWingPivot,
        roleGeos.rightWingGeo!,
        roleGeos.heroRightStripGeo!,
        roleGeos.rightAileronGeo,
      );
      this.leftAileronPivot = leftHero.aileronPivot;
      this.rightAileronPivot = rightHero.aileronPivot;
      this.leftTipFlexGroup = leftHero.tipFlexGroup;
      this.rightTipFlexGroup = rightHero.tipFlexGroup;
      this.wingtipLeft = leftHero.tipAnchor;
      this.wingtipRight = rightHero.tipAnchor;
    } else {
      // Bandit / Ace: both forward-swept wings consolidated into 1 single aeroelastic mesh
      body.add(new THREE.Mesh(roleGeos.mergedWingsGeo!, this.wingHullMat));

      this.aileronBaseY = 0.16;
      this.leftTipBaseY = 0.22;
      this.rightTipBaseY = 0.22;

      const buildBanditAileron = (side: -1 | 1, geo: THREE.BufferGeometry): THREE.Group => {
        const pivot = new THREE.Group();
        pivot.rotation.order = 'YXZ';
        pivot.position.set(side * 4.63, this.aileronBaseY, 0.01);
        pivot.rotation.y = side * 0.655;
        pivot.add(new THREE.Mesh(geo, this.hullMat));
        body.add(pivot);
        this.lodDetailObjects.push(pivot);
        return pivot;
      };
      this.leftAileronPivot = buildBanditAileron(-1, roleGeos.leftAileronGeo);
      this.rightAileronPivot = buildBanditAileron(1, roleGeos.rightAileronGeo);

      const leftTip = buildWingtipMount(-1, body, -7.84, this.leftTipBaseY, -2.70);
      const rightTip = buildWingtipMount(1, body, 7.84, this.rightTipBaseY, -2.70);
      this.leftTipFlexGroup = leftTip.tipFlexGroup;
      this.rightTipFlexGroup = rightTip.tipFlexGroup;
      this.wingtipLeft = leftTip.tipAnchor;
      this.wingtipRight = rightTip.tipAnchor;
    }

    // ------------------------------------------------------------------
    // 4. ARTICULATED FORWARD STEALTH CANARDS (WRAITH & CRIMSON-1)
    // ------------------------------------------------------------------
    if (!isHero) {
      for (const side of [-1, 1] as const) {
        const canardPivot = new THREE.Group();
        canardPivot.position.set(side * 1.18, 0.14, -4.55);
        canardPivot.add(
          new THREE.Mesh(
            side < 0 ? roleGeos.leftCanardGeo! : roleGeos.rightCanardGeo!,
            this.hullMat,
          ),
        );
        if (isAce) {
          canardPivot.add(
            new THREE.Mesh(
              side < 0 ? roleGeos.leftCanardTrimGeo! : roleGeos.rightCanardTrimGeo!,
              this.glowMat,
            ),
          );
        }
        body.add(canardPivot);
        this.lodDetailObjects.push(canardPivot);
        if (side < 0) this.leftCanardPivot = canardPivot;
        else this.rightCanardPivot = canardPivot;
      }
    }

    // ------------------------------------------------------------------
    // 5. ARTICULATED TWIN RUDDERS & ALL-MOVING HORIZONTAL STABILATORS
    // ------------------------------------------------------------------
    let leftStabPivot!: THREE.Group;
    let rightStabPivot!: THREE.Group;
    let leftRudderPivot!: THREE.Group;
    let rightRudderPivot!: THREE.Group;

    const rudderHingeZ = isHero ? 2.15 : 2.30;
    const rudderHingeSweep = isHero ? 0.1693 : 0.1388;

    for (const side of [-1, 1] as const) {
      // Canted rudder mount aligned with the vertical fin / V-tail trailing-edge hinge line
      const finCantMount = new THREE.Group();
      finCantMount.position.set(side * (isHero ? 1.44 : 1.38), 0.38, isHero ? 2.85 : 3.05);
      finCantMount.rotation.z = side * (isHero ? -0.34 : -0.64);
      body.add(finCantMount);

      const rudderHinge = new THREE.Group();
      rudderHinge.position.set(0, 0, rudderHingeZ);
      rudderHinge.rotation.x = rudderHingeSweep;
      finCantMount.add(rudderHinge);

      const rudderPivot = new THREE.Group();
      rudderPivot.add(new THREE.Mesh(roleGeos.rudderGeo, this.hullMat));
      rudderHinge.add(rudderPivot);
      this.lodDetailObjects.push(rudderPivot);

      if (side < 0) leftRudderPivot = rudderPivot;
      else rightRudderPivot = rudderPivot;

      // All-moving horizontal stabilator (Hero) / aft stealth taileron (Bandit & Ace)
      const stabPivot = new THREE.Group();
      stabPivot.position.set(
        side * (isHero ? 1.42 : 1.46),
        isHero ? -0.02 : -0.06,
        isHero ? 4.95 : 5.15,
      );
      stabPivot.add(
        new THREE.Mesh(side < 0 ? roleGeos.leftStabGeo : roleGeos.rightStabGeo, this.hullMat),
      );
      body.add(stabPivot);
      this.lodDetailObjects.push(stabPivot);

      if (side < 0) leftStabPivot = stabPivot;
      else rightStabPivot = stabPivot;
    }

    this.leftStabPivot = leftStabPivot;
    this.rightStabPivot = rightStabPivot;
    this.leftRudderPivot = leftRudderPivot;
    this.rightRudderPivot = rightRudderPivot;

    // ------------------------------------------------------------------
    // 6. THRUST-VECTORING GIMBALLED TURKEY-FEATHER NOZZLES & PLUMES
    // ------------------------------------------------------------------
    const nozzleX = isHero ? 0.94 : 0.96;
    const nozzleZ = isHero ? 5.82 : 6.12;

    // Single shared afterburner ShaderMaterial across both twin exhaust plumes per jet
    this.afterburnerMat = new THREE.ShaderMaterial({
      vertexShader: AFTERBURNER_VERT,
      fragmentShader: AFTERBURNER_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uThrottle: { value: 1.0 },
        uTrip: { value: 0 },
        uCoreColor: { value: roleMats.coreColor },
        uOuterColor: { value: roleMats.outerColor },
      },
    });

    for (const side of [-1, 1] as const) {
      const nozzleGimbal = new THREE.Group();
      nozzleGimbal.position.set(side * nozzleX, -0.02, nozzleZ + 0.18);
      body.add(nozzleGimbal);

      // Merged 14-petal turkey-feather ring (1 draw call instead of 14!)
      const petalRing = new THREE.Mesh(parts.nozzlePetalRingGeo, this.darkMat);
      nozzleGimbal.add(petalRing);
      this.nozzlePetalRings.push(petalRing);
      this.lodDetailObjects.push(petalRing);

      // Inner incandescent ceramic afterburner liner sleeve
      const innerLiner = new THREE.Mesh(parts.nozzleInnerLinerGeo, this.hotLinerMat);
      nozzleGimbal.add(innerLiner);
      this.lodDetailObjects.push(innerLiner);

      // Glowing turbine flameholder core disc
      const burnerCore = new THREE.Mesh(parts.burnerCoreGeo, roleMats.burnerCoreMat);
      nozzleGimbal.add(burnerCore);
      this.lodDetailObjects.push(burnerCore);

      // Animated Mach-diamond plasma plume
      const plumeMesh = new THREE.Mesh(parts.plumeGeo, this.afterburnerMat);
      plumeMesh.position.z = 0.87;
      nozzleGimbal.add(plumeMesh);
      this.afterburnerMeshes.push(plumeMesh);

      this.nozzleGimbalPivots.push(nozzleGimbal);
    }

    // Dynamic afterburner illumination light
    this.afterburnerLight = new THREE.PointLight(
      isHero ? 0xff9438 : 0xff2855,
      isHero ? 35 : isAce ? 30 : 12,
      48,
      1.6,
    );
    this.afterburnerLight.position.set(0, 0.2, 8.6);
    body.add(this.afterburnerLight);

    // ------------------------------------------------------------------
    // 7. SUPERSONIC PRANDTL-GLAUERT VAPOUR CONE
    // ------------------------------------------------------------------
    this.vaporMat = new THREE.ShaderMaterial({
      vertexShader: VAPOR_CONE_VERT,
      fragmentShader: VAPOR_CONE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uIntensity: { value: 0 },
        uTime: { value: 0 },
        uTrip: { value: 0 },
      },
    });
    this.vaporMesh = new THREE.Mesh(parts.vaporConeGeo, this.vaporMat);
    this.vaporMesh.position.set(0, 0.1, 1.4);
    this.vaporMesh.visible = false;
    body.add(this.vaporMesh);

    // ------------------------------------------------------------------
    // 7B. LEADING-EDGE EXTENSION (LEX) HIGH-AoA CONDENSATION VORTICES
    // ------------------------------------------------------------------
    this.lexMat = new THREE.ShaderMaterial({
      vertexShader: LEX_VORTEX_VERT,
      fragmentShader: LEX_VORTEX_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uTrip: { value: 0 },
      },
    });
    this.lexMesh = new THREE.Mesh(parts.lexVortexGeo, this.lexMat);
    this.lexMesh.visible = false;
    body.add(this.lexMesh);

    // ------------------------------------------------------------------
    // 8. CAMERA & WEAPON ANCHORS (100% COMPATIBLE WITH CALLERS)
    // ------------------------------------------------------------------
    this.cockpitAnchor = new THREE.Object3D();
    this.cockpitAnchor.position.set(0, 1.85, -4.8);
    body.add(this.cockpitAnchor);

    this.chaseAnchor = new THREE.Object3D();
    this.chaseAnchor.position.set(0, 4.4, 18.5);
    body.add(this.chaseAnchor);

    this.gunMuzzle = new THREE.Object3D();
    this.gunMuzzle.position.set(0.85, -0.25, -6.2);
    body.add(this.gunMuzzle);

    // ------------------------------------------------------------------
    // 9. SHOWCASE HERO COCKPIT INTERIOR (VISIBLE IN COCKPIT MODE 2)
    // ------------------------------------------------------------------
    if (isHero) {
      const cockpitGeos = getHeroCockpitGeometries();
      const cockpitGroup = new THREE.Group();
      cockpitGroup.name = 'HeroCockpitInterior';
      // Aligned with CameraDirector.computeCockpitView: cockpitAnchor + (0, 0.12, -0.18)
      cockpitGroup.position.set(0, 1.97, -4.98);
      cockpitGroup.visible = false;

      const cockpitFrameMat = new THREE.MeshStandardMaterial({
        color: 0x161b24,
        roughness: 0.72,
        metalness: 0.34,
      });
      const frameMesh = new THREE.Mesh(cockpitGeos.frameGeo, cockpitFrameMat);
      frameMesh.frustumCulled = false;
      cockpitGroup.add(frameMesh);

      this.cockpitCanopyMat = new THREE.ShaderMaterial({
        vertexShader: COCKPIT_CANOPY_VERT,
        fragmentShader: COCKPIT_CANOPY_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.BackSide,
        uniforms: {
          uTime: { value: 0 },
          uLexIntensity: { value: 0 },
          uTrip: { value: 0 },
        },
      });
      const canopyGlassMesh = new THREE.Mesh(cockpitGeos.canopyGlassGeo, this.cockpitCanopyMat);
      canopyGlassMesh.frustumCulled = false;
      cockpitGroup.add(canopyGlassMesh);

      this.cockpitHudMat = new THREE.ShaderMaterial({
        vertexShader: COCKPIT_HUD_COMBINER_VERT,
        fragmentShader: COCKPIT_HUD_COMBINER_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
        },
      });
      const hudCombinerMesh = new THREE.Mesh(cockpitGeos.hudCombinerGeo, this.cockpitHudMat);
      hudCombinerMesh.frustumCulled = false;
      cockpitGroup.add(hudCombinerMesh);

      this.cockpitMfdMat = new THREE.ShaderMaterial({
        vertexShader: COCKPIT_MFD_VERT,
        fragmentShader: COCKPIT_MFD_FRAG,
        transparent: true,
        depthWrite: true,
        uniforms: {
          uTime: { value: 0 },
          uGForce: { value: 1.0 },
          uThrottle: { value: 1.0 },
          uTrip: { value: 0 },
        },
      });
      const mfdMesh = new THREE.Mesh(cockpitGeos.mfdDualGeo, this.cockpitMfdMat);
      mfdMesh.frustumCulled = false;
      cockpitGroup.add(mfdMesh);

      this.cockpitAnnMat = new THREE.ShaderMaterial({
        vertexShader: COCKPIT_ANNUNCIATOR_VERT,
        fragmentShader: COCKPIT_ANNUNCIATOR_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uCaution: { value: 0 },
          uAfterburner: { value: 1.0 },
        },
      });
      const annMesh = new THREE.Mesh(cockpitGeos.annunciatorGeo, this.cockpitAnnMat);
      annMesh.frustumCulled = false;
      cockpitGroup.add(annMesh);

      body.add(cockpitGroup);
      this.cockpitInteriorGroup = cockpitGroup;

      // Auto-sync cockpit interior visibility when camera is seated at cockpitAnchor
      // unless a caller explicitly overrides via setCockpitView(boolean).
      staticHullMesh.onBeforeRender = (_renderer, _scene, camera) => {
        if (this.cockpitViewOverride !== null) return;
        this.cockpitAnchor.getWorldPosition(this._cockpitWorldPos);
        const inCockpit = camera.position.distanceToSquared(this._cockpitWorldPos) < 2.25;
        if (inCockpit !== this.cockpitViewActive) {
          this.applyCockpitVisibility(inCockpit);
        }
      };
    }
  }

  private applyCockpitVisibility(active: boolean): void {
    this.cockpitViewActive = active;
    if (this.cockpitInteriorGroup) {
      this.cockpitInteriorGroup.visible = active;
    }
    const showExteriorCockpit = this.lodNear && !active;
    for (let i = 0; i < this.exteriorCockpitObjects.length; i++) {
      this.exteriorCockpitObjects[i].visible = showExteriorCockpit;
    }
  }

  /** Explicitly toggles the hero cockpit interior frame, MFDs, HUD combiner, and annunciators. */
  public setCockpitView(active: boolean): void {
    this.cockpitViewOverride = active;
    this.applyCockpitVisibility(active);
  }

  public isCockpitView(): boolean {
    return this.cockpitViewActive;
  }

  /** Overrides leading-edge extension (LEX) vortex intensity (0..1), or pass null for automatic G/AoA driving. */
  public setLexIntensity(v: number | null): void {
    this.lexOverride = v === null ? null : THREE.MathUtils.clamp(v, 0, 1);
  }

  /**
   * Toggles distant fighter LOD. When `near === false`, hides fine exterior sub-details
   * (cockpit internals, intake fans, pylons/ordnance, articulated flaps/canards/nozzle petals)
   * to cut distant bandit draw calls by >80% while preserving the main silhouette and plumes.
   */
  public setLod(near: boolean): void {
    if (this.lodNear === near) return;
    this.lodNear = near;
    for (let i = 0; i < this.lodDetailObjects.length; i++) {
      this.lodDetailObjects[i].visible = near;
    }
    if (this.cockpitViewActive) {
      for (let i = 0; i < this.exteriorCockpitObjects.length; i++) {
        this.exteriorCockpitObjects[i].visible = false;
      }
    }
    if (!near) {
      this.vaporMesh.visible = false;
      this.lexMesh.visible = false;
      for (let i = 0; i < this.strobeMeshes.length; i++) {
        this.strobeMeshes[i].visible = false;
      }
    }
  }

  public isLodNear(): boolean {
    return this.lodNear;
  }

  public setPoseFromMotion(
    pos: THREE.Vector3,
    forward: THREE.Vector3,
    bankRad: number,
    dt: number,
    extraPitchRad = 0,
  ): void {
    if (dt > 0.0001) {
      this.velocity.subVectors(pos, this.prevPos).divideScalar(dt);
      this._accel.subVectors(this.velocity, this.prevVel).divideScalar(Math.max(dt, 0.016));
      this.gForce = THREE.MathUtils.lerp(
        this.gForce,
        1.0 + Math.min(11.5, this._accel.length() / 22),
        0.14,
      );
      this.prevVel.copy(this.velocity);
      this.speed = THREE.MathUtils.lerp(this.speed, Math.max(95, this.velocity.length()), 0.15);
    }
    this.prevPos.copy(pos);

    this.group.position.copy(pos);

    this._lookTarget.copy(pos).add(forward);
    this._lookMat.lookAt(pos, this._lookTarget, this._upAxis);
    this._poseQ.setFromRotationMatrix(this._lookMat);

    // Apply aerodynamic banking roll and optional Cobra pitch-up
    this._rollQ.setFromAxisAngle(this._rollAxis, bankRad);
    this._poseQ.multiply(this._rollQ);
    if (Math.abs(extraPitchRad) > 0.001) {
      this._pitchQ.setFromAxisAngle(this._pitchAxis, extraPitchRad);
      this._poseQ.multiply(this._pitchQ);
    }

    // Compute smoothed body-frame angular pitch/yaw/roll rates (zero per-frame allocations)
    if (this.hasPrevPose && dt > 0.0001 && dt <= 0.25) {
      this._deltaQ.copy(this.prevQuat).invert().multiply(this._poseQ);
      if (this._deltaQ.w < 0) {
        this._deltaQ.set(-this._deltaQ.x, -this._deltaQ.y, -this._deltaQ.z, -this._deltaQ.w);
      }

      const sinHalf = Math.hypot(this._deltaQ.x, this._deltaQ.y, this._deltaQ.z);
      let rawPitch = 0;
      let rawYaw = 0;
      let rawRoll = 0;
      if (sinHalf > 1e-6) {
        const angle = 2 * Math.atan2(sinHalf, this._deltaQ.w);
        const rateScale = angle / (sinHalf * dt);
        rawPitch = THREE.MathUtils.clamp(this._deltaQ.x * rateScale, -4.5, 4.5);
        rawYaw = THREE.MathUtils.clamp(this._deltaQ.y * rateScale, -3.5, 3.5);
        rawRoll = THREE.MathUtils.clamp(-this._deltaQ.z * rateScale, -6.0, 6.0);
      }

      const alpha = 1 - Math.exp(-dt * 12);
      this.pitchRate = THREE.MathUtils.lerp(this.pitchRate, rawPitch, alpha);
      this.yawRate = THREE.MathUtils.lerp(this.yawRate, rawYaw, alpha);
      this.rollRate = THREE.MathUtils.lerp(this.rollRate, rawRoll, alpha);
    } else if (dt > 0.25) {
      // Large timeline seek: reset angular rates cleanly without impulse spike
      this.pitchRate = 0;
      this.yawRate = 0;
      this.rollRate = 0;
    }

    this.prevQuat.copy(this._poseQ);
    this.hasPrevPose = true;

    this.group.quaternion.copy(this._poseQ);
    this.group.updateMatrixWorld(true);
  }

  public updateVisuals(time: number, tripIntensity: number): void {
    this.group.visible = this.alive;
    if (!this.alive) return;

    const dt =
      this.lastVisualTime >= 0
        ? Math.min(0.05, Math.max(0, time - this.lastVisualTime))
        : 0.016;
    this.lastVisualTime = time;

    // 1. GPU aeroelastic 9G cantilever wing flex + transonic buffet vibration
    const gClamped = THREE.MathUtils.clamp(this.gForce, 0, 11.5);
    const targetFlex = (gClamped / 11.0) * 0.52;
    this.aeroFlex = THREE.MathUtils.lerp(this.aeroFlex, targetFlex, Math.min(1, dt * 14));

    const buffetFactor =
      this.vaporIntensity > 0.1
        ? THREE.MathUtils.clamp((this.vaporIntensity - 0.1) / 0.9, 0, 1)
        : 0;
    const buffetAmp = buffetFactor * 0.065;

    this.wingAeroUniforms.uWingFlex.value = this.aeroFlex;
    this.wingAeroUniforms.uBuffetAmp.value = buffetAmp;
    this.wingAeroUniforms.uAeroTime.value = time;

    // Sync wingtip rails/Sidewinders/contrail anchors and ailerons with aeroelastic flex
    const tipBuffet =
      buffetAmp > 0
        ? buffetAmp * (Math.sin(time * 48.0 + this.wingSpan * 2.2) * 0.65 + Math.sin(time * 73.0 - this.wingSpan * 1.4) * 0.35)
        : 0;
    const tipFlexY = this.aeroFlex + tipBuffet;
    const tipSlope = (this.aeroFlex / this.wingSpan) * 1.75;

    this.leftTipFlexGroup.position.y = this.leftTipBaseY + tipFlexY;
    this.leftTipFlexGroup.rotation.z = -tipSlope;
    this.rightTipFlexGroup.position.y = this.rightTipBaseY + tipFlexY;
    this.rightTipFlexGroup.rotation.z = tipSlope;

    const aileronFlexY = this.aeroFlex * 0.24;
    this.leftAileronPivot.position.y = this.aileronBaseY + aileronFlexY;
    this.rightAileronPivot.position.y = this.aileronBaseY + aileronFlexY;

    // 2. Variable wing sweep & counter-rotating underwing pylons on Hero jet
    if (this.role === 'hero' && this.leftWingPivot && this.rightWingPivot) {
      const sweep = THREE.MathUtils.clamp((this.throttle - 0.6) * 0.42, 0.0, 0.34);
      this.leftWingPivot.rotation.y = sweep;
      this.rightWingPivot.rotation.y = -sweep;
      for (let i = 0; i < this.counterPylonPivots.length; i++) {
        // Keep underwing AMRAAM missiles aligned into airstream and flush with wing flex
        this.counterPylonPivots[i].rotation.y = this.counterPylonSigns[i] * sweep;
        this.counterPylonPivots[i].position.y =
          this.counterPylonBaseY[i] + this.aeroFlex * this.counterPylonBendFactor[i];
      }
    }

    // 3. Fly-by-wire articulated control surfaces driven by smoothed roll/pitch/yaw rates
    const gNorm = THREE.MathUtils.clamp((this.gForce - 1.0) / 7.5, 0, 1);
    const aileronRoll = THREE.MathUtils.clamp(this.rollRate * 0.28, -0.42, 0.42);
    const pitchCmd = THREE.MathUtils.clamp(this.pitchRate * 0.26 + gNorm * 0.20, -0.36, 0.42);
    const yawCmd = THREE.MathUtils.clamp(this.yawRate * 0.34, -0.42, 0.42);

    // Trailing-edge ailerons / flaperons
    const flapBias = gNorm * 0.14;
    this.leftAileronPivot.rotation.x = THREE.MathUtils.clamp(flapBias + aileronRoll, -0.45, 0.48);
    this.rightAileronPivot.rotation.x = THREE.MathUtils.clamp(flapBias - aileronRoll, -0.45, 0.48);

    // All-moving horizontal stabilators / differential tailerons
    this.leftStabPivot.rotation.x = THREE.MathUtils.clamp(
      -pitchCmd + aileronRoll * 0.45,
      -0.46,
      0.42,
    );
    this.rightStabPivot.rotation.x = THREE.MathUtils.clamp(
      -pitchCmd - aileronRoll * 0.45,
      -0.46,
      0.42,
    );

    // Articulated twin rudders (Hero) / V-tail ruddervators (Bandit & Ace) with high-G toe-in
    const toeIn = gNorm * 0.12 + (this.role !== 'hero' ? pitchCmd * 0.35 : 0);
    this.leftRudderPivot.rotation.y = THREE.MathUtils.clamp(-yawCmd + toeIn, -0.48, 0.48);
    this.rightRudderPivot.rotation.y = THREE.MathUtils.clamp(-yawCmd - toeIn, -0.48, 0.48);

    // Forward stealth canards on WRAITH & CRIMSON-1
    if (this.leftCanardPivot && this.rightCanardPivot) {
      const canardPitch = THREE.MathUtils.clamp(0.04 + pitchCmd * 0.85, -0.32, 0.44);
      this.leftCanardPivot.rotation.x = canardPitch;
      this.rightCanardPivot.rotation.x = canardPitch;
    }

    // 4. High-RPM spinning 3D titanium compressor fan rotors inside S-duct intakes
    this.fanPhase += dt * (22 + this.throttle * 34);
    for (let i = 0; i < this.fanRotors.length; i++) {
      this.fanRotors[i].rotation.z = i === 0 ? this.fanPhase : -this.fanPhase;
    }

    // 5. Thrust-vectoring nozzle gimbal & turkey-feather aperture dilation
    // Nose-up pitch/G vectors the +Z exhaust upward (rotation.x < 0) to push the tail down
    const gimbalPitch = THREE.MathUtils.clamp(-(this.pitchRate * 0.18 + gNorm * 0.14), -0.28, 0.26);
    const gimbalYaw = THREE.MathUtils.clamp(-this.yawRate * 0.20, -0.22, 0.22);
    const rollTvc = THREE.MathUtils.clamp(this.rollRate * 0.05, -0.08, 0.08);
    const petalScale = THREE.MathUtils.clamp(0.90 + this.throttle * 0.10, 0.88, 1.04);

    for (let i = 0; i < this.nozzleGimbalPivots.length; i++) {
      const sideSign = i === 0 ? -1 : 1;
      const gimbal = this.nozzleGimbalPivots[i];
      gimbal.rotation.x = THREE.MathUtils.clamp(gimbalPitch - sideSign * rollTvc, -0.30, 0.30);
      gimbal.rotation.y = gimbalYaw;
      this.nozzlePetalRings[i].scale.set(petalScale, petalScale, 1.0);
    }
    this.hotLinerMat.emissiveIntensity = 0.9 + this.throttle * 2.4 + Math.sin(time * 52) * 0.15;

    // 6. Dynamic Mach-diamond afterburner plumes
    const plumeScaleZ = 0.55 + this.throttle * 0.95 + Math.sin(time * 48) * 0.06;
    this.afterburnerMat.uniforms.uTime.value = time;
    this.afterburnerMat.uniforms.uThrottle.value = this.throttle;
    this.afterburnerMat.uniforms.uTrip.value = tripIntensity;
    for (let i = 0; i < this.afterburnerMeshes.length; i++) {
      this.afterburnerMeshes[i].scale.set(1, 1, plumeScaleZ);
    }

    this.afterburnerLight.intensity =
      (this.role === 'hero' ? 32 : this.role === 'ace' ? 36 : 10) *
      (0.75 + 0.25 * Math.sin(time * 62)) *
      this.throttle;

    // 7. Supersonic Prandtl-Glauert vapour cone
    this.vaporMat.uniforms.uTime.value = time;
    this.vaporMat.uniforms.uIntensity.value = this.vaporIntensity;
    this.vaporMat.uniforms.uTrip.value = tripIntensity;
    this.vaporMesh.visible = this.lodNear && this.vaporIntensity > 0.02;
    const coneScale = 0.85 + this.vaporIntensity * 0.45;
    this.vaporMesh.scale.set(coneScale, coneScale, 0.9 + this.vaporIntensity * 0.35);

    // 7B. Leading-Edge Extension (LEX) high-AoA condensation vortices
    const autoLex = THREE.MathUtils.clamp(
      Math.max(
        (this.gForce - 2.4) / 4.8,
        Math.abs(this.pitchRate) * 0.55,
        this.vaporIntensity * 0.65,
      ),
      0,
      1,
    );
    const targetLex = this.lexOverride !== null ? this.lexOverride : autoLex;
    this.lexIntensity = THREE.MathUtils.lerp(
      this.lexIntensity,
      targetLex,
      Math.min(1, dt * 10),
    );
    this.lexMat.uniforms.uTime.value = time;
    this.lexMat.uniforms.uIntensity.value = this.lexIntensity;
    this.lexMat.uniforms.uTrip.value = tripIntensity;
    this.lexMesh.visible = this.lodNear && !this.cockpitViewActive && this.lexIntensity > 0.02;

    // 8. Oil-slick psychedelic hull iridescence ramp (in-place tuple mutation, zero allocation)
    const hullIridescence = THREE.MathUtils.clamp(
      (this.role === 'ace' ? 0.35 : 0.14) + tripIntensity * 0.88,
      0,
      1,
    );
    this.hullMat.iridescence = hullIridescence;
    this.wingHullMat.iridescence = hullIridescence;
    this.roleMats.iridescenceRange[0] = 160 + tripIntensity * 180;
    this.roleMats.iridescenceRange[1] = 460 + tripIntensity * 420;

    // 9. Wingtip navigation strobe blink (suppressed in distant LOD)
    const strobeOn = this.lodNear && Math.sin(time * 12 + (this.role === 'hero' ? 0 : 2.1)) > 0.65;
    for (let i = 0; i < this.strobeMeshes.length; i++) {
      this.strobeMeshes[i].visible = strobeOn;
    }

    // 10. Hero cockpit interior live shader telemetry (canopy streaks, HUD combiner, MFDs, annunciators)
    if (this.cockpitInteriorGroup) {
      if (this.cockpitCanopyMat) {
        this.cockpitCanopyMat.uniforms.uTime.value = time;
        this.cockpitCanopyMat.uniforms.uLexIntensity.value = this.lexIntensity;
        this.cockpitCanopyMat.uniforms.uTrip.value = tripIntensity;
      }
      if (this.cockpitHudMat) {
        this.cockpitHudMat.uniforms.uTime.value = time;
      }
      if (this.cockpitMfdMat) {
        this.cockpitMfdMat.uniforms.uTime.value = time;
        this.cockpitMfdMat.uniforms.uGForce.value = this.gForce;
        this.cockpitMfdMat.uniforms.uThrottle.value = this.throttle;
        this.cockpitMfdMat.uniforms.uTrip.value = tripIntensity;
      }
      if (this.cockpitAnnMat) {
        this.cockpitAnnMat.uniforms.uTime.value = time;
        this.cockpitAnnMat.uniforms.uCaution.value = THREE.MathUtils.clamp(
          (this.gForce - 4.8) / 2.5,
          0,
          1,
        );
        this.cockpitAnnMat.uniforms.uAfterburner.value = THREE.MathUtils.clamp(
          (this.throttle - 0.78) / 0.16,
          0,
          1,
        );
      }
    }
  }

  public getWorldWingtips(leftOut: THREE.Vector3, rightOut: THREE.Vector3): void {
    this.wingtipLeft.getWorldPosition(leftOut);
    this.wingtipRight.getWorldPosition(rightOut);
  }
}
