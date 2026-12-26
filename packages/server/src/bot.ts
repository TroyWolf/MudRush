import {
  DT, FIELD, MAP, RUN, RULES, ITEM_BOOST, ITEM_BOMB, ITEM_NONE, NO_INPUT,
  approachAngle, baseOf, bombLaunch, canTagAt, stepBomb, teamSideAt, yawOf,
  type Bomb, type RunnerInput, type RunnerState, type Team,
} from '@mudrush/shared';
import type { Game, Player } from './game';

export const BOT_NAMES = [
  'Muddy', 'Splash', 'Dash', 'Pip', 'Scooter', 'Biscuit', 'Ziggy', 'Noodle', 'Pickles', 'Rocket', 'Taffy', 'Bumble',
];

export type BotRole = 'attack' | 'defend';

interface P2 { x: number; z: number }
const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.z - b.z);
const TICKS_PER_SEC = Math.round(1 / DT);

/**
 * How good the bots are. They are deliberately imperfect so people can beat them: tune difficulty here.
 * Ranges are [min, max], picked at random each time.
 */
export const BOT = {
  /** Ticks between getting an enemy in range and lunging (divided by the bot's skill, 0.75-1). */
  reactionTicks: [9, 18],
  /** Chance that a lunge goes wide, and by how many radians. */
  missChance: 0.35,
  missAngle: [0.9, 1.3],
  /** Extra seconds to wait after the lunge cooldown before trying again. */
  lungePause: [0.5, 1],
  /** Fastest turn, in radians per tick. Much lower and bots circle flags and stuck teammates. */
  turn: 0.3,
  /** Fraction of a human's running speed. At 0.9 a sprinting flag carrier just outpaces them. */
  speed: 0.9,
  /** Bots in a hurry stop sprinting below this much stamina. */
  urgentStamina: 0.3,
  /** Seconds between looks at the enemy being chased; in between, bots run to where they last saw them. */
  trackEvery: 0.4,
  /** Dodge taggers within this many meters, this hard. */
  dodgeRange: 5,
  dodgeStrength: 1,
  /** Seconds before a bot notices that its flag was taken. */
  noticeFlag: [0.5, 1.5],
  /** Besides defenders, this many of the closest bots chase a flag carrier, plus any within chaseRange meters. */
  chasers: 1,
  chaseRange: 8,
  /** How far away defenders and attackers spot intruders, in meters. */
  defenderSight: 18,
  attackerSight: 8,
} as const;

const between = ([min, max]: readonly [number, number]) => min + Math.random() * (max - min);

/**
 * What blocks a runner at (x, z): 0 = nothing, 1 = something low enough to hop, 2 = a wall, tree or the field edge.
 */
function blockAt(x: number, z: number, feetY: number, r = 0.55): 0 | 1 | 2 {
  if (Math.abs(x) > FIELD.halfX - 1 || Math.abs(z) > FIELD.halfZ - 1) return 2;
  let worst: 0 | 1 | 2 = 0;
  for (const b of MAP.boxes) {
    if (b.top <= feetY + RUN.step) continue;
    if (Math.abs(x - b.x) > b.hx + r || Math.abs(z - b.z) > b.hz + r) continue;
    if (b.top > feetY + 1.25) return 2;
    worst = 1;
  }
  for (const c of MAP.cyls) if (Math.hypot(x - c.x, z - c.z) < c.r + r) return 2;
  return worst;
}

/**
 * A simple, readable team bot. Every tick it picks one goal (carry home, chase a carrier, rescue, recover a flag,
 * defend, attack), steers there around obstacles, and lunges at enemies it is allowed to tag.
 */
export class Bot {
  role: BotRole = 'attack';
  private yaw = 0;
  private detour: { yaw: number; until: number } | null = null;
  private lastPos: P2 = { x: 0, z: 0 };
  private nextCheck = 0;
  private reaction = 0;
  /** Earliest tick for the next lunge. */
  private nextLunge = 0;
  /** When this bot notices that its flag was taken (0 = flag not taken). */
  private noticeAt = 0;
  /** Where we last saw the enemy we are chasing. */
  private seen = { id: -1, x: 0, z: 0, until: 0 };
  private helpCalled = false;
  /** Turns left or right first around obstacles, so bots don't all pick the same side. */
  private readonly hand = Math.random() < 0.5 ? 1 : -1;
  /** Personal patrol offset so defenders spread out. */
  private readonly patrol = (Math.random() - 0.5) * 2;
  private readonly skill = 0.75 + Math.random() * 0.25;

