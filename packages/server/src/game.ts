import type { WebSocket } from 'ws';
import {
  DT, RULES, TICK_RATE, MAP, EV_BOOST, EV_THROW, NO_INPUT, ITEM_NONE,
  createRunner, stepRunner, encodeRunner, msgToInput, v3arr, spawnPoint, baseOf, heightAt, groundAt,
  canTagAt, inTagReach, bombLaunch, stepBomb,
  type RunnerState, type RunnerInput, type ServerMsg, type ClientMsg, type PlayerInfo, type Team, type Phase,
  type FlagInfo, type PuddleInfo, type GameInfo, type Bomb, type Award, type Puddle,
} from '@mudrush/shared';
import { Bot, BOT_NAMES } from './bot';

export interface Player {
  id: number;
  name: string;
  team: Team;
  num: number;
  ws: WebSocket | null;
  /** Set for AI-controlled players. */
  bot: Bot | null;
  s: RunnerState;
  inputs: { seq: number; input: RunnerInput }[];
  lastInput: RunnerInput;
  lastSeq: number;
  ack: number;
  idleTicks: number;
  /** Round-trip time reported by the client, seconds. */
  rtt: number;
  /** Recent positions for lag-compensated tagging, newest last. */
  history: { tick: number; x: number; y: number; z: number }[];
  helpTick: number;
  tags: number;
  rescues: number;
  caps: number;
  grabs: number;
}

const JERSEYS = [7, 10, 23, 3, 11, 9, 14, 21, 5, 8, 17, 12, 1, 4];
const HISTORY = TICK_RATE;
const sec = (s: number) => Math.round(s * TICK_RATE);

export class Game {
  readonly players = new Map<number, Player>();
  tick = 0;
  phase: Phase = 'waiting';
  phaseEnd = 0;
  /** Match clock in ticks. */
  clock = sec(RULES.matchTime);
  overtime = false;
  score: [number, number] = [0, 0];
  flags: [FlagInfo, FlagInfo];
  pads: number[] = MAP.pads.map(() => 0);
  puddles: PuddleInfo[] = [];
  bombs: Bomb[] = [];
  private winAfterCelebrate: Team | -1 = -1;
  private nextId = 1;
  private nextObj = 1;
  /** When set, outgoing messages are also passed here (tests). */
  onBroadcast: ((m: ServerMsg) => void) | null = null;

  /**
   * @param teamSize players per team; bots fill the spots humans leave empty (0 = no bots).
   */
  constructor(public teamSize = 0) {
    this.flags = [this.homeFlag(0), this.homeFlag(1)];
  }

  private homeFlag(team: Team): FlagInfo {
    const b = baseOf(team);
    return { state: 'home', carrier: -1, x: b.x, y: heightAt(b.x, b.z), z: b.z, returnTick: 0, lockTick: 0 };
  }

  teamCount(team: Team) { let n = 0; for (const p of this.players.values()) if (p.team === team) n++; return n; }
  humanCount(team?: Team) { let n = 0; for (const p of this.players.values()) if (!p.bot && (team === undefined || p.team === team)) n++; return n; }

  // --- Players ---------------------------------------------------------------

  addHuman(ws: WebSocket | null, name: string, pref: 'auto' | Team = 'auto', teamSize?: number): Player | null {
    if (this.humanCount() >= RULES.maxPlayers) return null;
    // The first player in decides how big the teams are.
    if (teamSize !== undefined && Number.isFinite(teamSize) && this.humanCount() === 0) this.teamSize = Math.max(0, Math.min(6, Math.round(teamSize)));
    // Balance teams by humans; bots fill in around them.
    const c0 = this.humanCount(0), c1 = this.humanCount(1);
    let team: Team = c0 < c1 ? 0 : c1 < c0 ? 1 : Math.random() < 0.5 ? 0 : 1;
    if (pref === 0 || pref === 1) {
      const mine = pref === 0 ? c0 : c1, other = pref === 0 ? c1 : c0;
      if (mine <= other) team = pref;
    }
    // Make room by sending one of that team's bots home first.
    const bot = [...this.players.values()].filter((q) => q.bot && q.team === team).sort((a, b) => Number(a.s.carry >= 0) - Number(b.s.carry >= 0))[0];
    if (bot) this.dropPlayer(bot);
    const p = this.createPlayer(name, team, ws, null);
    this.send(p, { t: 'welcome', id: p.id, team, tick: this.tick });
    this.balanceBots();
    return p;
  }

