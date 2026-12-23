import { FIELD, ITEM_BOMB, ITEM_BOOST, RUN, type ItemType, type Team } from './constants';
import { clamp } from './math';

export type BoxKind = 'hay' | 'crate' | 'fence' | 'wall' | 'bridge';
export type CylKind = 'tree';

/** Axis-aligned box. `top` is an absolute height; boxes reach down into the ground. */
export interface Box { kind: BoxKind; x: number; z: number; hx: number; hz: number; top: number }
/** Vertical cylinder (tree trunk). Cannot be climbed. */
export interface Cyl { kind: CylKind; x: number; z: number; r: number; top: number }
export interface PadDef { x: number; z: number; type: ItemType }
/** Decorative barn, drawn by the client around its wall boxes. */
export interface Barn { x: number; z: number; hx: number; hz: number; height: number }

const smooth = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

/** Terrain height. Mirror symmetric across x = 0, so both teams get the same field. */
export function heightAt(x: number, z: number): number {
  const ax = Math.abs(x);
  // Gentle rolling meadow, flattened near the creek banks.
  let h = (0.45 * Math.sin(ax * 0.09 + 0.6) * Math.cos(z * 0.12) + 0.3 * Math.sin(z * 0.07 + ax * 0.05)) * smooth((ax - 4) / 8);
  // Raised base plateau around each flag stand.
  const db = Math.hypot(ax - FIELD.baseX, z);
  const plateau = smooth(1 - (db - FIELD.baseRadius) / 6);
  h = h * (1 - plateau) + 1.0 * plateau;
  // Creek bed along the midline.
  const creek = smooth(1 - (ax - 1.6) / 2.4);
  h = h * (1 - creek) - 0.5 * creek;
  // Low berm along the sidelines and end lines.
  const edge = Math.max(Math.abs(z) - (FIELD.halfZ - 3), ax - (FIELD.halfX - 3), 0);
  const e = Math.min(edge, 4);
  return h + e * e * 0.12;
}

/** Which team's home half a point is on: 0 (x < 0), 1 (x > 0), or -1 exactly on the midline. */
export const teamSideAt = (x: number): Team | -1 => (x < 0 ? 0 : x > 0 ? 1 : -1);

export const inMudZone = (x: number, z: number) => Math.abs(x) < FIELD.mudHalf && Math.abs(z) < FIELD.halfZ;

/** Flag stand (and capture zone) position for a team. */
export const baseOf = (team: Team) => ({ x: team === 0 ? -FIELD.baseX : FIELD.baseX, z: 0 });

export interface FieldMap {
  boxes: Box[];
  cyls: Cyl[];
  pads: PadDef[];
  barns: Barn[];
}

function buildField(): FieldMap {
  const boxes: Box[] = [];
  const cyls: Cyl[] = [];
  const pads: PadDef[] = [];
  const barns: Barn[] = [];
  /** Height of the ground under a footprint (its highest corner), so boxes never float. */
  const baseH = (x: number, z: number, hx: number, hz: number) =>
    Math.max(heightAt(x - hx, z - hz), heightAt(x + hx, z - hz), heightAt(x - hx, z + hz), heightAt(x + hx, z + hz), heightAt(x, z));

  // The Red half (x < 0) is described once and mirrored onto the Blue half.
  const half: { kind: BoxKind; x: number; z: number; hx: number; hz: number; h: number }[] = [];
  const hay = (x: number, z: number, alongZ = false) => half.push({ kind: 'hay', x, z, hx: alongZ ? 0.6 : 1.2, hz: alongZ ? 1.2 : 0.6, h: 1.1 });
  const crate = (x: number, z: number, h = 1.1, s = 0.6) => half.push({ kind: 'crate', x, z, hx: s, hz: s, h });
  const fence = (x: number, z: number, len: number, alongZ = false) =>
    half.push({ kind: 'fence', x, z, hx: alongZ ? 0.08 : len / 2, hz: alongZ ? len / 2 : 0.08, h: 1.0 });

  // Base defenses: hay bales screening the flag.
  hay(-47, 6, true); hay(-47, -6, true);
  hay(-51, 12); hay(-51, -12);
  crate(-60, 8); crate(-60, -8);
  // Lookout crates: a low step and a tall perch.
  crate(-31, 13, 1.1, 0.7); crate(-29.6, 13, 2.1, 0.7);
  crate(-41, -27, 1.1); crate(-42.2, -27, 1.1);
  // Midfield fences you can hop.
  fence(-21, 27, 12); fence(-19, -29, 10); fence(-25, 2, 9, true);
  fence(-45, 21, 8, true); fence(-45, -20, 8, true);
  // Cover near the creek.
  crate(-7, 9); crate(-6.5, -10); crate(-9, 2.5, 1.1, 0.55); hay(-11, -3, true);
  hay(-15, 20); hay(-15, -22, true);

  // Barn: you can run straight through its doors.
  const barn = { x: -34, z: -14, hx: 5, hz: 3.5, height: 3.6 };
  const t = 0.18, door = 1.6;
  half.push({ kind: 'wall', x: barn.x, z: barn.z - barn.hz, hx: barn.hx, hz: t, h: barn.height });
  half.push({ kind: 'wall', x: barn.x, z: barn.z + barn.hz, hx: barn.hx, hz: t, h: barn.height });
  for (const sx of [-1, 1]) {
    const seg = (barn.hz - door) / 2;
    for (const sz of [-1, 1])
      half.push({ kind: 'wall', x: barn.x + sx * barn.hx, z: barn.z + sz * (door + seg), hx: t, hz: seg, h: barn.height });
  }

  for (const b of half) {
    for (const mirror of [1, -1]) {
      const x = b.x * mirror;
      boxes.push({ kind: b.kind, x, z: b.z, hx: b.hx, hz: b.hz, top: baseH(x, b.z, b.hx, b.hz) + b.h });
    }
  }
  for (const mirror of [1, -1]) barns.push({ ...barn, x: barn.x * mirror });

  // Plank bridges over the creek (shared, so not mirrored).
  for (const [z, w] of [[0, 1.8], [20, 1.3], [-20, 1.3]] as const)
    boxes.push({ kind: 'bridge', x: 0, z, hx: 4.4, hz: w, top: 0.14 });

  const trees: [number, number][] = [
    [-40, 24], [-37.5, 27.5], [-26, 7], [-22, -23], [-53, -23], [-53, 25], [-14, 15], [-12, -17], [-30, -31], [-59, 31], [-59, -31], [-35, 3],
  ];
  for (const [x, z] of trees) for (const m of [1, -1]) cyls.push({ kind: 'tree', x: x * m, z, r: 0.45, top: 99 });

  for (const m of [1, -1]) {
    pads.push({ x: -24 * m, z: 17, type: ITEM_BOOST });
    pads.push({ x: -19 * m, z: -12, type: ITEM_BOMB });
  }
  return { boxes, cyls, pads, barns };
}

