import { describe, expect, it } from 'vitest';
import { NO_INPUT, RULES, RUN, TICK_RATE, ITEM_BOMB, MAP, baseOf, heightAt, inputToMsg, type RunnerInput, type ServerMsg, type Team, type ClientMsg } from '@mudrush/shared';
import { BOT } from '../src/bot';
import { Game, type Player } from '../src/game';

const FACE_PX = -Math.PI / 2; // facing +X
const FACE_NX = Math.PI / 2;

function setup(n = 2) {
  const g = new Game();
  const events: ServerMsg[] = [];
  g.onBroadcast = (m) => events.push(m);
  const ps: Player[] = [];
  for (let i = 0; i < n; i++) ps.push(g.addHuman(null, `P${i}`, (i % 2) as Team)!);
  const seq = new Map<number, number>();
  const send = (p: Player, inp: Partial<RunnerInput> = {}) => {
    const s = (seq.get(p.id) ?? 0) + 1;
    seq.set(p.id, s);
    g.handleMessage(p, inputToMsg(s, { ...NO_INPUT, yaw: p.s.yaw, ...inp }) as Extract<ClientMsg, { t: 'input' }>);
  };
  /** Step the game, giving every player an input each tick (idle unless overridden). */
  const step = (ticks = 1, inputs: Map<Player, Partial<RunnerInput>> = new Map()) => {
    for (let i = 0; i < ticks; i++) {
      for (const p of ps) if (g.players.has(p.id)) send(p, inputs.get(p) ?? {});
      g.step();
    }
  };
  const place = (p: Player, x: number, z: number, yaw = p.s.yaw) => {
    Object.assign(p.s, { x, z, y: heightAt(x, z), vx: 0, vz: 0, vy: 0, yaw, immune: 0 });
    p.history = [];
  };
  const toPlay = () => { step(RULES.countdownTime * TICK_RATE + 2); expect(g.phase).toBe('play'); };
  const ofType = <T extends ServerMsg['t']>(t: T) => events.filter((e): e is Extract<ServerMsg, { t: T }> => e.t === t);
  return { g, ps, step, place, toPlay, events, ofType, send };
}

describe('match flow', () => {
  it('balances teams and starts a countdown once both teams have players', () => {
    const g = new Game();
    const a = g.addHuman(null, 'A')!;
    expect(g.phase).toBe('waiting');
    const b = g.addHuman(null, 'B')!;
    expect(a.team).not.toBe(b.team);
    expect(g.phase).toBe('countdown');
    expect(a.s.frozen).toBe(true);
    const c = g.addHuman(null, 'C', a.team)!; // preference honored while balanced
    expect(c.team).toBe(a.team);
    const d = g.addHuman(null, 'D', a.team)!; // would unbalance: goes to the other team
    expect(d.team).toBe(b.team);
  });

  it('goes back to waiting when a team empties', () => {
    const { g, ps, toPlay } = setup(2);
    toPlay();
    g.removePlayer(ps[1].id);
    expect(g.phase).toBe('waiting');
  });
});

describe('tagging', () => {
  it('tags an enemy on your half and sticks them for 5 s', () => {
    const { ps: [red, blue], step, place, toPlay, ofType } = setup(2);
    toPlay();
    place(red, -20, 0, FACE_PX);
    place(blue, -18.6, 0, FACE_NX);
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    expect(ofType('tag')).toHaveLength(1);
    expect(blue.s.stuck).toBeGreaterThan(RULES.stuckTime - 0.1);
    step(RULES.stuckTime * TICK_RATE + 2, new Map([[blue, { mz: 1, yaw: FACE_NX }]]));
    expect(blue.s.stuck).toBe(0);
    expect(blue.s.immune).toBeGreaterThan(0);
  });

  it('cannot tag on the enemy half', () => {
    const { ps: [red, blue], step, place, toPlay, ofType } = setup(2);
    toPlay();
    place(red, 20, 0, FACE_PX);
    place(blue, 21.4, 0, FACE_NX);
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    expect(ofType('tag')).toHaveLength(0);
    // ...but blue can tag red there.
    step(TICK_RATE);
    place(red, 20, 0, FACE_PX);
    step(1, new Map([[blue, { lunge: true, yaw: FACE_NX }]]));
    expect(ofType('tag')).toHaveLength(1);
    expect(red.s.stuck).toBeGreaterThan(0);
  });

  it('uses lag compensation: a target that was in reach a moment ago still gets tagged', () => {
    const { g, ps: [red, blue], step, place, toPlay, ofType } = setup(2);
    toPlay();
    red.rtt = 0.1;
    place(red, -20, 0, FACE_PX);
    place(blue, -18.7, 0, FACE_NX);
    step(5);
    // Blue jumps 2.5 m away; red's view (about 5 ticks behind) still shows blue close.
    blue.s.x = -16;
    g.step();
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    expect(ofType('tag')).toHaveLength(1);
  });

  it('a teammate touching a stuck runner frees them', () => {
    const { ps, step, place, toPlay, ofType } = setup(4);
    const [red, blue, , blue2] = ps;
    toPlay();
    place(red, -20, 0, FACE_PX);
    place(blue, -18.6, 0, FACE_NX);
    place(blue2, -10, 0, FACE_NX);
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    expect(blue.s.stuck).toBeGreaterThan(0);
    place(red, -30, 10);
    step(TICK_RATE * 2, new Map([[blue2, { mz: 1, yaw: FACE_NX }]]));
    expect(ofType('rescue')).toHaveLength(1);
    expect(blue.s.stuck).toBe(0);
  });
});

