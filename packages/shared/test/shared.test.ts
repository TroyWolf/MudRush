import { describe, expect, it } from 'vitest';
import {
  DT, FIELD, MAP, RUN, RULES, ITEM_BOMB, ITEM_BOOST, EV_BOOST, EV_JUMP, EV_LUNGE, EV_THROW, NO_INPUT,
  createRunner, cloneRunner, stepRunner, heightAt, groundAt, solidAt, teamSideAt, spawnPoint, baseOf,
  canTagAt, inTagReach, encodeRunner, decodeRunner, inputToMsg, msgToInput, bombLaunch, stepBomb,
  type RunnerInput, type RunnerState, type Bomb, type StepContext,
} from '../src';

const ctx: StepContext = { puddles: [] };
const fwd = (yaw: number, extra: Partial<RunnerInput> = {}): RunnerInput => ({ ...NO_INPUT, mz: 1, yaw, ...extra });
const run = (s: RunnerState, inp: RunnerInput, ticks: number, c = ctx) => { let ev = 0; for (let i = 0; i < ticks; i++) ev |= stepRunner(s, inp, DT, c); return ev; };
const FACE_PX = -Math.PI / 2; // facing +X

describe('field', () => {
  it('is mirror symmetric', () => {
    for (const [x, z] of [[10, 3], [33, -12], [56, 0], [2, 20]]) expect(heightAt(x, z)).toBeCloseTo(heightAt(-x, z), 9);
    const left = MAP.boxes.filter((b) => b.x < 0).length, right = MAP.boxes.filter((b) => b.x > 0).length;
    expect(left).toBe(right);
  });

  it('keeps spawns, flags and pads clear of obstacles', () => {
    const pts = [baseOf(0), baseOf(1), ...MAP.pads];
    for (const t of [0, 1] as const) for (let i = 0; i < 9; i++) pts.push(spawnPoint(t, i));
    for (const p of pts) {
      const g = heightAt(p.x, p.z);
      for (const [dx, dz] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]]) expect(solidAt(p.x + dx, g + 0.5, p.z + dz)).toBe(false);
    }
  });

  it('assigns halves', () => {
    expect(teamSideAt(-5)).toBe(0);
    expect(teamSideAt(5)).toBe(1);
  });
});

describe('runner movement', () => {
  it('runs, sprints faster, and drains then recovers stamina', () => {
    const a = createRunner(0, -40, 0, FACE_PX);
    run(a, fwd(FACE_PX), 30);
    expect(Math.hypot(a.vx, a.vz)).toBeCloseTo(RUN.walk, 1);
    const b = createRunner(0, -40, 0, FACE_PX);
    run(b, fwd(FACE_PX, { sprint: true }), 30);
    expect(Math.hypot(b.vx, b.vz)).toBeGreaterThan(RUN.sprint * 0.9);
    expect(b.stamina).toBeLessThan(1);
    run(b, fwd(FACE_PX, { sprint: true }), 30 * 4);
    expect(b.tired).toBe(true);
    run(b, NO_INPUT, 30 * 2);
    expect(b.tired).toBe(false);
  });

  it('is deterministic', () => {
    const a = createRunner(1, 30, 5, 0), b = cloneRunner(a);
    const seq: RunnerInput[] = [];
    for (let i = 0; i < 200; i++) seq.push({ ...NO_INPUT, mz: i % 50 < 40 ? 1 : 0, mx: Math.sin(i * 0.1), yaw: i * 0.03, sprint: i % 7 < 4, jump: i % 33 === 0, lunge: i % 45 === 0 });
    for (const inp of seq) { stepRunner(a, inp, DT, ctx); stepRunner(b, inp, DT, ctx); }
    expect(a).toEqual(b);
  });

  it('jumps and lands', () => {
    const s = createRunner(0, -40, 0, 0);
    run(s, NO_INPUT, 5);
    const ev = stepRunner(s, { ...NO_INPUT, jump: true }, DT, ctx);
    expect(ev & EV_JUMP).toBeTruthy();
    expect(s.grounded).toBe(false);
    run(s, NO_INPUT, 30);
    expect(s.grounded).toBe(true);
  });

  it('is blocked by a barn wall but can walk through the door', () => {
    const wall = MAP.boxes.find((b) => b.kind === 'wall' && b.x < 0 && b.hx > 1)!; // long north/south wall
    const s = createRunner(0, wall.x, wall.z - 3, Math.PI); // facing +Z toward the wall
    run(s, fwd(Math.PI), 60);
    expect(s.z).toBeLessThan(wall.z - wall.hz);
    // Door: run along x through the barn's center line.
    const barn = MAP.barns.find((b) => b.x < 0)!;
    const t = createRunner(0, barn.x - barn.hx - 3, barn.z, FACE_PX);
    run(t, fwd(FACE_PX), 120);
    expect(t.x).toBeGreaterThan(barn.x + barn.hx + 1);
  });

  it('can jump onto a hay bale and stand on it', () => {
    const bale = MAP.boxes.find((b) => b.kind === 'hay' && b.x < 0)!;
    const s = createRunner(0, bale.x - bale.hx - 1.2, bale.z, FACE_PX);
    for (let i = 0; i < 60 && !(s.grounded && s.y > bale.top - 0.01); i++) stepRunner(s, fwd(FACE_PX, { jump: true }), DT, ctx);
    run(s, NO_INPUT, 20);
    expect(s.y).toBeCloseTo(bale.top, 3);
    expect(groundAt(s.x, s.z, s.y).onBox).toBe(true);
  });

  it('lunges with a cooldown', () => {
    const s = createRunner(0, -40, 0, FACE_PX);
    run(s, NO_INPUT, 3);
    expect(stepRunner(s, { ...NO_INPUT, yaw: FACE_PX, lunge: true }, DT, ctx) & EV_LUNGE).toBeTruthy();
    expect(s.vx).toBeCloseTo(RUN.lungeSpeed, 3);
    expect(stepRunner(s, { ...NO_INPUT, yaw: FACE_PX, lunge: true }, DT, ctx) & EV_LUNGE).toBeFalsy();
    run(s, NO_INPUT, 31);
    expect(stepRunner(s, { ...NO_INPUT, yaw: FACE_PX, lunge: true }, DT, ctx) & EV_LUNGE).toBeTruthy();
  });

  it('cannot move while stuck, and the timer runs out', () => {
    const s = createRunner(0, -40, 0, FACE_PX);
    s.stuck = RULES.stuckTime;
    run(s, fwd(FACE_PX, { sprint: true, jump: true, lunge: true }), 30 * 4);
    expect(s.x).toBeCloseTo(-40, 6);
    run(s, fwd(FACE_PX), 31);
    expect(s.stuck).toBe(0);
    expect(s.x).toBeGreaterThan(-40);
  });

  it('is slowed by creek mud and by puddles, whoever threw them', () => {
    const s = createRunner(0, 0.5, 10, Math.PI);
    run(s, fwd(Math.PI), 20);
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(RUN.walk * RUN.mudMult, 1);
    const puddles = [{ x: -40, z: 0, r: RULES.puddleRadius, team: 1 as const }];
    const red = createRunner(0, -40, 0, 0), blue = createRunner(1, -40, 0, 0);
    run(red, fwd(0), 10, { puddles }); run(blue, fwd(0), 10, { puddles });
    expect(Math.hypot(red.vx, red.vz)).toBeCloseTo(RUN.walk * RUN.puddleMult, 1);
    expect(Math.hypot(blue.vx, blue.vz)).toBeCloseTo(RUN.walk * RUN.puddleMult, 1);
  });

  it('uses items: boost speeds you up, bomb raises a throw event', () => {
    const s = createRunner(0, -40, 0, FACE_PX);
    s.item = ITEM_BOOST;
    expect(stepRunner(s, fwd(FACE_PX, { use: true }), DT, ctx) & EV_BOOST).toBeTruthy();
    run(s, fwd(FACE_PX), 30);
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(RUN.walk * RUN.boostMult, 1);
    s.item = ITEM_BOMB;
    expect(stepRunner(s, fwd(FACE_PX, { use: true }), DT, ctx) & EV_THROW).toBeTruthy();
    expect(s.item).toBe(0);
  });
});