export const MAP: FieldMap = buildField();

/** Height of the surface a runner whose feet are at `feetY` would stand on at (x, z): terrain or a box top within step reach. */
export function groundAt(x: number, z: number, feetY: number): { y: number; onBox: boolean } {
  let y = heightAt(x, z), onBox = false;
  const inflate = RUN.radius * 0.5;
  for (const b of MAP.boxes) {
    if (b.top <= y || b.top > feetY + RUN.step) continue;
    if (Math.abs(x - b.x) <= b.hx + inflate && Math.abs(z - b.z) <= b.hz + inflate) { y = b.top; onBox = true; }
  }
  return { y, onBox };
}

/**
 * Push a circle of radius r out of every obstacle that blocks a runner whose feet are at feetY.
 * Velocity components into a surface are removed. Mutates and returns pos.
 */
export function collideCircle(pos: { x: number; z: number; vx: number; vz: number }, feetY: number, r: number) {
  for (let iter = 0; iter < 2; iter++) {
    for (const b of MAP.boxes) {
      if (b.top <= feetY + RUN.step) continue;
      if (Math.abs(pos.x - b.x) > b.hx + r || Math.abs(pos.z - b.z) > b.hz + r) continue;
      const cx = clamp(pos.x, b.x - b.hx, b.x + b.hx), cz = clamp(pos.z, b.z - b.hz, b.z + b.hz);
      let dx = pos.x - cx, dz = pos.z - cz;
      let d = Math.hypot(dx, dz);
      if (d >= r) continue;
      let push: number;
      if (d < 1e-6) {
        // Center inside the box: leave along the shallowest axis.
        const px = b.hx - Math.abs(pos.x - b.x), pz = b.hz - Math.abs(pos.z - b.z);
        if (px < pz) { dx = Math.sign(pos.x - b.x) || 1; dz = 0; push = px + r; }
        else { dx = 0; dz = Math.sign(pos.z - b.z) || 1; push = pz + r; }
        d = 1;
      } else push = r - d;
      const nx = dx / d, nz = dz / d;
      pos.x += nx * push; pos.z += nz * push;
      const vn = pos.vx * nx + pos.vz * nz;
      if (vn < 0) { pos.vx -= vn * nx; pos.vz -= vn * nz; }
    }
    for (const c of MAP.cyls) {
      const dx = pos.x - c.x, dz = pos.z - c.z, d = Math.hypot(dx, dz), min = r + c.r;
      if (d >= min || d < 1e-6) continue;
      const nx = dx / d, nz = dz / d;
      pos.x += nx * (min - d); pos.z += nz * (min - d);
      const vn = pos.vx * nx + pos.vz * nz;
      if (vn < 0) { pos.vx -= vn * nx; pos.vz -= vn * nz; }
    }
  }
  const lx = FIELD.halfX - 0.5, lz = FIELD.halfZ - 0.5;
  if (pos.x < -lx) { pos.x = -lx; pos.vx = Math.max(0, pos.vx); }
  if (pos.x > lx) { pos.x = lx; pos.vx = Math.min(0, pos.vx); }
  if (pos.z < -lz) { pos.z = -lz; pos.vz = Math.max(0, pos.vz); }
  if (pos.z > lz) { pos.z = lz; pos.vz = Math.min(0, pos.vz); }
  return pos;
}

/** True if a point is inside a solid obstacle at height y (used for bomb impacts). */
export function solidAt(x: number, y: number, z: number): boolean {
  for (const b of MAP.boxes) if (y < b.top && Math.abs(x - b.x) < b.hx && Math.abs(z - b.z) < b.hz) return true;
  for (const c of MAP.cyls) if (y < c.top && Math.hypot(x - c.x, z - c.z) < c.r + 0.15) return true;
  return false;
}

/** Spawn points for a team at the start of each point: a line behind the flag, facing the field. */
export function spawnPoint(team: Team, slot: number): { x: number; z: number; yaw: number } {
  const offsets = [0, 3, -3, 6, -6, 1.5, -1.5, 4.5, -4.5];
  const z = offsets[slot % offsets.length];
  const x = team === 0 ? -FIELD.spawnX : FIELD.spawnX;
  // Yaw: forward is -Z, so facing +X is -PI/2 and facing -X is +PI/2.
  return { x, z, yaw: team === 0 ? -Math.PI / 2 : Math.PI / 2 };
}
