import { ITEM_BOOST, ITEM_NONE, RULES, RUN, type ItemType, type Team } from './constants';
import { collideCircle, groundAt, heightAt, inMudZone } from './map';
import { clamp, wrapAngle } from './math';

export interface RunnerInput {
  /** Strafe axis: +1 right, -1 left. */
  mx: number;
  /** Forward axis: +1 forward, -1 back. */
  mz: number;
  yaw: number;
  pitch: number;
  sprint: boolean;
  jump: boolean;
  /** Lunge pressed since the last step. */
  lunge: boolean;
  /** Use the held item, pressed since the last step. */
  use: boolean;
}

export const NO_INPUT: RunnerInput = { mx: 0, mz: 0, yaw: 0, pitch: 0, sprint: false, jump: false, lunge: false, use: false };

/** Everything stepRunner reads or writes. The server also sets stuck, immune, item, carry and frozen directly. */
export interface RunnerState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  stamina: number;
  grounded: boolean;
  /** Ran out of stamina; sprint stays locked until staminaUnlock. */
  tired: boolean;
  /** Set by the server during countdowns and celebrations: no movement. */
  frozen: boolean;
  sprinting: boolean;
  /** Seconds left in the current lunge burst, and until the next lunge is allowed. */
  lunge: number;
  lungeCd: number;
  lx: number; lz: number;
  /** Seconds left stuck in the mud. */
  stuck: number;
  boost: number;
  /** Seconds of tag immunity left. */
  immune: number;
  item: ItemType;
  /** Team whose flag this runner carries, or -1. */
  carry: -1 | Team;
  team: Team;
}

export interface Puddle { x: number; z: number; r: number; team: Team }
export interface StepContext { puddles: readonly Puddle[] }

export const EV_JUMP = 1, EV_LAND = 2, EV_LUNGE = 4, EV_BOOST = 8, EV_THROW = 16;

export function createRunner(team: Team, x: number, z: number, yaw: number): RunnerState {
  return {
    x, y: heightAt(x, z), z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, stamina: 1, grounded: true, tired: false, frozen: false,
    sprinting: false, lunge: 0, lungeCd: 0, lx: 0, lz: -1, stuck: 0, boost: 0, immune: 0, item: ITEM_NONE, carry: -1, team,
  };
}

export const cloneRunner = (s: RunnerState): RunnerState => ({ ...s });

/** Mud puddles slow everyone who runs into them, the thrower's own team included. */
export function inPuddle(s: { x: number; z: number }, puddles: readonly Puddle[]): boolean {
  for (const p of puddles) if (Math.hypot(s.x - p.x, s.z - p.z) < p.r) return true;
  return false;
}

/** True if the runner stands on terrain inside the creek mud (bridges keep you out of it). */
export const inMud = (s: { x: number; y: number; z: number }) => inMudZone(s.x, s.z) && s.y <= heightAt(s.x, s.z) + 0.05;

/** Speed multiplier from carrying, boost, mud and puddles. */
export function speedMult(s: RunnerState, puddle: boolean): number {
  let m = 1;
  if (s.carry >= 0) m *= RUN.carryMult;
  if (s.boost > 0) m *= RUN.boostMult;
  if (inMud(s)) m *= RUN.mudMult;
  if (puddle) m *= RUN.puddleMult;
  return m;
}

