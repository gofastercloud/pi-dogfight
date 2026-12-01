import * as THREE from 'three';
import { FighterJet } from '../aircraft/FighterJet';
import { BayhemVFX, GuidedMissile } from '../vfx/BayhemVFX';
import { WorldEnvironment } from '../environment/WorldEnvironment';
import { CameraMode } from '../choreography/CameraDirector';

export interface PilotHudState {
  active: boolean;
  kills: number;
  score: number;
  flaresRemaining: number;
  missilesRemaining: number;
  lockProgress: number;
  throttle: number;
  afterburner: boolean;
  missileCooldown: number;
  flareCooldown: number;
  activeBandits: number;
  killFeedText: string;
  killFeedAge: number;
}

export interface PilotKillEvent {
  callsign: string;
  weapon: 'VULCAN 20MM' | 'AIM-9X PRISM';
  kills: number;
  score: number;
}

export interface PilotControllerCallbacks {
  onKill?: (event: PilotKillEvent) => void;
  onSfx?: (key: string, volume?: number, pan?: number) => void;
  onHullImpact?: (pan?: number, volume?: number) => void;
  onLockState?: (locked: boolean, target: FighterJet | null) => void;
  onShockwave?: (strength: number) => void;
}

// Sea-stack canyon placements matching WorldEnvironment.ts / CameraDirector.ts: [x, z, sx, sy]
const SEA_STACK_COLLIDERS: readonly (readonly [number, number, number, number])[] = [
  [-210, -320, 1.35, 1.2],
  [230, -480, 1.5, 1.4],
  [-340, -820, 1.9, 1.65],
  [290, -1080, 1.6, 1.35],
  [-260, -1480, 2.2, 1.85],
  [390, -1720, 1.8, 1.55],
  [-520, -2100, 2.5, 2.1],
  [480, -2450, 2.3, 1.9],
  [-760, -500, 2.7, 2.2],
  [780, -780, 2.6, 2.0],
  [-860, -1420, 3.1, 2.4],
  [840, -1620, 2.9, 2.3],
  [-450, 280, 2.1, 1.7],
  [510, 340, 2.3, 1.8],
  [-1150, -1100, 3.6, 2.7],
  [1180, -1250, 3.4, 2.5],
  [-620, -2850, 2.8, 2.4],
  [640, -3050, 3.1, 2.6],
];

const OCEAN_FLOOR_Y = 16.0;
const CEILING_Y = 1380.0;
const ARENA_CENTER_X = 0;
const ARENA_CENTER_Z = -1150;
const ARENA_SOFT_RADIUS = 2600;
const VULCAN_MUZZLE_SPEED = 920;
const VULCAN_RANGE = 1150;
const VULCAN_HIT_RADIUS = 23;
const VULCAN_COOLDOWN = 0.072;
const VULCAN_AUDIO_COOLDOWN = 0.125;
const MISSILE_COOLDOWN = 0.78;
const FLARE_COOLDOWN = 1.15;
const LOCK_MAX_RANGE = 1600;
const LOCK_CONE_COS = Math.cos(THREE.MathUtils.degToRad(19));
const LEAD_ASSIST_COS = Math.cos(THREE.MathUtils.degToRad(10.5));
const MAX_MISSILES = 12;
const MAX_FLARES = 16;

interface BanditAiSlot {
  phase: number;
  orbitRadius: number;
  altitude: number;
  speed: number;
  respawnTimer: number;
  centerX: number;
  centerZ: number;
}

/**
 * Playable 6-DOF arcade-sim flight & combat controller for VIPER-1 (PILOT OVERRIDE).
 * Zero per-frame heap allocations; all scratch vectors and quaternions are pre-allocated.
 */
export class PilotController {
  public active = false;
  public activeCameraTag = 'PILOT OVERRIDE';
  public lockedTarget: FighterJet | null = null;
  public isMissileLocked = false;
  public heroAoA = 0;
  public cameraShake = 0;
  public speedIntensity = 0.35;
  public hitConfirmFlash = 0;
  public incomingThreat = 0;
  public incomingMissilePos: THREE.Vector3 | null = null;

  public readonly heroVelocity = new THREE.Vector3(0, 0, -175);
  public readonly hudState: PilotHudState = {
    active: false,
    kills: 0,
    score: 0,
    flaresRemaining: MAX_FLARES,
    missilesRemaining: MAX_MISSILES,
    lockProgress: 0,
    throttle: 0.85,
    afterburner: false,
    missileCooldown: 0,
    flareCooldown: 0,
    activeBandits: 0,
    killFeedText: '',
    killFeedAge: 99,
  };

  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: PilotControllerCallbacks;

  // 6-DOF flight state
  private readonly pos = new THREE.Vector3(0, 120, -400);
  private readonly quat = new THREE.Quaternion();
  private speed = 180;
  private throttle = 0.85;
  private pitchRate = 0;
  private rollRate = 0;
  private yawRate = 0;
  private gForce = 1.0;

  // Input state
  private readonly keys = new Set<string>();
  private mouseX = 0;
  private mouseY = 0;
  private mouseActive = false;
  private mouseFireVulcan = false;
  private queuedMissileLaunch = false;
  private queuedFlareBurst = false;

  // Weapons & combat timers
  private gunCooldown = 0;
  private gunAudioCooldown = 0;
  private missileCooldown = 0;
  private flareCooldown = 0;
  private missileSeq = 0;
  private missileSideToggle = false;
  private enemyMissileTimer = 7.5;
  private activeEnemyMissile: GuidedMissile | null = null;
  private lastReportedLock = false;
  private lastReportedTarget: FighterJet | null = null;

  // Bandit AI patrol slots
  private readonly banditSlots: BanditAiSlot[] = [];