  think(p: Player, g: Game): RunnerInput {
    const s = p.s;
    const inp: RunnerInput = { ...NO_INPUT, yaw: this.yaw || s.yaw, pitch: 0 };
    if (!this.yaw) this.yaw = s.yaw;

    if (s.stuck > 0) {
      // Look around while waiting, and sometimes call for help.
      if (!this.helpCalled && s.stuck < RULES.stuckTime - 0.7) {
        this.helpCalled = true;
        if (Math.random() < 0.6) g.handleMessage(p, { t: 'help' });
      }
      this.yaw += Math.sin(g.tick * 0.07) * 0.03;
      return { ...inp, yaw: this.yaw };
    }
    this.helpCalled = false;

    if (g.phase === 'celebrate' || g.phase === 'end') {
      // Celebrate (or sulk) in place: hop around.
      this.yaw += 0.08;
      return { ...inp, yaw: this.yaw, jump: Math.random() < 0.05 };
    }
    if (s.frozen) return inp;

    const goal = this.chooseGoal(p, g);
    let { x: tx, z: tz } = goal;

    // Running away from taggers while on enemy turf or carrying a flag.
    if (goal.evade) {
      let vx = tx - s.x, vz = tz - s.z;
      const l = Math.hypot(vx, vz) || 1;
      vx /= l; vz /= l;
      for (const q of g.players.values()) {
        if (q.team === p.team || q.s.stuck > 0) continue;
        if (!canTagAt(q.team, s)) continue;
        const d = dist(q.s, s);
        if (d > BOT.dodgeRange || d < 0.01) continue;
        const k = ((BOT.dodgeRange - d) / BOT.dodgeRange) * BOT.dodgeStrength;
        vx += ((s.x - q.s.x) / d) * k;
        vz += ((s.z - q.s.z) / d) * k;
      }
      tx = s.x + vx * 6; tz = s.z + vz * 6;
    }

    const toGoal = dist(s, { x: tx, z: tz });
    const want = goal.stop !== undefined ? toGoal > goal.stop : toGoal > 0.6;
    let yaw = this.yaw;
    if (want) {
      const st = this.steer(s, tx, tz, g.tick);
      yaw = st.yaw;
      inp.mz = BOT.speed;
      inp.jump = st.jump;
      inp.sprint = goal.urgent ? s.stamina > BOT.urgentStamina : s.stamina > 0.45;
    } else if (goal.face) {
      yaw = yawOf(goal.face.x - s.x, goal.face.z - s.z);
    }

    // Tagging: lunge at a taggable enemy right in front of us.
    const prey = this.prey(p, g);
    if (prey) {
      const d = dist(prey.s, s);
      if (d < 4.5) yaw = yawOf(prey.s.x - s.x, prey.s.z - s.z);
      if (d < 3.0 && s.lungeCd <= 0 && g.tick >= this.nextLunge) {
        if (this.reaction <= 0) this.reaction = Math.round(between(BOT.reactionTicks) / this.skill);
        else if (--this.reaction <= 0) inp.lunge = true;
      }
    } else this.reaction = 0;

    // Items.
    if (s.item === ITEM_BOOST && (s.carry >= 0 || (goal.urgent && toGoal > 8))) inp.use = true;
    if (s.item === ITEM_BOMB) {
      const throwAt = this.bombTarget(p, g);
      if (throwAt) {
        yaw = yawOf(throwAt.x - s.x, throwAt.z - s.z);
        const pitch = this.bombPitch(s, yaw, dist(s, throwAt));
        if (pitch !== null && Math.abs(yaw - this.yaw) < 0.3) { inp.use = true; inp.pitch = pitch; }
      }
    }

    this.yaw = approachAngle(this.yaw, yaw, BOT.turn);
    inp.yaw = this.yaw;
    if (inp.lunge) {
      this.nextLunge = g.tick + Math.round((RUN.lungeCooldown + between(BOT.lungePause)) * TICKS_PER_SEC);
      // Lunges go where we face, so a wide one only needs this tick's yaw. Next tick we look back at the target.
      if (Math.random() < BOT.missChance) inp.yaw += (Math.random() < 0.5 ? 1 : -1) * between(BOT.missAngle);
    }
    return inp;
  }