describe('rules', () => {
  it('tags only on the home half, or the carrier of your flag anywhere', () => {
    expect(canTagAt(0, { x: -10, carry: -1 })).toBe(true);
    expect(canTagAt(0, { x: 10, carry: -1 })).toBe(false);
    expect(canTagAt(0, { x: 10, carry: 0 })).toBe(true);
    expect(canTagAt(1, { x: -10, carry: 0 })).toBe(false);
  });

  it('checks reach and facing', () => {
    const t = { x: 0, y: 0, z: 0, yaw: 0 }; // facing -Z
    expect(inTagReach(t, { x: 0, y: 0, z: -1.5 })).toBe(true);
    expect(inTagReach(t, { x: 0, y: 0, z: 1.5 })).toBe(false);
    expect(inTagReach(t, { x: 0, y: 0, z: 0.8 })).toBe(true);
    expect(inTagReach(t, { x: 0, y: 0, z: -2.0 })).toBe(false);
  });
});

describe('protocol and bombs', () => {
  it('round-trips runners and inputs', () => {
    const s = createRunner(1, 12.3456, -7.89, 1.234);
    s.carry = 0; s.item = ITEM_BOMB; s.stuck = 2.5;
    const d = decodeRunner(JSON.parse(JSON.stringify(encodeRunner(7, s))));
    expect(d.id).toBe(7);
    expect(d.s.team).toBe(1);
    expect(d.s.carry).toBe(0);
    expect(d.s.item).toBe(ITEM_BOMB);
    expect(d.s.x).toBeCloseTo(12.346, 3);
    const inp = { ...NO_INPUT, mz: 1, mx: -1, yaw: 0.5, pitch: -0.2, sprint: true, lunge: true };
    expect(msgToInput(inputToMsg(3, inp) as never)).toEqual(inp);
  });

  it('lands a thrown bomb in front of the thrower', () => {
    const s = createRunner(0, -40, 0, FACE_PX);
    const l = bombLaunch(s);
    const b: Bomb = { id: 1, owner: 1, team: 0, ...l, age: 0 };
    let hit = null;
    for (let i = 0; i < 90 && !hit; i++) hit = stepBomb(b, DT);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeGreaterThan(-40 + 8);
    expect(Math.abs(hit!.x)).toBeLessThan(FIELD.halfX);
  });
});