  // Smooth chase camera state
  private readonly camPos = new THREE.Vector3();
  private readonly camLook = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3(0, 1, 0);
  private camInitialised = false;

  // Pre-allocated scratch vectors & quaternions (zero per-frame allocations)
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _worldUp = new THREE.Vector3(0, 1, 0);
  private readonly _axisX = new THREE.Vector3(1, 0, 0);
  private readonly _axisY = new THREE.Vector3(0, 1, 0);
  private readonly _axisZ = new THREE.Vector3(0, 0, 1);
  private readonly _dqPitch = new THREE.Quaternion();
  private readonly _dqYaw = new THREE.Quaternion();
  private readonly _dqRoll = new THREE.Quaternion();
  private readonly _prevVel = new THREE.Vector3();
  private readonly _accel = new THREE.Vector3();
  private readonly _muzzlePos = new THREE.Vector3();
  private readonly _aimDir = new THREE.Vector3();
  private readonly _toBandit = new THREE.Vector3();
  private readonly _leadPos = new THREE.Vector3();
  private readonly _hitPos = new THREE.Vector3();
  private readonly _hitNormal = new THREE.Vector3();
  private readonly _launchOrigin = new THREE.Vector3();
  private readonly _launchVel = new THREE.Vector3();
  private readonly _wingLeft = new THREE.Vector3();
  private readonly _wingRight = new THREE.Vector3();
  private readonly _desiredCamPos = new THREE.Vector3();
  private readonly _desiredCamLook = new THREE.Vector3();
  private readonly _desiredCamUp = new THREE.Vector3();
  private readonly _cockpitPos = new THREE.Vector3();
  private readonly _banditPos = new THREE.Vector3();
  private readonly _banditFwd = new THREE.Vector3();
  private readonly _incomingPos = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, callbacks: PilotControllerCallbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    for (let i = 0; i < 6; i++) {
      this.banditSlots.push({
        phase: (i * Math.PI * 2) / 5,
        orbitRadius: 340 + i * 75,
        altitude: 150 + i * 55,
        speed: 145 + (i % 3) * 18,
        respawnTimer: 0,
        centerX: (i % 2 === 0 ? -1 : 1) * (120 + i * 40),
        centerZ: -1150 - i * 110,
      });
    }