  // --- Decisions ---------------------------------------------------------------

  private chooseGoal(p: Player, g: Game): P2 & { urgent?: boolean; evade?: boolean; stop?: number; face?: P2 } {
    const s = p.s, team = p.team, enemy = (1 - team) as Team;
    const home = baseOf(team), away = baseOf(enemy);
    const myFlag = g.flags[team], theirFlag = g.flags[enemy];
    const bots = [...g.players.values()].filter((q) => q.bot && q.team === team && q.s.stuck <= 0 && q.s.carry < 0);
    /** Am I among the n closest free bots on my team to this point? */
    const closest = (pt: P2, n = 1) => bots.slice().sort((a, b) => dist(a.s, pt) - dist(b.s, pt)).slice(0, n).includes(p);

    // 1. Carrying: run it home.
    if (s.carry >= 0) return { ...home, urgent: true, evade: true, stop: 0 };

    // 2. Our flag is being carried: chase the carrier (we can tag them anywhere).
    if (myFlag.state !== 'carried') this.noticeAt = 0;
    else if (!this.noticeAt) this.noticeAt = g.tick + Math.round(between(BOT.noticeFlag) * TICKS_PER_SEC);
    if (myFlag.state === 'carried' && g.tick >= this.noticeAt) {
      const c = g.players.get(myFlag.carrier);
      if (c && (closest(c.s, BOT.chasers) || this.role === 'defend' || dist(s, c.s) < BOT.chaseRange)) {
        return { ...this.track(c, g.tick), urgent: true, stop: 0 };
      }
    }
    // 3. Dropped flags: send ours home, grab theirs.
    if (myFlag.state === 'dropped' && closest(myFlag)) return { ...myFlag, urgent: true, stop: 0 };
    if (theirFlag.state === 'dropped' && closest(theirFlag)) return { ...theirFlag, urgent: true, evade: true, stop: 0 };

    // 4. Rescue a stuck teammate if I'm the closest free bot.
    for (const q of g.players.values()) {
      if (q.team !== team || q === p || q.s.stuck <= 0.6) continue;
      if (dist(q.s, s) < 40 && closest(q.s)) return { x: q.s.x, z: q.s.z, urgent: true, evade: true, stop: 0 };
    }

    // 5. Grab a nearby power-up if our hands are free.
    if (s.item === ITEM_NONE) {
      for (let i = 0; i < MAP.pads.length; i++) {
        const pad = MAP.pads[i];
        if (g.pads[i] <= g.tick && dist(pad, s) < 14 && teamSideAt(pad.x) === team) return { x: pad.x, z: pad.z, stop: 0 };
      }
    }

    // 6. Defenders: chase intruders, otherwise patrol in front of the flag.
    const intruder = this.nearestIntruder(p, g, this.role === 'defend' ? BOT.defenderSight : BOT.attackerSight);
    if (intruder) return { ...this.track(intruder, g.tick), urgent: true, stop: 0 };
    if (this.role === 'defend') {
      const dir = team === 0 ? 1 : -1;
      const t = g.tick / TICKS_PER_SEC;
      const px = home.x + dir * (10 + Math.sin(t * 0.4 + this.patrol) * 3);
      const pz = Math.sin(t * 0.25 + this.patrol * 2) * 11;
      return { x: px, z: pz, stop: 1.5, face: { x: 0, z: pz * 0.5 } };
    }

    // 7. Attackers: escort a teammate carrier, otherwise go for the enemy flag.
    if (theirFlag.state === 'carried') {
      const c = g.players.get(theirFlag.carrier);
      if (c) return { x: c.s.x - (team === 0 ? 3 : -3), z: c.s.z + this.patrol * 3, stop: 1.5 };
    }
    return { x: away.x, z: away.z, evade: teamSideAt(s.x) === enemy, stop: 0 };
  }

  /** Where we last saw an enemy we're chasing. Refreshed now and then, and right away for a new target. */
  private track(q: Player, tick: number): P2 {
    if (this.seen.id !== q.id || tick >= this.seen.until) {
      this.seen = { id: q.id, x: q.s.x, z: q.s.z, until: tick + Math.round(BOT.trackEvery * TICKS_PER_SEC) };
    }
    return { x: this.seen.x, z: this.seen.z };
  }