/** Advance one runner by dt. Deterministic: the client replays it exactly for prediction. Returns EV_* bits. */
export function stepRunner(s: RunnerState, inp: RunnerInput, dt: number, ctx: StepContext): number {
  let ev = 0;
  s.yaw = wrapAngle(inp.yaw);
  s.pitch = clamp(inp.pitch, -1.5, 1.5);
  s.lungeCd = Math.max(0, s.lungeCd - dt);
  s.boost = Math.max(0, s.boost - dt);
  s.immune = Math.max(0, s.immune - dt);
  if (s.stuck > 0) {
    s.stuck = Math.max(0, s.stuck - dt);
    // Climbing out of the mud: a moment of tag immunity to escape.
    if (s.stuck === 0) s.immune = RULES.immuneAfter;
  }
  const locked = s.stuck > 0 || s.frozen;

  if (inp.use && !locked && s.item !== ITEM_NONE) {
    ev |= s.item === ITEM_BOOST ? EV_BOOST : EV_THROW;
    if (s.item === ITEM_BOOST) s.boost = RULES.boostTime;
    s.item = ITEM_NONE;
  }

  const puddle = inPuddle(s, ctx.puddles);
  const mult = speedMult(s, puddle);

  let mx = clamp(inp.mx, -1, 1), mz = clamp(inp.mz, -1, 1);
  const ml = Math.hypot(mx, mz);
  if (ml > 1) { mx /= ml; mz /= ml; }
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  // Forward (-sin, -cos), right (cos, -sin).
  const wx = -sin * mz + cos * mx, wz = -cos * mz - sin * mx;

  const boosted = s.boost > 0;
  s.sprinting = !locked && inp.sprint && mz > 0.3 && !s.tired && !puddle && ml > 0.1;
  if (s.sprinting && !boosted) {
    s.stamina -= RUN.staminaDrain * dt;
    if (s.stamina <= 0) { s.stamina = 0; s.tired = true; s.sprinting = false; }
  } else if (!s.sprinting) {
    s.stamina = Math.min(1, s.stamina + RUN.staminaRegen * dt);
    if (s.tired && s.stamina >= RUN.staminaUnlock) s.tired = false;
  }

  if (inp.lunge && !locked && s.lungeCd <= 0) {
    s.lunge = RUN.lungeTime;
    s.lungeCd = RUN.lungeCooldown;
    s.lx = -sin; s.lz = -cos;
    ev |= EV_LUNGE;
  }

  if (locked) {
    s.lunge = 0;
    s.vx = 0; s.vz = 0;
  } else if (s.lunge > 0) {
    const sp = RUN.lungeSpeed * (puddle || inMud(s) ? 0.7 : 1) * (boosted ? 1.15 : 1);
    s.vx = s.lx * sp; s.vz = s.lz * sp;
    s.lunge = Math.max(0, s.lunge - dt);
  } else if (s.grounded || ml > 0.1) {
    // Air control only steers; with no input you keep your momentum in the air.
    const max = (s.sprinting ? RUN.sprint : RUN.walk) * mult;
    const tvx = wx * max, tvz = wz * max;
    const dvx = tvx - s.vx, dvz = tvz - s.vz, d = Math.hypot(dvx, dvz);
    const step = (s.grounded ? RUN.accelGround : RUN.accelAir) * dt;
    if (d <= step) { s.vx = tvx; s.vz = tvz; }
    else { s.vx += (dvx / d) * step; s.vz += (dvz / d) * step; }
  }

  if (inp.jump && s.grounded && !locked && !puddle) {
    s.vy = RUN.jumpSpeed;
    s.grounded = false;
    ev |= EV_JUMP;
  }
  s.vy -= RUN.gravity * dt;

  const pos = { x: s.x + s.vx * dt, z: s.z + s.vz * dt, vx: s.vx, vz: s.vz };
  collideCircle(pos, s.y, RUN.radius);
  s.x = pos.x; s.z = pos.z; s.vx = pos.vx; s.vz = pos.vz;

  const ny = s.y + s.vy * dt;
  const ground = groundAt(s.x, s.z, s.y).y;
  if (ny <= ground) {
    if (!s.grounded && s.vy < -3) ev |= EV_LAND;
    s.y = ground; s.vy = 0; s.grounded = true;
  } else if (s.grounded && s.vy <= 0 && ny - ground < RUN.stepDown) {
    s.y = ground; s.vy = 0;
  } else {
    s.y = ny; s.grounded = false;
  }
  return ev;
}