  private createPlayer(name: string, team: Team, ws: WebSocket | null, bot: Bot | null): Player {
    const used = new Set([...this.players.values()].filter((q) => q.team === team).map((q) => q.num));
    const num = JERSEYS.find((n) => !used.has(n)) ?? this.nextId;
    const sp = spawnPoint(team, this.teamCount(team));
    const s = createRunner(team, sp.x, sp.z, sp.yaw);
    s.immune = RULES.spawnImmune;
    s.frozen = this.phase === 'countdown';
    const p: Player = {
      id: this.nextId++, name, team, num, ws, bot, s, inputs: [], lastInput: { ...NO_INPUT, yaw: sp.yaw }, lastSeq: -1, ack: -1,
      idleTicks: 0, rtt: 0, history: [], helpTick: 0, tags: 0, rescues: 0, caps: 0, grabs: 0,
    };
    this.players.set(p.id, p);
    return p;
  }

  /** Remove a player without rebalancing. */
  private dropPlayer(p: Player) {
    if (p.s.carry >= 0) this.dropFlag(p);
    this.players.delete(p.id);
  }

  removePlayer(id: number) {
    const p = this.players.get(id);
    if (!p) return;
    this.dropPlayer(p);
    this.balanceBots();
  }

  /** Add or remove bots so both teams have teamSize players (or match the bigger human side). Then fix the phase. */
  balanceBots() {
    const h = [this.humanCount(0), this.humanCount(1)];
    const size = h[0] + h[1] === 0 || this.teamSize === 0 ? 0 : Math.min(6, Math.max(this.teamSize, h[0], h[1]));
    for (const team of [0, 1] as const) {
      const bots = [...this.players.values()].filter((p) => p.bot && p.team === team);
      const want = Math.max(0, size - h[team]);
      bots.sort((a, b) => Number(a.s.carry >= 0) - Number(b.s.carry >= 0));
      while (bots.length > want) this.dropPlayer(bots.shift()!);
      const used = new Set([...this.players.values()].filter((p) => p.bot).map((p) => p.name));
      while (bots.length < want) {
        const name = BOT_NAMES.find((n) => !used.has(n)) ?? `Bot ${this.nextId}`;
        used.add(name);
        bots.push(this.createPlayer(name, team, null, new Bot()));
      }
      // First bot defends; the rest alternate, leaning toward attack.
      bots.sort((a, b) => a.id - b.id).forEach((b, i) => { b.bot!.role = i % 2 === 0 && (i === 0 || h[team] > 0) ? 'defend' : 'attack'; });
    }
    this.broadcastRoster();
    const both = this.teamCount(0) > 0 && this.teamCount(1) > 0;
    if (this.phase === 'waiting' && both) this.startMatch();
    else if (this.phase !== 'waiting' && !both) this.setPhase('waiting', 0);
  }

  handleMessage(p: Player, msg: ClientMsg) {
    if (msg.t === 'input') {
      if (typeof msg.seq !== 'number' || msg.seq <= p.lastSeq) return;
      p.lastSeq = msg.seq;
      p.inputs.push({ seq: msg.seq, input: msgToInput(msg) });
      if (p.inputs.length > 12) p.inputs.splice(0, p.inputs.length - 12);
    } else if (msg.t === 'ping') {
      if (typeof msg.rtt === 'number' && Number.isFinite(msg.rtt)) p.rtt = Math.max(0, Math.min(0.5, msg.rtt / 1000));
      this.send(p, { t: 'pong', c: msg.c, tick: this.tick });
    } else if (msg.t === 'help') {
      if (this.tick < p.helpTick) return;
      p.helpTick = this.tick + sec(2);
      for (const q of this.players.values()) if (q.team === p.team) this.send(q, { t: 'help', id: p.id });
    }
  }

  // --- Match flow ------------------------------------------------------------

  private setPhase(phase: Phase, duration: number) {
    this.phase = phase;
    this.phaseEnd = duration > 0 ? this.tick + sec(duration) : 0;
    for (const p of this.players.values()) p.s.frozen = phase === 'countdown';
    this.broadcast({ t: 'phase', phase, overtime: this.overtime });
  }

