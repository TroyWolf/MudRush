export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const DEFAULT_PORT = 8080;

/** Team 0 = Red (defends the -X half), team 1 = Blue (defends the +X half). */
export type Team = 0 | 1;
export const TEAM_NAMES = ['Red', 'Blue'] as const;
export const TEAM_COLORS = [0xe8453c, 0x2f7fe6] as const;
export const TEAM_CSS = ['#ff5a4e', '#4a9bff'] as const;

/** The playing field. Forward is -Z, up is +Y. The midline is x = 0. */
export const FIELD = {
  halfX: 66,
  halfZ: 36,
  /** Creek mud covers |x| below this. */
  mudHalf: 2.6,
  /** Flag stands sit at x = ±baseX, z = 0. */
  baseX: 56,
  baseRadius: 9,
  spawnX: 61,
} as const;

/** Runner movement. Distances in meters, speeds in m/s. */
export const RUN = {
  radius: 0.4,
  height: 1.8,
  eye: 1.62,
  walk: 6.5,
  sprint: 9.5,
  accelGround: 60,
  accelAir: 18,
  jumpSpeed: 5.8,
  gravity: 18,
  /** Highest ledge you can walk up without jumping. */
  step: 0.45,
  /** Distance the feet snap down to stay on slopes and step off ledges smoothly. */
  stepDown: 0.35,
  /** Stamina drained per second of sprinting (full bar = 1). */
  staminaDrain: 0.25,
  staminaRegen: 0.2,
  /** After running dry you must recover to this much before sprinting again. */
  staminaUnlock: 0.3,
  lungeSpeed: 13,
  lungeTime: 0.2,
  /** Time from the start of one lunge to the next. */
  lungeCooldown: 1.0,
  carryMult: 0.92,
  boostMult: 1.4,
  mudMult: 0.6,
  puddleMult: 0.5,
} as const;

export const RULES = {
  maxPlayers: 12,
  stuckTime: 5,
  /** Tag immunity after getting unstuck, so a freed runner has a moment to escape. */
  immuneAfter: 1.5,
  spawnImmune: 2,
  tagReach: 1.6,
  /** Tags also land on targets this close, whatever direction you face. */
  tagReachClose: 0.9,
  /** cos of the half-angle of the tag cone in front of you (80°). */
  tagCone: Math.cos((80 * Math.PI) / 180),
  rescueRadius: 1.3,
  flagGrabRadius: 1.5,
  captureRadius: 2.8,
  flagReturnTime: 10,
  /** A dropped flag can't be picked up or returned for this long. */
  fumbleTime: 1,
  capsToWin: 3,
  matchTime: 360,
  celebrateTime: 4,
  countdownTime: 3,
  intermission: 12,
  padRespawn: 20,
  boostTime: 5,
  puddleRadius: 4,
  puddleTime: 6,
  bombLife: 3,
  /** Lag compensation: rewind targets at most this far when resolving a tag. */
  maxRewind: 0.2,
  /** Clients draw other players this far in the past. */
  interpDelay: 0.1,
} as const;

export const ITEM_NONE = 0;
export const ITEM_BOOST = 1;
export const ITEM_BOMB = 2;
export type ItemType = 0 | 1 | 2;