    this.bindInputListeners();
  }

  private isUiTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(
      target.closest('#control-dock') ||
        target.closest('#launch-overlay') ||
        target.closest('#finale-overlay') ||
        target.tagName === 'BUTTON' ||
        target.tagName === 'INPUT',
    );
  }

  private bindInputListeners(): void {
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.target instanceof HTMLInputElement) return;
      const code = e.code;
      this.keys.add(code);

      if (
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space'
      ) {
        e.preventDefault();
      }
      if (!e.repeat) {
        if (code === 'KeyE') {
          this.queuedMissileLaunch = true;
        } else if (code === 'KeyX') {
          this.queuedFlareBurst = true;
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseFireVulcan = false;
      this.mouseActive = false;
      this.mouseX = 0;
      this.mouseY = 0;
    });

    window.addEventListener(
      'mousemove',
      (e) => {
        if (!this.active) return;
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) return;
        const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
        this.mouseX = THREE.MathUtils.clamp(nx, -1, 1);
        this.mouseY = THREE.MathUtils.clamp(ny, -1, 1);
        this.mouseActive = true;
      },
      { passive: true },
    );

    this.canvas.addEventListener('mouseleave', () => {
      this.mouseActive = false;
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.active) return;
      if (this.isUiTarget(e.target)) return;
      if (e.button === 0) {
        this.mouseFireVulcan = true;
      } else if (e.button === 2) {
        this.queuedMissileLaunch = true;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.mouseFireVulcan = false;
      }
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      if (this.active) {
        e.preventDefault();
      }
    });
  }

  public enter(hero: FighterJet, bandits: FighterJet[]): void {
    this.active = true;
    this.keys.clear();
    this.mouseFireVulcan = false;
    this.mouseActive = false;
    this.mouseX = 0;
    this.mouseY = 0;
    this.queuedMissileLaunch = false;
    this.queuedFlareBurst = false;

    hero.alive = true;
    hero.health = 1.0;
    hero.group.visible = true;

    this.pos.copy(hero.group.position);
    if (this.pos.y < OCEAN_FLOOR_Y + 8) {
      this.pos.y = OCEAN_FLOOR_Y + 14;
    }
    this.quat.copy(hero.group.quaternion);
    this.speed = THREE.MathUtils.clamp(hero.speed || 180, 140, 240);
    this.throttle = 0.88;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.yawRate = 0;
    this.gForce = 1.0;
    this.heroAoA = 0;
    this.cameraShake = 0;
    this.hitConfirmFlash = 0;
    this.incomingThreat = 0;
    this.incomingMissilePos = null;
    this.activeEnemyMissile = null;
    this.enemyMissileTimer = 9.0;

    this._fwd.set(0, 0, -1).applyQuaternion(this.quat).normalize();
    this.heroVelocity.copy(this._fwd).multiplyScalar(this.speed);
    this._prevVel.copy(this.heroVelocity);

    this.gunCooldown = 0;
    this.gunAudioCooldown = 0;
    this.missileCooldown = 0;
    this.flareCooldown = 0;
    this.lockedTarget = null;
    this.isMissileLocked = false;
    this.lastReportedLock = false;
    this.lastReportedTarget = null;
    this.camInitialised = false;

    this.hudState.active = true;
    this.hudState.kills = 0;
    this.hudState.score = 0;
    this.hudState.flaresRemaining = MAX_FLARES;
    this.hudState.missilesRemaining = MAX_MISSILES;
    this.hudState.lockProgress = 0;
    this.hudState.throttle = this.throttle;
    this.hudState.afterburner = false;
    this.hudState.missileCooldown = 0;
    this.hudState.flareCooldown = 0;
    this.hudState.killFeedText = '';
    this.hudState.killFeedAge = 99;

    // Ensure a live dogfight wing is airborne ahead/flanking VIPER-1
    let aliveCount = 0;
    for (let i = 0; i < bandits.length; i++) {
      if (bandits[i].alive) aliveCount++;
    }
    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      const slot = this.banditSlots[i % this.banditSlots.length];
      slot.respawnTimer = 0;
      if (!b.alive || aliveCount < 3) {
        this.spawnBanditNearHero(b, slot, i);
      } else {
        slot.centerX = b.group.position.x * 0.5 + this.pos.x * 0.5;
        slot.centerZ = b.group.position.z * 0.5 + this.pos.z * 0.5;
        slot.altitude = THREE.MathUtils.clamp(b.group.position.y, 95, 580);
      }
      b.health = 1.0;
    }
    this.hudState.activeBandits = bandits.length;
  }

  public exit(): void {
    this.active = false;
    this.keys.clear();
    this.mouseFireVulcan = false;
    this.mouseActive = false;
    this.queuedMissileLaunch = false;
    this.queuedFlareBurst = false;
    this.lockedTarget = null;
    this.isMissileLocked = false;
    this.incomingThreat = 0;
    this.incomingMissilePos = null;
    this.activeEnemyMissile = null;
    this.hudState.active = false;
    this.hudState.lockProgress = 0;
    if (this.lastReportedLock) {
      this.lastReportedLock = false;
      this.lastReportedTarget = null;
      this.callbacks.onLockState?.(false, null);
    }
  }

  private spawnBanditNearHero(bandit: FighterJet, slot: BanditAiSlot, idx: number): void {
    bandit.alive = true;
    bandit.health = 1.0;
    bandit.group.visible = true;

    const angle = (idx - 2) * 0.42;
    const dist = 460 + idx * 95;
    this._fwd.set(0, 0, -1).applyQuaternion(this.quat);
    this._fwd.y = 0;
    if (this._fwd.lengthSq() < 1e-4) this._fwd.set(0, 0, -1);
    this._fwd.normalize();
    this._right.crossVectors(this._fwd, this._worldUp).normalize();

    const cx = this.pos.x + this._fwd.x * dist + this._right.x * Math.sin(angle) * 280;
    const cz = this.pos.z + this._fwd.z * dist + this._right.z * Math.sin(angle) * 280;
    const cy = THREE.MathUtils.clamp(this.pos.y + 45 + (idx - 2) * 32, 95, 540);

    slot.centerX = THREE.MathUtils.clamp(cx, ARENA_CENTER_X - 1400, ARENA_CENTER_X + 1400);
    slot.centerZ = THREE.MathUtils.clamp(cz, ARENA_CENTER_Z - 1400, ARENA_CENTER_Z + 1400);
    slot.altitude = cy;
    slot.phase = idx * 1.25;
    slot.respawnTimer = 0;

    this._banditPos.set(
      slot.centerX + Math.cos(slot.phase) * slot.orbitRadius,
      slot.altitude,
      slot.centerZ + Math.sin(slot.phase) * slot.orbitRadius,
    );
    this._banditFwd
      .set(-Math.sin(slot.phase), 0, Math.cos(slot.phase))
      .normalize();
    bandit.setPoseFromMotion(this._banditPos, this._banditFwd, 0.35, 0.016, 0);
  }

  public update(
    rawDt: number,
    realTime: number,
    hero: FighterJet,
    bandits: FighterJet[],
    vfx: BayhemVFX,
    env: WorldEnvironment,
    camera: THREE.PerspectiveCamera,
    camMode: CameraMode,
    tripIntensity: number,
    advanceSim: boolean,
  ): void {
    const dt = advanceSim ? THREE.MathUtils.clamp(rawDt, 0.001, 0.05) : 0;

    if (dt > 0) {
      this.stepFlightPhysics(dt, realTime, hero, vfx, tripIntensity);
      this.stepBandits(dt, realTime, hero, bandits, vfx, tripIntensity);
      this.stepWeaponsAndLock(dt, hero, bandits, vfx, env, tripIntensity);
      this.stepIncomingThreat(dt);
      this.cameraShake = Math.max(0, this.cameraShake - dt * 1.9);
      this.hitConfirmFlash = Math.max(0, this.hitConfirmFlash - dt * 4.5);
      this.hudState.killFeedAge += dt;
    }

    this.updateCamera(rawDt, realTime, hero, camera, camMode, !this.camInitialised);
    this.syncHudState(bandits);
  }

  private stepFlightPhysics(
    dt: number,
    realTime: number,
    hero: FighterJet,
    vfx: BayhemVFX,
    tripIntensity: number,
  ): void {
    // Keyboard flight inputs
    let pitchIn = 0;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) pitchIn += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) pitchIn -= 1;

    let rollIn = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rollIn += 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rollIn -= 1;

    let yawIn = 0;
    if (this.keys.has('KeyZ')) yawIn += 1;
    if (this.keys.has('KeyC')) yawIn -= 1;

    // Smooth mouse-aim steering with soft central deadzone (blends cleanly with keyboard)
    if (this.mouseActive && pitchIn === 0 && rollIn === 0) {
      const deadzone = 0.07;
      const mx = Math.abs(this.mouseX) > deadzone ? (this.mouseX - Math.sign(this.mouseX) * deadzone) / (1 - deadzone) : 0;
      const my = Math.abs(this.mouseY) > deadzone ? (this.mouseY - Math.sign(this.mouseY) * deadzone) / (1 - deadzone) : 0;
      rollIn = THREE.MathUtils.clamp(-mx * 1.15, -1, 1);
      pitchIn = THREE.MathUtils.clamp(-my * 0.95, -1, 1);
      yawIn = THREE.MathUtils.clamp(-mx * 0.35, -0.45, 0.45);
    }

    // Throttle & Afterburner (Shift = afterburner boost, Ctrl = airbrake)
    const afterburner = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const airbrake = this.keys.has('ControlLeft') || this.keys.has('ControlRight');
    const targetThrottle = afterburner ? 1.35 : airbrake ? 0.38 : 0.88;
    this.throttle = THREE.MathUtils.lerp(this.throttle, targetThrottle, 1 - Math.exp(-dt * 4.5));
    this.hudState.afterburner = afterburner;

    // Spring-damped 6-DOF angular rates (crisp arcade-sim responsiveness)
    const maxPitchRate = 1.65; // rad/s
    const maxRollRate = 2.85;  // rad/s
    const maxYawRate = 0.72;   // rad/s

    const targetPitch = pitchIn * maxPitchRate;
    const targetRoll = rollIn * maxRollRate;

    // Coordinated bank-to-turn yaw assist so banking naturally carves turns
    this._right.set(1, 0, 0).applyQuaternion(this.quat);
    const bankSin = THREE.MathUtils.clamp(this._right.y, -1, 1);
    const autoTurnYaw = bankSin * 0.58;
    const targetYaw = yawIn * maxYawRate + autoTurnYaw;

    const rateBlend = 1 - Math.exp(-dt * 10.5);
    this.pitchRate = THREE.MathUtils.lerp(this.pitchRate, targetPitch, rateBlend);
    this.rollRate = THREE.MathUtils.lerp(this.rollRate, targetRoll, rateBlend);
    this.yawRate = THREE.MathUtils.lerp(this.yawRate, targetYaw, rateBlend);

    // Apply local-frame quaternion integration
    this._dqPitch.setFromAxisAngle(this._axisX, this.pitchRate * dt);
    this._dqYaw.setFromAxisAngle(this._axisY, this.yawRate * dt);
    this._dqRoll.setFromAxisAngle(this._axisZ, this.rollRate * dt);
    this.quat.multiply(this._dqYaw).multiply(this._dqPitch).multiply(this._dqRoll).normalize();

    // Gentle auto-level roll stability when no roll input is held
    if (Math.abs(rollIn) < 0.05) {
      this._up.set(0, 1, 0).applyQuaternion(this.quat);
      this._right.set(1, 0, 0).applyQuaternion(this.quat);
      if (this._up.y > 0.25) {
        const levelRoll = THREE.MathUtils.clamp(this._right.y * 0.65, -0.45, 0.45);
        this._dqRoll.setFromAxisAngle(this._axisZ, -levelRoll * dt);
        this.quat.multiply(this._dqRoll).normalize();
      }
    }

    // Airspeed integration with climb/dive energy exchange
    this._fwd.set(0, 0, -1).applyQuaternion(this.quat).normalize();
    const targetSpeed = THREE.MathUtils.lerp(118, 295, THREE.MathUtils.clamp((this.throttle - 0.35) / 1.0, 0, 1));
    const gravityDrag = -this._fwd.y * 30.0 * dt;
    this.speed = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(this.speed, targetSpeed, 1 - Math.exp(-dt * 2.4)) + gravityDrag,
      110,
      320,
    );

    // Integrate world position
    this.heroVelocity.copy(this._fwd).multiplyScalar(this.speed);
    this.pos.addScaledVector(this.heroVelocity, dt);

    // Soft combat arena boundary return nudge so the pilot stays in the canyon/cathedral theatre
    const dxArena = this.pos.x - ARENA_CENTER_X;
    const dzArena = this.pos.z - ARENA_CENTER_Z;
    const distArenaSq = dxArena * dxArena + dzArena * dzArena;
    if (distArenaSq > ARENA_SOFT_RADIUS * ARENA_SOFT_RADIUS) {
      const distArena = Math.sqrt(distArenaSq);
      const excess = distArena - ARENA_SOFT_RADIUS;
      const pull = Math.min(1, excess / 450);
      this.pos.x -= (dxArena / distArena) * excess * 0.15;
      this.pos.z -= (dzArena / distArena) * excess * 0.15;
      // Gently steer heading back toward arena centre
      const toCenterYaw = Math.atan2(-dxArena, -dzArena);
      const curYaw = Math.atan2(this._fwd.x, this._fwd.z);
      let diff = toCenterYaw - curYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this._dqYaw.setFromAxisAngle(this._axisY, THREE.MathUtils.clamp(diff, -1, 1) * pull * dt * 1.4);
      this.quat.premultiply(this._dqYaw).normalize();
    }

    // Safe ocean altitude floor (y >= 16) with spray + automatic pull-up bounce
    if (this.pos.y < OCEAN_FLOOR_Y) {
      const impactDescent = -this.heroVelocity.y;
      this.pos.y = OCEAN_FLOOR_Y;
      if (this._fwd.y < 0.08) {
        this._dqPitch.setFromAxisAngle(this._axisX, Math.min(0.45, (0.18 - this._fwd.y) * 1.6));
        this.quat.multiply(this._dqPitch).normalize();
      }
      this._fwd.set(0, 0, -1).applyQuaternion(this.quat).normalize();
      this.heroVelocity.copy(this._fwd).multiplyScalar(this.speed);
      this.heroVelocity.y = Math.max(this.heroVelocity.y, 16);
      if (impactDescent > 22) {
        vfx.spawnOceanSplash(this.pos, 0.85);
        this.cameraShake = Math.max(this.cameraShake, 0.45);
      }
    } else if (this.pos.y > CEILING_Y) {
      this.pos.y = CEILING_Y;
      if (this._fwd.y > -0.05) {
        this._dqPitch.setFromAxisAngle(this._axisX, -0.18 * dt * 6);
        this.quat.multiply(this._dqPitch).normalize();
      }
    }

    // Sea-stack collision safety bounce
    for (let i = 0; i < SEA_STACK_COLLIDERS.length; i++) {
      const [sx, sz, scaleX, scaleY] = SEA_STACK_COLLIDERS[i];
      const safeHeight = 165 * scaleY + 18;
      if (this.pos.y > safeHeight) continue;
      const dx = this.pos.x - sx;
      const dz = this.pos.z - sz;
      const safeRadius = 46 * scaleX + 18;
      const distSq = dx * dx + dz * dz;
      if (distSq < safeRadius * safeRadius) {
        const dist = Math.max(0.01, Math.sqrt(distSq));
        const nx = dx / dist;
        const nz = dz / dist;
        this.pos.x = sx + nx * (safeRadius + 2);
        this.pos.z = sz + nz * (safeRadius + 2);
        this.pos.y = Math.max(this.pos.y + 4, OCEAN_FLOOR_Y + 4);
        // Deflect velocity outward so jet glides cleanly past the basalt column
        this._fwd.set(nx * 0.7 + this._fwd.x * 0.3, Math.max(0.14, this._fwd.y + 0.12), nz * 0.7 + this._fwd.z * 0.3).normalize();
        this.heroVelocity.copy(this._fwd).multiplyScalar(this.speed);
        this.cameraShake = Math.max(this.cameraShake, 0.65);
        this._hitNormal.set(nx, 0.25, nz).normalize();
        vfx.spawnImpactSparks(this.pos, this._hitNormal);
        this.callbacks.onHullImpact?.(0, 0.55);
      }
    }

    // Compute aerodynamic G-load and AoA
    this._accel.subVectors(this.heroVelocity, this._prevVel).divideScalar(Math.max(dt, 0.016));
    this._prevVel.copy(this.heroVelocity);
    const rawG = 1.0 + Math.min(10.5, this._accel.length() / 22.0 + Math.abs(this.pitchRate) * 2.2);
    this.gForce = THREE.MathUtils.lerp(this.gForce, rawG, 1 - Math.exp(-dt * 8));
    const targetAoA = THREE.MathUtils.clamp(this.pitchRate * 0.14 + Math.max(0, this.gForce - 1.5) * 0.018, -0.12, 0.32);
    this.heroAoA = THREE.MathUtils.lerp(this.heroAoA, targetAoA, 1 - Math.exp(-dt * 10));

    // Apply pose & telemetry directly to VIPER-1 FighterJet
    hero.group.position.copy(this.pos);
    hero.group.quaternion.copy(this.quat);
    hero.group.updateMatrixWorld(true);
    hero.velocity.copy(this.heroVelocity);
    hero.speed = this.speed;
    hero.gForce = this.gForce;
    hero.throttle = this.throttle;
    hero.pitchRate = this.pitchRate;
    hero.yawRate = this.yawRate;
    hero.rollRate = this.rollRate;
    hero.vaporIntensity = THREE.MathUtils.clamp((this.speed - 245) / 55 + (this.gForce - 5.5) * 0.14, 0, 1);
    hero.lexIntensity = THREE.MathUtils.clamp((this.gForce - 2.0) / 5.0 + Math.max(0, this.heroAoA) * 1.4, 0, 1);
    hero.updateVisuals(realTime, tripIntensity);

    this.speedIntensity = THREE.MathUtils.clamp((this.speed - 125) / 165, 0.08, 1.25);
  }

  private stepBandits(
    dt: number,
    realTime: number,
    hero: FighterJet,
    bandits: FighterJet[],
    vfx: BayhemVFX,
    tripIntensity: number,
  ): void {
    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      const slot = this.banditSlots[i % this.banditSlots.length];

      if (!b.alive) {
        slot.respawnTimer -= dt;
        if (slot.respawnTimer <= 0) {
          this.spawnBanditNearHero(b, slot, i);
        }
        continue;
      }

      // Gently pull bandit orbit centres toward the pilot so action stays lively
      slot.centerX = THREE.MathUtils.lerp(slot.centerX, this.pos.x, dt * 0.14);
      slot.centerZ = THREE.MathUtils.lerp(slot.centerZ, this.pos.z, dt * 0.14);
      const targetAlt = THREE.MathUtils.clamp(this.pos.y + 40 + Math.sin(realTime * 0.45 + i * 1.7) * 90, 90, 620);
      slot.altitude = THREE.MathUtils.lerp(slot.altitude, targetAlt, dt * 0.4);

      const omega = slot.speed / Math.max(slot.orbitRadius, 180);
      slot.phase += omega * dt * (i % 2 === 0 ? 1 : -1);

      const cosP = Math.cos(slot.phase);
      const sinP = Math.sin(slot.phase);
      const waveY = Math.sin(slot.phase * 2.0 + i) * 42;
      this._banditPos.set(
        slot.centerX + cosP * slot.orbitRadius,
        Math.max(70, slot.altitude + waveY),
        slot.centerZ + sinP * slot.orbitRadius,
      );
      const dirSign = i % 2 === 0 ? 1 : -1;
      this._banditFwd
        .set(-sinP * dirSign, Math.cos(slot.phase * 2.0 + i) * 0.14, cosP * dirSign)
        .normalize();

      const bank = dirSign * 0.62 + Math.sin(realTime * 1.2 + i) * 0.18;
      b.throttle = 0.92;
      b.setPoseFromMotion(this._banditPos, this._banditFwd, bank, dt, 0);
      b.updateVisuals(realTime, tripIntensity);
    }

    // Periodic bandit missile threat so flares (X) and RWR warning have real gameplay punch
    this.enemyMissileTimer -= dt;
    if (this.enemyMissileTimer <= 0 && (!this.activeEnemyMissile || !this.activeEnemyMissile.alive)) {
      let shooter: FighterJet | null = null;
      let bestDistSq = 1200 * 1200;
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.alive) continue;
        const dSq = b.group.position.distanceToSquared(this.pos);
        if (dSq > 260 * 260 && dSq < bestDistSq) {
          bestDistSq = dSq;
          shooter = b;
        }
      }
      if (shooter) {
        this._launchOrigin.copy(shooter.group.position);
        this._launchVel
          .subVectors(this.pos, shooter.group.position)
          .normalize()
          .multiplyScalar(285);
        this.activeEnemyMissile = vfx.launchMissile(
          `pilot_enemy_${++this.missileSeq}`,
          this._launchOrigin,
          this._launchVel,
          hero,
          false,
          305,
          (hitPos) => {
            // Near-miss detonation flash & shake (non-fatal so pilot keeps flying)
            vfx.spawnExplosion(hitPos, 28, false, tripIntensity);
            this.cameraShake = Math.max(this.cameraShake, 0.85);
            this.callbacks.onHullImpact?.(0, 0.75);
            this.activeEnemyMissile = null;
          },
        );
        this.enemyMissileTimer = 13.5;
      } else {
        this.enemyMissileTimer = 3.5;
      }
    }
  }

  private stepWeaponsAndLock(
    dt: number,
    hero: FighterJet,
    bandits: FighterJet[],
    vfx: BayhemVFX,
    env: WorldEnvironment,
    tripIntensity: number,
  ): void {
    this.gunCooldown = Math.max(0, this.gunCooldown - dt);
    this.gunAudioCooldown = Math.max(0, this.gunAudioCooldown - dt);
    this.missileCooldown = Math.max(0, this.missileCooldown - dt);
    this.flareCooldown = Math.max(0, this.flareCooldown - dt);

    this._fwd.set(0, 0, -1).applyQuaternion(this.quat).normalize();

    // 1. AIM-9X Boresight Target Acquisition & Lock Progression
    let bestTarget: FighterJet | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      if (!b.alive) continue;
      this._toBandit.subVectors(b.group.position, this.pos);
      const dist = this._toBandit.length();
      if (dist < 25 || dist > LOCK_MAX_RANGE) continue;
      const dot = this._toBandit.dot(this._fwd) / dist;
      if (dot < LOCK_CONE_COS) continue;
      const score = dot * 2.0 - dist / LOCK_MAX_RANGE;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = b;
      }
    }

    if (bestTarget) {
      if (bestTarget !== this.lockedTarget) {
        this.lockedTarget = bestTarget;
        this.hudState.lockProgress = Math.max(0.15, this.hudState.lockProgress * 0.4);
      }
      this.hudState.lockProgress = Math.min(1.0, this.hudState.lockProgress + dt * 0.92);
    } else {
      this.hudState.lockProgress = Math.max(0, this.hudState.lockProgress - dt * 1.4);
      if (this.hudState.lockProgress <= 0.01) {
        this.lockedTarget = null;
      }
    }

    this.isMissileLocked = this.lockedTarget !== null && this.hudState.lockProgress >= 0.98;
    if (this.isMissileLocked !== this.lastReportedLock || this.lockedTarget !== this.lastReportedTarget) {
      this.lastReportedLock = this.isMissileLocked;
      this.lastReportedTarget = this.lockedTarget;
      this.callbacks.onLockState?.(this.isMissileLocked, this.lockedTarget);
    }

    // 2. 20mm M61A1 Vulcan Cannon (Left-Click or Space) with lead-assisted hit detection
    const firingVulcan = this.mouseFireVulcan || this.keys.has('Space');
    if (firingVulcan && this.gunCooldown <= 0) {
      this.gunCooldown = VULCAN_COOLDOWN;
      hero.gunMuzzle.getWorldPosition(this._muzzlePos);
      this._aimDir.copy(this._fwd);

      // Lead-assist magnetic aim within 10.5 deg cone
      let leadCandidate: FighterJet | null = null;
      let leadBestDot = LEAD_ASSIST_COS;
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.alive) continue;
        this._toBandit.subVectors(b.group.position, this._muzzlePos);
        const dist = this._toBandit.length();
        if (dist < 20 || dist > VULCAN_RANGE) continue;
        const tFlight = dist / VULCAN_MUZZLE_SPEED;
        this._leadPos.copy(b.group.position).addScaledVector(b.velocity, tFlight);
        this._toBandit.subVectors(this._leadPos, this._muzzlePos).normalize();
        const dot = this._toBandit.dot(this._fwd);
        if (dot > leadBestDot) {
          leadBestDot = dot;
          leadCandidate = b;
          this._aimDir.copy(this._toBandit);
        }
      }

      // Blend subtly toward lead solution (keeps tracers feeling natural and accurate)
      if (leadCandidate) {
        this._aimDir.lerp(this._fwd, 0.25).normalize();
      }

      vfx.fireVulcanBurst(hero, this._aimDir, 3);
      if (this.gunAudioCooldown <= 0) {
        this.gunAudioCooldown = VULCAN_AUDIO_COOLDOWN;
        this.callbacks.onSfx?.('sfx_vulcan', 0.52, 0);
      }

      // Hit detection against all alive bandits along aim ray
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.alive) continue;
        this._toBandit.subVectors(b.group.position, this._muzzlePos);
        const proj = this._toBandit.dot(this._aimDir);
        if (proj < 18 || proj > VULCAN_RANGE) continue;

        // Closest point on aim ray to bandit centre
        const perpSq = this._toBandit.lengthSq() - proj * proj;
        const hitRadius = b.role === 'ace' ? VULCAN_HIT_RADIUS + 3 : VULCAN_HIT_RADIUS;
        if (perpSq <= hitRadius * hitRadius) {
          this._hitPos.copy(this._muzzlePos).addScaledVector(this._aimDir, proj);
          this._hitNormal.subVectors(this._hitPos, b.group.position);
          if (this._hitNormal.lengthSq() < 1e-4) {
            this._hitNormal.copy(this._aimDir).negate();
          } else {
            this._hitNormal.normalize();
          }

          vfx.spawnImpactSparks(this._hitPos, this._hitNormal);
          this.hitConfirmFlash = 1.0;
          this._right.set(1, 0, 0).applyQuaternion(this.quat);
          const pan = THREE.MathUtils.clamp(this._toBandit.normalize().dot(this._right), -0.8, 0.8);
          this.callbacks.onHullImpact?.(pan, 0.82);

          b.health -= b.role === 'ace' ? 0.14 : 0.19;
          if (b.health <= 0) {
            this.destroyBandit(b, i, 'VULCAN 20MM', vfx, env, tripIntensity);
          }
          break;
        }
      }
    }

    // 3. AIM-9X Prism Homing Missile Launch (Right-Click or E)
    if (this.queuedMissileLaunch) {
      this.queuedMissileLaunch = false;
      if (this.missileCooldown <= 0 && this.hudState.missilesRemaining > 0) {
        this.missileCooldown = MISSILE_COOLDOWN;
        this.hudState.missilesRemaining--;
        this.missileSideToggle = !this.missileSideToggle;

        hero.getWorldWingtips(this._wingLeft, this._wingRight);
        this._launchOrigin.copy(this.missileSideToggle ? this._wingRight : this._wingLeft);
        this._launchOrigin.y -= 0.7;
        this._launchVel.copy(this._fwd).multiplyScalar(this.speed + 260);

        const target = this.lockedTarget;
        const targetIdx = target ? bandits.indexOf(target) : -1;
        const prism = tripIntensity > 0.25 || this.isMissileLocked;

        vfx.launchMissile(
          `pilot_aim9x_${++this.missileSeq}`,
          this._launchOrigin,
          this._launchVel,
          target,
          prism,
          470,
          (hitPos) => {
            if (target && target.alive && targetIdx >= 0) {
              this.destroyBandit(target, targetIdx, 'AIM-9X PRISM', vfx, env, tripIntensity);
            } else {
              vfx.spawnExplosion(hitPos, 52, false, tripIntensity);
              this.callbacks.onSfx?.('sfx_explosion', 0.75, 0);
            }
          },
        );
        this.callbacks.onSfx?.('sfx_missile', 0.86, this.missileSideToggle ? 0.25 : -0.25);
        this.cameraShake = Math.max(this.cameraShake, 0.24);
      }
    }

    // 4. Decoy Flare Burst (X)
    if (this.queuedFlareBurst) {
      this.queuedFlareBurst = false;
      if (this.flareCooldown <= 0 && this.hudState.flaresRemaining > 0) {
        this.flareCooldown = FLARE_COOLDOWN;
        this.hudState.flaresRemaining--;
        vfx.popDecoyFlares(hero, 10);
        this.callbacks.onSfx?.('sfx_flares', 0.75, 0);

        // Decoy any active incoming enemy missile
        if (this.activeEnemyMissile && this.activeEnemyMissile.alive) {
          this.activeEnemyMissile.target = null;
          this.activeEnemyMissile = null;
          this.incomingThreat = 0;
          this.incomingMissilePos = null;
        }
      }
    }
  }

  private destroyBandit(
    bandit: FighterJet,
    idx: number,
    weapon: 'VULCAN 20MM' | 'AIM-9X PRISM',
    vfx: BayhemVFX,
    env: WorldEnvironment,
    tripIntensity: number,
  ): void {
    if (!bandit.alive) return;
    bandit.alive = false;
    bandit.health = 0;
    bandit.group.visible = false;

    const isAce = bandit.role === 'ace';
    const radius = isAce ? 96 : 64;
    vfx.spawnExplosion(bandit.group.position, radius, isAce, Math.max(tripIntensity, isAce ? 0.8 : 0.25));
    env.triggerOceanShockwave(bandit.group.position, isAce ? 1.0 : 0.6);
    this.callbacks.onShockwave?.(isAce ? 0.95 : 0.55);
    this.callbacks.onSfx?.(isAce ? 'sfx_supernova' : 'sfx_explosion', isAce ? 0.95 : 0.85, 0);

    this.cameraShake = Math.max(this.cameraShake, isAce ? 0.9 : 0.55);
    this.hitConfirmFlash = 1.0;

    // Schedule respawn wave so Pilot Override remains endlessly playable
    const slot = this.banditSlots[idx % this.banditSlots.length];
    slot.respawnTimer = 5.2;

    // Score & ordnance resupply reward
    const pts = isAce ? 1000 : 500;
    this.hudState.kills += 1;
    this.hudState.score += pts;
    this.hudState.missilesRemaining = Math.min(MAX_MISSILES, this.hudState.missilesRemaining + 2);
    this.hudState.flaresRemaining = Math.min(MAX_FLARES, this.hudState.flaresRemaining + 2);
    this.hudState.killFeedText = `SPLASH ${bandit.callsign} · ${weapon} · +${pts}`;
    this.hudState.killFeedAge = 0;

    if (this.lockedTarget === bandit) {
      this.lockedTarget = null;
      this.isMissileLocked = false;
      this.hudState.lockProgress = 0;
    }

    this.callbacks.onKill?.({
      callsign: bandit.callsign,
      weapon,
      kills: this.hudState.kills,
      score: this.hudState.score,
    });
  }

  private stepIncomingThreat(dt: number): void {
    let targetThreat = 0;
    if (this.activeEnemyMissile && this.activeEnemyMissile.alive) {
      const dist = this.activeEnemyMissile.pos.distanceTo(this.pos);
      if (dist < 1200) {
        targetThreat = THREE.MathUtils.clamp(1 - dist / 1200, 0.15, 1.0);
        this._incomingPos.copy(this.activeEnemyMissile.pos);
        this.incomingMissilePos = this._incomingPos;
      } else {
        this.incomingMissilePos = null;
      }
    } else {
      this.activeEnemyMissile = null;
      this.incomingMissilePos = null;
    }
    const rate = targetThreat > this.incomingThreat ? 9.0 : 4.5;
    this.incomingThreat = THREE.MathUtils.lerp(this.incomingThreat, targetThreat, 1 - Math.exp(-dt * rate));
    if (this.incomingThreat < 0.005 && targetThreat === 0) {
      this.incomingThreat = 0;
    }
  }

  private updateCamera(
    rawDt: number,
    realTime: number,
    hero: FighterJet,
    camera: THREE.PerspectiveCamera,
    camMode: CameraMode,
    forceSnap: boolean,
  ): void {
    if (camMode === 'orbit') {
      this.activeCameraTag = 'PILOT ORBIT';
      return;
    }

    this._fwd.set(0, 0, -1).applyQuaternion(this.quat).normalize();
    this._up.set(0, 1, 0).applyQuaternion(this.quat).normalize();
    this._right.set(1, 0, 0).applyQuaternion(this.quat).normalize();

    const speedNorm = THREE.MathUtils.clamp((this.speed - 125) / 170, 0, 1);

    if (camMode === 'cockpit') {
      this.activeCameraTag = 'PILOT COCKPIT';
      hero.cockpitAnchor.getWorldPosition(this._cockpitPos);
      this._desiredCamPos.copy(this._cockpitPos);
      if (this.cameraShake > 0.01) {
        this._desiredCamPos.addScaledVector(this._right, Math.sin(realTime * 48) * this.cameraShake * 0.14);
        this._desiredCamPos.addScaledVector(this._up, Math.cos(realTime * 57) * this.cameraShake * 0.12);
      }
      this._desiredCamLook.copy(this._cockpitPos).addScaledVector(this._fwd, 320);
      camera.position.copy(this._desiredCamPos);
      camera.up.copy(this._up);
      camera.lookAt(this._desiredCamLook);
      const targetFov = 70 + speedNorm * 10;
      if (Math.abs(camera.fov - targetFov) > 0.05) {
        camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, forceSnap ? 1 : 0.18);
        camera.updateProjectionMatrix();
      }
      this.camInitialised = true;
      return;
    }

    // Dynamic arcade chase camera (default for auto / chase / cinematic in Pilot Override)
    this.activeCameraTag = 'PILOT OVERRIDE';
    const trailDist = 17.5 + speedNorm * 4.5 + (this.hudState.afterburner ? 2.8 : 0);
    const liftDist = 4.9 + Math.max(0, this.heroAoA) * 3.0;

    this._desiredCamPos
      .copy(this.pos)
      .addScaledVector(this._fwd, -trailDist)
      .addScaledVector(this._up, liftDist)
      .addScaledVector(this._right, -this.rollRate * 0.95);

    if (this._desiredCamPos.y < 6.0) {
      this._desiredCamPos.y = 6.0;
    }

    this._desiredCamLook.copy(this.pos).addScaledVector(this._fwd, 130);
    // Blend 35% of jet roll into camera up for exhilarating dogfight horizon tilt
    this._desiredCamUp.copy(this._worldUp).lerp(this._up, 0.35).normalize();

    if (forceSnap || !this.camInitialised) {
      this.camPos.copy(this._desiredCamPos);
      this.camLook.copy(this._desiredCamLook);
      this.camUp.copy(this._desiredCamUp);
      this.camInitialised = true;
    } else {
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
      const posAlpha = 1 - Math.exp(-dt * 14.0);
      const lookAlpha = 1 - Math.exp(-dt * 18.0);
      this.camPos.lerp(this._desiredCamPos, posAlpha);
      this.camLook.lerp(this._desiredCamLook, lookAlpha);
      this.camUp.lerp(this._desiredCamUp, 1 - Math.exp(-dt * 9.0)).normalize();
    }

    camera.position.copy(this.camPos);
    if (this.cameraShake > 0.01) {
      camera.position.x += Math.sin(realTime * 46) * this.cameraShake * 0.45;
      camera.position.y += Math.cos(realTime * 53) * this.cameraShake * 0.38;
    }
    camera.position.y = Math.max(5.5, camera.position.y);
    camera.up.copy(this.camUp);
    camera.lookAt(this.camLook);

    const targetFov = 64 + speedNorm * 11 + (this.hudState.afterburner ? 4.5 : 0);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, forceSnap ? 1 : 0.14);
      camera.updateProjectionMatrix();
    }
  }

  private syncHudState(bandits: FighterJet[]): void {
    let alive = 0;
    for (let i = 0; i < bandits.length; i++) {
      if (bandits[i].alive) alive++;
    }
    this.hudState.active = this.active;
    this.hudState.throttle = this.throttle;
    this.hudState.missileCooldown = this.missileCooldown;
    this.hudState.flareCooldown = this.flareCooldown;
    this.hudState.activeBandits = alive;
  }
}