  startMatch() {
    this.score = [0, 0];
    this.clock = sec(RULES.matchTime);
    this.overtime = false;
    this.winAfterCelebrate = -1;
    for (const p of this.players.values()) { p.tags = 0; p.rescues = 0; p.caps = 0; p.grabs = 0; }
    this.broadcastRoster();
    this.resetPoint();
  }

  /** Everyone back to base, flags home, and a countdown to the next point. */
  private resetPoint() {
    this.flags = [this.homeFlag(0), this.homeFlag(1)];
    this.puddles = [];
    this.bombs = [];
    this.pads = MAP.pads.map(() => 0);
    const slot = [0, 0];
    for (const p of this.players.values()) {
      const sp = spawnPoint(p.team, slot[p.team]++);
      const item = p.s.item;
      p.s = createRunner(p.team, sp.x, sp.z, sp.yaw);
      p.s.item = item;
      p.s.immune = RULES.spawnImmune + RULES.countdownTime;
      p.history = [];
    }
    this.setPhase('countdown', RULES.countdownTime);
  }

  private endMatch(winner: Team | -1) {
    const all = [...this.players.values()];
    const best = (title: string, key: 'tags' | 'rescues' | 'caps'): Award | null => {
      const top = all.slice().sort((a, b) => b[key] - a[key])[0];
      return top && top[key] > 0 ? { title, id: top.id, value: top[key] } : null;
    };
    const awards = [best('Flag Runner', 'caps'), best('Mud Slinger (most tags)', 'tags'), best('Lifeguard (most rescues)', 'rescues')].filter((a): a is Award => !!a);
    this.setPhase('end', RULES.intermission);
    this.broadcast({ t: 'matchEnd', winner, score: [...this.score], awards });
  }

  // --- Simulation ------------------------------------------------------------

  step() {
    this.tick++;

    if (this.phaseEnd && this.tick >= this.phaseEnd) {
      if (this.phase === 'countdown') this.setPhase('play', 0);
      else if (this.phase === 'celebrate') {
        if (this.winAfterCelebrate !== -1) this.endMatch(this.winAfterCelebrate);
        else this.resetPoint();
      } else if (this.phase === 'end') {
        if (this.teamCount(0) > 0 && this.teamCount(1) > 0) this.startMatch();
        else { this.resetPoint(); this.setPhase('waiting', 0); }
      }
    }

    if (this.phase === 'play') {
      this.clock--;
      if (this.clock <= 0 && !this.overtime) {
        if (this.score[0] !== this.score[1]) this.endMatch(this.score[0] > this.score[1] ? 0 : 1);
        else { this.overtime = true; this.broadcast({ t: 'phase', phase: 'play', overtime: true }); }
      }
    }

    const ctx = { puddles: this.puddles as readonly Puddle[] };
    for (const p of this.players.values()) {
      const inputs: RunnerInput[] = [];
      if (p.bot) inputs.push(p.bot.think(p, this));
      // Step only on received inputs so client prediction replays exactly.
      const n = p.bot ? 0 : p.inputs.length > 4 ? 2 : 1;
      for (let k = 0; k < n && p.inputs.length; k++) {
        const q = p.inputs.shift()!;
        p.ack = q.seq;
        p.lastInput = q.input;
        inputs.push(q.input);
      }
      if (inputs.length || p.bot) p.idleTicks = 0;
      else if (++p.idleTicks > 15) inputs.push({ ...p.lastInput, mx: 0, mz: 0, sprint: false, jump: false, lunge: false, use: false });
      for (const inp of inputs) {
        const ev = stepRunner(p.s, inp, DT, ctx);
        if (ev & EV_THROW) this.throwBomb(p);
        if (ev & EV_BOOST) this.broadcast({ t: 'boost', id: p.id });
      }
      p.history.push({ tick: this.tick, x: p.s.x, y: p.s.y, z: p.s.z });
      if (p.history.length > HISTORY) p.history.shift();
    }

    if (this.phase === 'play' || this.phase === 'waiting') {
      this.resolveTags();
      this.resolveRescues();
      this.updateFlags();
      this.updatePads();
    } else {
      // Keep carried flags glued to their carriers.
      for (const f of this.flags) this.followCarrier(f);
    }
    this.updateBombs();
    this.puddles = this.puddles.filter((pu) => pu.expireTick > this.tick);
    this.sendSnapshots();
  }