  /** Nearest enemy we may tag (on our half, or carrying our flag) within range. */
  private nearestIntruder(p: Player, g: Game, range: number): Player | null {
    let best: Player | null = null, bd = range;
    for (const q of g.players.values()) {
      if (q.team === p.team || q.s.stuck > 0 || !canTagAt(p.team, q.s)) continue;
      const d = dist(q.s, p.s);
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }

  /** Enemy worth lunging at right now. */
  private prey(p: Player, g: Game): Player | null {
    let best: Player | null = null, bd = 5;
    for (const q of g.players.values()) {
      if (q.team === p.team || q.s.stuck > 0 || q.s.immune > 0 || !canTagAt(p.team, q.s)) continue;
      if (Math.abs(q.s.y - p.s.y) > 1.4) continue;
      const d = dist(q.s, p.s);
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }

  /** Where to throw a mud bomb: in front of an enemy carrier or a raider heading for our flag. */
  private bombTarget(p: Player, g: Game): P2 | null {
    for (const q of g.players.values()) {
      if (q.team === p.team || q.s.stuck > 0) continue;
      const threat = q.s.carry === p.team || teamSideAt(q.s.x) === p.team;
      if (!threat) continue;
      const lead = { x: q.s.x + q.s.vx * 0.9, z: q.s.z + q.s.vz * 0.9 };
      const d = dist(lead, p.s);
      if (d > 7 && d < 22) return lead;
    }
    return null;
  }

  /** Pitch that lands a bomb about `range` meters away, or null if none does. */
  private bombPitch(s: RunnerState, yaw: number, range: number): number | null {
    let best: number | null = null, err = 2.5;
    for (let pitch = -0.4; pitch <= 0.8; pitch += 0.1) {
      const l = bombLaunch({ ...s, yaw, pitch, vx: 0, vz: 0 });
      const b: Bomb = { id: 0, owner: 0, team: s.team, ...l, age: 0 };
      let hit = null;
      for (let i = 0; i < 120 && !hit; i++) hit = stepBomb(b, DT);
      if (!hit) continue;
      const e = Math.abs(Math.hypot(hit.x - s.x, hit.z - s.z) - range);
      if (e < err) { err = e; best = pitch; }
    }
    return best;
  }

  // --- Steering ------------------------------------------------------------------

  /** Head toward (tx, tz), turning around walls and hopping over low obstacles. */
  private steer(s: RunnerState, tx: number, tz: number, tick: number): { yaw: number; jump: boolean } {
    // Not getting anywhere? Take a random detour for a moment.
    if (tick >= this.nextCheck) {
      if (dist(s, this.lastPos) < 1.2 && !s.frozen) {
        this.detour = { yaw: yawOf(tx - s.x, tz - s.z) + this.hand * (1.2 + Math.random() * 1.2), until: tick + 20 };
      }
      this.lastPos = { x: s.x, z: s.z };
      this.nextCheck = tick + TICKS_PER_SEC;
    }
    if (this.detour && tick < this.detour.until) return { yaw: this.detour.yaw, jump: s.grounded && Math.random() < 0.15 };
    this.detour = null;

    const direct = yawOf(tx - s.x, tz - s.z);
    const range = Math.min(3, dist(s, { x: tx, z: tz }));
    const feet = s.y;
    for (const off of [0, 0.35, 0.7, 1.05, 1.4, 1.9, 2.4]) {
      for (const sign of off ? [this.hand, -this.hand] : [1]) {
        const yaw = direct + off * sign;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        let worst: 0 | 1 | 2 = 0, lowNear = false;
        for (const d of [0.9, 1.8, range]) {
          if (d < 0.3) continue;
          const b = blockAt(s.x + fx * d, s.z + fz * d, feet);
          if (b === 2) { worst = 2; break; }
          if (b === 1) { worst = 1; if (d < 1.9) lowNear = true; }
        }
        if (worst < 2) return { yaw, jump: lowNear && s.grounded };
      }
    }
    return { yaw: direct + this.hand * 1.6, jump: s.grounded };
  }
}

