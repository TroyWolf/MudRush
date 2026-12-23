import { RUN, type Team } from './constants';
import { groundAt, solidAt } from './map';
import { dirFromYawPitch } from './math';
import type { RunnerState } from './runner';

export interface Bomb { id: number; owner: number; team: Team; x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number }

export const BOMB_SPEED = 17;
export const BOMB_GRAVITY = 20;

/** Launch position and velocity of a mud bomb thrown by a runner: slightly above the aim, carrying some of the runner's speed. */
export function bombLaunch(s: RunnerState): { x: number; y: number; z: number; vx: number; vy: number; vz: number } {
  const d = dirFromYawPitch(s.yaw, Math.min(1.2, s.pitch + 0.22));
  return {
    x: s.x + d.x * 0.6, y: s.y + RUN.eye - 0.15, z: s.z + d.z * 0.6,
    vx: d.x * BOMB_SPEED + s.vx * 0.5, vy: d.y * BOMB_SPEED + 1.5, vz: d.z * BOMB_SPEED + s.vz * 0.5,
  };
}

/** Advance a bomb. Returns the landing point once it hits the ground or an obstacle, else null. */
export function stepBomb(b: Bomb, dt: number): { x: number; y: number; z: number } | null {
  b.age += dt;
  b.vy -= BOMB_GRAVITY * dt;
  const nx = b.x + b.vx * dt, ny = b.y + b.vy * dt, nz = b.z + b.vz * dt;
  if (solidAt(nx, ny, nz)) {
    // Hit the side of something: splat down at the last free spot.
    return { x: b.x, y: groundAt(b.x, b.z, b.y).y, z: b.z };
  }
  b.x = nx; b.y = ny; b.z = nz;
  const g = groundAt(nx, nz, ny + 0.3).y;
  if (ny <= g) return { x: nx, y: g, z: nz };
  return null;
}