  private rewindTicks(p: Player) {
    return Math.min(sec(RULES.maxRewind), Math.round((p.rtt / 2 + RULES.interpDelay) * TICK_RATE));
  }

  private historyAt(p: Player, ticksAgo: number) {
    const h = p.history;
    if (!h.length) return null;
    return h[Math.max(0, h.length - 1 - ticksAgo)];
  }

  private resolveTags() {
    for (const p of this.players.values()) {
      if (p.s.lunge <= 0 || p.s.stuck > 0 || p.s.frozen) continue;
      const back = this.rewindTicks(p);
      for (const q of this.players.values()) {
        if (q.team === p.team || q.s.stuck > 0 || q.s.immune > 0) continue;
        // The target as the tagger saw it (lag compensated), or where it is now.
        const past = this.historyAt(q, back);
        const ok = [q.s, past].some((pos) => pos && canTagAt(p.team, { x: pos.x, carry: q.s.carry }) && inTagReach(p.s, pos));
        if (!ok) continue;
        this.tag(p, q);
        break;
      }
    }
  }

  private tag(p: Player, q: Player) {
    q.s.stuck = RULES.stuckTime;
    q.s.vx = 0; q.s.vz = 0; q.s.lunge = 0;
    p.s.lunge = 0;
    p.tags++;
    if (q.s.carry >= 0) this.dropFlag(q);
    this.broadcast({ t: 'tag', by: p.id, target: q.id, p: v3arr(q.s) });
    this.broadcastRoster();
  }

  private resolveRescues() {
    for (const q of this.players.values()) {
      if (q.s.stuck <= 0) continue;
      for (const r of this.players.values()) {
        if (r === q || r.team !== q.team || r.s.stuck > 0) continue;
        if (Math.hypot(r.s.x - q.s.x, r.s.z - q.s.z) > RULES.rescueRadius || Math.abs(r.s.y - q.s.y) > 1.5) continue;
        q.s.stuck = 0;
        q.s.immune = RULES.immuneAfter;
        r.rescues++;
        this.broadcast({ t: 'rescue', by: r.id, target: q.id });
        this.broadcastRoster();
        break;
      }
    }
  }

  private followCarrier(f: FlagInfo) {
    if (f.state !== 'carried') return;
    const c = this.players.get(f.carrier);
    if (c) { f.x = c.s.x; f.y = c.s.y; f.z = c.s.z; }
  }

  private dropFlag(p: Player) {
    if (p.s.carry < 0) return;
    const team = p.s.carry as Team;
    p.s.carry = -1;
    const f = this.flags[team];
    f.state = 'dropped';
    f.carrier = -1;
    f.x = p.s.x; f.z = p.s.z; f.y = groundAt(p.s.x, p.s.z, p.s.y + 0.1).y;
    f.returnTick = this.tick + sec(RULES.flagReturnTime);
    f.lockTick = this.tick + sec(RULES.fumbleTime);
    this.broadcast({ t: 'drop', flag: team, p: v3arr(f) });
  }

  private returnFlag(team: Team, by: number) {
    this.flags[team] = this.homeFlag(team);
    this.broadcast({ t: 'return', flag: team, by });
  }

  private updateFlags() {
    for (const team of [0, 1] as const) {
      const f = this.flags[team];
      if (f.state === 'carried') {
        const c = this.players.get(f.carrier);
        if (!c) { this.returnFlag(team, -1); continue; }
        this.followCarrier(f);
        const home = baseOf(c.team);
        if (Math.hypot(c.s.x - home.x, c.s.z - home.z) < RULES.captureRadius) this.capture(c, team);
        continue;
      }
      if (f.state === 'dropped' && this.tick >= f.returnTick) { this.returnFlag(team, -1); continue; }
      if (this.tick < f.lockTick) continue;
      for (const p of this.players.values()) {
        if (p.s.stuck > 0 || p.s.frozen) continue;
        if (Math.hypot(p.s.x - f.x, p.s.z - f.z) > RULES.flagGrabRadius || Math.abs(p.s.y - f.y) > 2) continue;
        if (p.team !== team && p.s.carry < 0) {
          f.state = 'carried';
          f.carrier = p.id;
          p.s.carry = team;
          p.grabs++;
          this.broadcast({ t: 'grab', id: p.id, flag: team });
          break;
        }
        if (p.team === team && f.state === 'dropped') { this.returnFlag(team, p.id); break; }
      }
    }
  }

