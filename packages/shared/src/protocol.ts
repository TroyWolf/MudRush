import type { ItemType, Team } from './constants';
import type { RunnerInput, RunnerState } from './runner';
import type { FlagState } from './rules';

export type V3 = [number, number, number];
export type Phase = 'waiting' | 'countdown' | 'play' | 'celebrate' | 'end';

// Client -> server
export type ClientMsg =
  | { t: 'join'; name: string; team?: 'auto' | 0 | 1; /** Players per team, bots filling empty spots. Used when the first human joins. */ teamSize?: number }
  | { t: 'input'; seq: number; mx: number; mz: number; yw: number; pt: number; b: number }
  | { t: 'help' }
  | { t: 'ping'; c: number; rtt?: number };

export interface PlayerInfo {
  id: number;
  name: string;
  team: Team;
  num: number;
  tags: number;
  rescues: number;
  caps: number;
  grabs: number;
  bot: boolean;
}

/** lockTick: a just-dropped flag can't be touched until this tick (the fumble). */
export interface FlagInfo { state: FlagState; carrier: number; x: number; y: number; z: number; returnTick: number; lockTick: number }
export interface PuddleInfo { id: number; x: number; y: number; z: number; r: number; team: Team; expireTick: number }

/** Match state, included in every snapshot. */
export interface GameInfo {
  phase: Phase;
  /** Tick when the current phase ends (countdown, celebrate, end), or 0. */
  phaseEnd: number;
  /** Seconds of match clock left; negative means overtime. */
  clock: number;
  overtime: boolean;
  score: [number, number];
  flags: [FlagInfo, FlagInfo];
  /** Tick each pad becomes ready again (0 = ready now). */
  pads: number[];
  puddles: PuddleInfo[];
}

export interface Award { title: string; id: number; value: number }

// Server -> client
export type ServerMsg =
  | { t: 'welcome'; id: number; team: Team; tick: number }
  | { t: 'full'; reason: string }
  | { t: 'snap'; tick: number; ack: number; p: number[][]; g: GameInfo }
  | { t: 'roster'; list: PlayerInfo[] }
  | { t: 'tag'; by: number; target: number; p: V3 }
  | { t: 'rescue'; by: number; target: number }
  | { t: 'grab'; id: number; flag: Team }
  | { t: 'drop'; flag: Team; p: V3 }
  | { t: 'return'; flag: Team; by: number }
  | { t: 'capture'; id: number; team: Team; score: [number, number] }
  | { t: 'practiceCapture'; id: number }
  | { t: 'pickup'; id: number; pad: number; item: ItemType }
  | { t: 'boost'; id: number }
  | { t: 'bomb'; id: number; owner: number; team: Team; p: V3; v: V3 }
  | { t: 'splat'; id: number; puddle: PuddleInfo }
  | { t: 'help'; id: number }
  | { t: 'phase'; phase: Phase; overtime: boolean }
  | { t: 'matchEnd'; winner: Team | -1; score: [number, number]; awards: Award[] }
  | { t: 'pong'; c: number; tick: number };

export const IN_SPRINT = 1, IN_JUMP = 2, IN_LUNGE = 4, IN_USE = 8;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const inputToMsg = (seq: number, i: RunnerInput): ClientMsg => ({
  t: 'input', seq, mx: r3(i.mx), mz: r3(i.mz), yw: r4(i.yaw), pt: r4(i.pitch),
  b: (i.sprint ? IN_SPRINT : 0) | (i.jump ? IN_JUMP : 0) | (i.lunge ? IN_LUNGE : 0) | (i.use ? IN_USE : 0),
});

export function msgToInput(m: Extract<ClientMsg, { t: 'input' }>): RunnerInput {
  const b = num(m.b) | 0;
  return {
    mx: Math.max(-1, Math.min(1, num(m.mx))), mz: Math.max(-1, Math.min(1, num(m.mz))), yaw: num(m.yw), pitch: num(m.pt),
    sprint: (b & IN_SPRINT) !== 0, jump: (b & IN_JUMP) !== 0, lunge: (b & IN_LUNGE) !== 0, use: (b & IN_USE) !== 0,
  };
}

/** Compact array encoding of a runner for snapshots. */
export function encodeRunner(id: number, s: RunnerState): number[] {
  const bits = (s.grounded ? 1 : 0) | (s.tired ? 2 : 0) | (s.frozen ? 4 : 0) | (s.sprinting ? 8 : 0) | (s.team === 1 ? 16 : 0);
  return [
    id, r3(s.x), r3(s.y), r3(s.z), r3(s.vx), r3(s.vy), r3(s.vz), r4(s.yaw), r4(s.pitch), r3(s.stamina), bits,
    r3(s.lunge), r3(s.lungeCd), r4(s.lx), r4(s.lz), r3(s.stuck), r3(s.boost), r3(s.immune), s.item, s.carry,
  ];
}

export function decodeRunner(a: number[]): { id: number; s: RunnerState } {
  const bits = a[10];
  return {
    id: a[0],
    s: {
      x: a[1], y: a[2], z: a[3], vx: a[4], vy: a[5], vz: a[6], yaw: a[7], pitch: a[8], stamina: a[9],
      grounded: (bits & 1) !== 0, tired: (bits & 2) !== 0, frozen: (bits & 4) !== 0, sprinting: (bits & 8) !== 0,
      team: (bits & 16) !== 0 ? 1 : 0,
      lunge: a[11], lungeCd: a[12], lx: a[13], lz: a[14], stuck: a[15], boost: a[16], immune: a[17],
      item: a[18] as ItemType, carry: a[19] as -1 | Team,
    },
  };
}

export const v3arr = (v: { x: number; y: number; z: number }): V3 => [r3(v.x), r3(v.y), r3(v.z)];