describe('flags', () => {
  it('grab, carry home, capture, celebrate, then reset', () => {
    const { g, ps: [red], step, place, toPlay, ofType } = setup(2);
    toPlay();
    const bb = baseOf(1), rb = baseOf(0);
    place(red, bb.x - 0.5, bb.z);
    step(1);
    expect(ofType('grab')).toHaveLength(1);
    expect(red.s.carry).toBe(1);
    place(red, rb.x + 1, rb.z);
    step(1);
    expect(ofType('capture')).toHaveLength(1);
    expect(g.score).toEqual([1, 0]);
    expect(g.phase).toBe('celebrate');
    expect(g.flags[1].state).toBe('home');
    step(RULES.celebrateTime * TICK_RATE + 1);
    expect(g.phase).toBe('countdown');
    expect(red.s.x).toBeLessThan(-58);
  });

  it('drops the flag when the carrier is tagged; the owner returns it by touch', () => {
    const { g, ps: [red, blue], step, place, toPlay, ofType } = setup(2);
    toPlay();
    const rb = baseOf(0);
    place(blue, rb.x + 0.3, rb.z);
    step(1);
    expect(blue.s.carry).toBe(0);
    place(blue, -30, 5, FACE_NX);
    place(red, -31.3, 5, FACE_PX);
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    expect(ofType('drop')).toHaveLength(1);
    expect(g.flags[0].state).toBe('dropped');
    step(1);
    expect(g.flags[0].state).toBe('dropped'); // fumble: can't be returned instantly
    place(red, -36, 5);
    step(TICK_RATE);
    place(red, g.flags[0].x - 0.3, g.flags[0].z);
    step(1);
    expect(ofType('return')).toHaveLength(1);
    expect(g.flags[0].state).toBe('home');
  });

  it('returns a dropped flag by itself after 10 s', () => {
    const { g, ps: [red, blue], step, place, toPlay } = setup(2);
    toPlay();
    const rb = baseOf(0);
    place(blue, rb.x + 0.3, rb.z);
    step(1);
    place(blue, -30, 5, FACE_NX);
    place(red, -31.3, 5, FACE_PX);
    step(1, new Map([[red, { lunge: true, yaw: FACE_PX }]]));
    place(red, -10, 20);
    place(blue, 10, 20);
    step(RULES.flagReturnTime * TICK_RATE + 2);
    expect(g.flags[0].state).toBe('home');
  });

  it('ends the match at 3 captures, and sudden death decides a tie', () => {
    const { g, ps: [red, blue], step, place, toPlay, ofType } = setup(2);
    const capture = (p: Player) => {
      const enemy = baseOf((1 - p.team) as Team), home = baseOf(p.team);
      place(p, enemy.x, enemy.z); step(1);
      place(p, home.x, home.z); step(1);
      step(RULES.celebrateTime * TICK_RATE + 1);
    };
    toPlay();
    capture(red); toPlay();
    capture(blue); toPlay();
    // Run the clock out on a tie.
    g.clock = 3;
    step(5);
    expect(g.overtime).toBe(true);
    expect(g.phase).toBe('play');
    capture(blue);
    expect(g.phase).toBe('end');
    const end = ofType('matchEnd');
    expect(end).toHaveLength(1);
    expect(end[0].winner).toBe(1);
    expect(end[0].awards.length).toBeGreaterThan(0);
    void red;
  });
});