  private capture(c: Player, flag: Team) {
    c.s.carry = -1;
    c.caps++;
    this.flags[flag] = this.homeFlag(flag);
    this.broadcastRoster();
    if (this.phase === 'waiting') {
      this.broadcast({ t: 'practiceCapture', id: c.id });
      return;
    }
    this.score[c.team]++;
    this.broadcast({ t: 'capture', id: c.id, team: c.team, score: [...this.score] });
    if (this.score[c.team] >= RULES.capsToWin || this.overtime) this.winAfterCelebrate = c.team;
    this.setPhase('celebrate', RULES.celebrateTime);
  }

  private updatePads() {
    MAP.pads.forEach((pad, i) => {
      if (this.pads[i] > this.tick) return;
      const gy = heightAt(pad.x, pad.z);
      for (const p of this.players.values()) {
        if (p.s.stuck > 0 || p.s.item !== ITEM_NONE) continue;
        if (Math.hypot(p.s.x - pad.x, p.s.z - pad.z) > 1.3 || Math.abs(p.s.y - gy) > 1.5) continue;
        p.s.item = pad.type;
        this.pads[i] = this.tick + sec(RULES.padRespawn);
        this.broadcast({ t: 'pickup', id: p.id, pad: i, item: pad.type });
        break;
      }
    });
  }

  private throwBomb(p: Player) {
    const l = bombLaunch(p.s);
    const b: Bomb = { id: this.nextObj++, owner: p.id, team: p.team, ...l, age: 0 };
    this.bombs.push(b);
    this.broadcast({ t: 'bomb', id: b.id, owner: p.id, team: p.team, p: v3arr(b), v: [b.vx, b.vy, b.vz].map((v) => Math.round(v * 1000) / 1000) as [number, number, number] });
  }

  private updateBombs() {
    this.bombs = this.bombs.filter((b) => {
      let hit = stepBomb(b, DT);
      if (!hit && b.age > RULES.bombLife) hit = { x: b.x, y: groundAt(b.x, b.z, b.y).y, z: b.z };
      if (!hit) return true;
      const pu: PuddleInfo = { id: b.id, x: hit.x, y: hit.y, z: hit.z, r: RULES.puddleRadius, team: b.team, expireTick: this.tick + sec(RULES.puddleTime) };
      this.puddles.push(pu);
      this.broadcast({ t: 'splat', id: b.id, puddle: pu });
      return false;
    });
  }

  // --- Networking --------------------------------------------------------------

  gameInfo(): GameInfo {
    const r = (v: number) => Math.round(v * 100) / 100;
    return {
      phase: this.phase, phaseEnd: this.phaseEnd, clock: Math.ceil(this.clock / TICK_RATE), overtime: this.overtime, score: this.score,
      flags: this.flags.map((f) => ({ ...f, x: r(f.x), y: r(f.y), z: r(f.z) })) as [FlagInfo, FlagInfo],
      pads: this.pads, puddles: this.puddles,
    };
  }

  private sendSnapshots() {
    const body = JSON.stringify([...this.players.values()].map((p) => encodeRunner(p.id, p.s)));
    const g = JSON.stringify(this.gameInfo());
    for (const p of this.players.values()) {
      if (p.ws && p.ws.readyState === 1) p.ws.send(`{"t":"snap","tick":${this.tick},"ack":${p.ack},"p":${body},"g":${g}}`);
    }
  }

  broadcastRoster() {
    const list: PlayerInfo[] = [...this.players.values()].map((p) => ({
      id: p.id, name: p.name, team: p.team, num: p.num, tags: p.tags, rescues: p.rescues, caps: p.caps, grabs: p.grabs, bot: !!p.bot,
    }));
    this.broadcast({ t: 'roster', list });
  }

  send(p: Player, msg: ServerMsg) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
  }

  broadcast(msg: ServerMsg) {
    this.onBroadcast?.(msg);
    const data = JSON.stringify(msg);
    for (const p of this.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(data);
  }
}