describe('power-ups', () => {
  it('a mud bomb lands and leaves a puddle owned by the thrower', () => {
    const { g, ps: [red], step, place, toPlay, ofType } = setup(2);
    toPlay();
    place(red, -40, 0, FACE_PX);
    red.s.item = ITEM_BOMB;
    step(1, new Map([[red, { use: true, yaw: FACE_PX }]]));
    expect(ofType('bomb')).toHaveLength(1);
    step(TICK_RATE * 2);
    const splats = ofType('splat');
    expect(splats).toHaveLength(1);
    expect(splats[0].puddle.team).toBe(0);
    expect(g.puddles).toHaveLength(1);
    step(RULES.puddleTime * TICK_RATE);
    expect(g.puddles).toHaveLength(0);
  });

  it('picks up an item from a pad', () => {
    const { g, ps: [red], step, place, toPlay, ofType } = setup(2);
    toPlay();
    const pad = MAP.pads[0];
    place(red, pad.x, pad.z);
    step(1);
    expect(ofType('pickup')).toHaveLength(1);
    expect(red.s.item).toBe(pad.type);
    expect(g.pads[0]).toBeGreaterThan(g.tick);
  });
});

describe('bots', () => {
  it('fill both teams around a solo player and make room when humans join', () => {
    const g = new Game(3);
    const me = g.addHuman(null, 'Solo', 0)!;
    expect(g.teamCount(0)).toBe(3);
    expect(g.teamCount(1)).toBe(3);
    expect(g.phase).toBe('countdown');
    const friend = g.addHuman(null, 'Friend', 1)!;
    expect(friend.team).toBe(1);
    expect(g.teamCount(1)).toBe(3);
    expect(g.humanCount()).toBe(2);
    g.removePlayer(friend.id);
    expect(g.teamCount(1)).toBe(3);
    g.removePlayer(me.id);
    expect(g.players.size).toBe(0);
    expect(g.phase).toBe('waiting');
  });

  it('honors the team size chosen by the first player', () => {
    const g = new Game(3);
    g.addHuman(null, 'Solo', 'auto', 5);
    expect(g.players.size).toBe(10);
    const g2 = new Game(3);
    g2.addHuman(null, 'Solo', 'auto', 0);
    expect(g2.players.size).toBe(1);
  });

  /** One human (Red) and one bot (Blue), in play. */
  const duel = () => {
    const g = new Game(1);
    const me = g.addHuman(null, 'Solo', 0)!;
    const bot = [...g.players.values()].find((p) => p.bot)!;
    while (g.phase !== 'play') g.step();
    return { g, me, bot };
  };

  it('give you a moment before they lunge', () => {
    for (let round = 0; round < 30; round++) {
      const { g, me, bot } = duel();
      Object.assign(me.s, { x: 20, z: 0, y: heightAt(20, 0), immune: 0 });
      Object.assign(bot.s, { x: 22, z: 0, y: heightAt(22, 0), yaw: FACE_NX });
      let ticks = 0;
      while (bot.s.lunge <= 0 && me.s.stuck <= 0 && ticks < 90) { g.step(); ticks++; }
      expect(ticks).toBeGreaterThanOrEqual(BOT.reactionTicks[0]);
      expect(ticks).toBeLessThan(90);
    }
  });

  it('run slower than a sprinting flag carrier', () => {
    const { g, bot } = duel();
    let top = 0;
    for (let i = 0; i < TICK_RATE * 20; i++) {
      g.step();
      if (bot.s.boost <= 0 && bot.s.lunge <= 0 && bot.s.lungeCd <= 0) top = Math.max(top, Math.hypot(bot.s.vx, bot.s.vz));
    }
    expect(top).toBeGreaterThan(RUN.walk);
    expect(top).toBeLessThan(RUN.sprint * RUN.carryMult);
  });

  it('play a real match: they tag, grab flags and rescue', () => {
    const g = new Game(3);
    g.addHuman(null, 'Idle', 0, 4);
    const events: ServerMsg[] = [];
    g.onBroadcast = (m) => events.push(m);
    for (let i = 0; i < TICK_RATE * 180; i++) g.step();
    const count = (t: string) => events.filter((e) => e.t === t).length;
    const summary = { tags: count('tag'), grabs: count('grab'), rescues: count('rescue'), captures: count('capture'), bombs: count('bomb'), boosts: count('boost'), score: g.score };
    console.log('3 minutes of bot play:', summary);
    expect(summary.tags).toBeGreaterThan(3);
    expect(summary.grabs).toBeGreaterThan(0);
    expect(summary.rescues).toBeGreaterThan(0);
  });
});
