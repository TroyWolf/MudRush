import * as THREE from 'three';
import {
  DT, TICK_RATE, RULES, RUN, TEAM_CSS, TEAM_NAMES, ITEM_BOOST, EV_JUMP, EV_LAND, EV_LUNGE, EV_BOOST, EV_THROW,
  decodeRunner, cloneRunner, stepRunner, inputToMsg, msgToInput, lerpAngle, teamSideAt, canTagAt, baseOf,
  groundAt, heightAt, inMud, dirFromYawPitch,
  type RunnerState, type RunnerInput, type ServerMsg, type GameInfo, type Team, type StepContext, type Phase,
} from '@mudrush/shared';
import type { Net } from './net';
import type { Input } from './input';
import type { Quality } from './quality';
import { Hud, esc, type Marker, type NameTag } from './hud';
import type { GameAudio } from './audio';
import { createScene, type SceneKit } from './render/scene';
import { Field } from './render/field';
import { Avatar, FlagModel } from './render/avatar';
import { ViewModel } from './render/viewmodel';
import { Effects } from './render/effects';

const BASE_FOV = 80;
const ORBIT_TIME = 2.6;

/** Chase camera: it swings around a point this far above the runner's feet... */
const CHASE_HEIGHT = 2.7;
/** ...at this distance behind it... */
const CHASE_DIST = 3;
/** ...looking this much further down than the aim, so the crosshair rests on the ground near where a level bomb lands. */
const CHASE_TILT = 0.18;
/** Gap kept between the chase camera and scenery, and between it and the ground. */
const CHASE_GAP = 0.25;

interface Remote {
  id: number;
  avatar: Avatar;
  buffer: { time: number; s: RunnerState }[];
  render: RunnerState;
  latest: RunnerState;
  prevLunge: number;
  prevStuck: number;
}

export class Game {
  private kit: SceneKit;
  private hud = new Hud();
  private field: Field;
  private effects: Effects;
  private flags: [FlagModel, FlagModel];
  private vm: ViewModel;
  private ownAvatar: Avatar;
  private remotes = new Map<number, Remote>();
  private gi: GameInfo | null = null;

  // Prediction of the player's own runner.
  private pred: RunnerState | null = null;
  private prevPred: RunnerState | null = null;
  private pending: { seq: number; input: RunnerInput }[] = [];
  private seq = 0;
  private acc = 0;
  private offset = new THREE.Vector3();
  private own = new THREE.Vector3();

  private clockOffset = 0;
  private clockInit = false;
  private phase: Phase = 'waiting';
  private lastCountdown = -1;
  private helps = new Map<number, number>();
  /** Capture celebration: orbit the scorer and slow the replay down. */
  private celebrate: { start: number; id: number; team: Team } | null = null;
  private slowDelay = 0;
  private endInfo: { title: string; awards: import('@mudrush/shared').Award[] } | null = null;
  private showBoard = false;

  private thirdPerson = localStorage.getItem('mud.view') !== 'first';
  /** How far out the chase camera is, from the runner's eye (0) to its full distance (1). */
  private chaseOut = 1;
  private ray = new THREE.Raycaster();
  private eye = new THREE.Vector3();
  private fov = BASE_FOV;
  private fovKick = 0;
  private bobPhase = 0;
  private bobAmt = 0;
  private stepCount = 0;
  private landKick = 0;
  private sink = 0;
  private lastFrame = performance.now();
  private fps = 60;
  private t = 0;
  private tmpV = new THREE.Vector3();

  constructor(
    canvas: HTMLCanvasElement,
    q: Quality,
    private readonly net: Net,
    private readonly input: Input,
    private readonly audio: GameAudio,
    private readonly myId: number,
    private readonly myTeam: Team,
  ) {
    this.kit = createScene(canvas, q);
    this.field = new Field(q);
    this.kit.scene.add(this.field.group);
    this.effects = new Effects(this.kit.scene, (x, z) => groundAt(x, z, 99).y, q.maxParticles);
    this.flags = [new FlagModel(0), new FlagModel(1)];
    for (const f of this.flags) this.kit.scene.add(f.root);
    this.vm = new ViewModel(myTeam, this.kit.vmCamera);
    this.ownAvatar = new Avatar(myTeam, 0, myId);
    this.ownAvatar.leanFlagAside();
    this.ownAvatar.root.visible = false;
    this.kit.scene.add(this.ownAvatar.root);

    this.hud.myId = myId;
    this.hud.myTeam = myTeam;
    this.hud.setThirdPerson(this.thirdPerson);
    this.hud.show();

    net.onMessage = (m) => this.onMessage(m);
    input.onScoreboard = (show) => { this.showBoard = show; this.refreshBoard(); };
    input.onHelp = () => {
      net.send({ t: 'help' });
      if (this.pred && this.pred.stuck > 0) this.hud.toast('You yelled for help!');
    };
    input.onToggleView = () => {
      this.thirdPerson = !this.thirdPerson;
      this.chaseOut = 1;
      localStorage.setItem('mud.view', this.thirdPerson ? 'third' : 'first');
      this.hud.setThirdPerson(this.thirdPerson);
      this.hud.toast(this.thirdPerson ? 'Chase view' : 'First-person view', 1200);
    };
    addEventListener('mousemove', (e) => { if (input.locked) this.vm.addSway(e.movementX, e.movementY); });
    setInterval(() => net.send({ t: 'ping', c: performance.now(), rtt: Math.round(net.rtt) }), 2000);
    net.send({ t: 'ping', c: performance.now() });
  }

  start() {
    const loop = () => { this.frame(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  // --- Networking ------------------------------------------------------------

  private serverTime() { return performance.now() / 1000 + this.clockOffset; }
  private serverTick() { return this.serverTime() * TICK_RATE; }

  private posOf(id: number): THREE.Vector3 | null {
    if (id === this.myId) return this.pred ? this.own.clone() : null;
    const r = this.remotes.get(id);
    return r ? new THREE.Vector3(r.render.x, r.render.y, r.render.z) : null;
  }

  onMessage(m: ServerMsg) {
    const hud = this.hud, audio = this.audio;
    switch (m.t) {
      case 'snap': return this.onSnapshot(m);
      case 'roster': {
        hud.roster = new Map(m.list.map((p) => [p.id, p]));
        for (const r of this.remotes.values()) { const p = hud.roster.get(r.id); if (p) r.avatar.setNumber(p.num); }
        const me = hud.roster.get(this.myId);
        if (me) this.ownAvatar.setNumber(me.num);
        this.refreshBoard();
        return;
      }
      case 'tag': {
        const p = { x: m.p[0], y: m.p[1], z: m.p[2] };
        this.effects.mudSplat(p);
        audio.tag(p);
        const tt = hud.teamOf(m.target);
        if (tt >= 0) this.field.cheer[1 - tt] += 0.5;
        audio.cheer(0.25);
        hud.feed(`${hud.who(m.by)} tagged ${hud.who(m.target)}`, m.by === this.myId || m.target === this.myId);
        if (m.by === this.myId) {
          hud.popup(['SPLAT!', 'GOTCHA!', 'MUDDED!', 'STUCK!'][Math.floor(Math.random() * 4)], '#ffd23f');
          this.effects.shake += 0.25;
        }
        if (m.target === this.myId) {
          audio.squelch();
          this.effects.shake += 0.8;
          hud.feed(`Stuck! Press <b>F</b> to call for help`, true);
        }
        return;
      }
      case 'rescue': {
        const p = this.posOf(m.target);
        if (p) this.effects.sparkle(p, 0x7be35a);
        audio.rescue(p);
        hud.feed(`${hud.who(m.by)} freed ${hud.who(m.target)}`, m.by === this.myId || m.target === this.myId);
        if (m.target === this.myId) { hud.popup('FREE!', '#7be35a'); audio.say('Rescued!'); }
        if (m.by === this.myId) hud.popup('RESCUE!', '#7be35a');
        this.helps.delete(m.target);
        return;
      }
      case 'grab': {
        audio.grab();
        audio.cheer(0.6);
        const team = hud.teamOf(m.id);
        if (team !== -1) this.field.cheer[team] += 0.8;
        hud.feed(`${hud.who(m.id)} grabbed the <span class="${m.flag === 0 ? 'tr' : 'tb'}">${TEAM_NAMES[m.flag]}</span> flag!`, m.id === this.myId);
        if (m.id === this.myId) {
          hud.center(`YOU HAVE THE FLAG!<small>Run it back to your base!</small>`, TEAM_CSS[this.myTeam]);
          audio.say('You have the flag! Run home!', true);
        } else if (m.flag === this.myTeam) {
          hud.center(`FLAG STOLEN!<small>Tag the carrier anywhere!</small>`, TEAM_CSS[m.flag]);
          audio.say(`${TEAM_NAMES[1 - m.flag]} team has your flag!`, true);
        } else {
          audio.say(`${TEAM_NAMES[this.myTeam]} team has the flag!`, true);
        }
        return;
      }
      case 'drop': {
        audio.drop();
        hud.feed(`<span class="${m.flag === 0 ? 'tr' : 'tb'}">${TEAM_NAMES[m.flag]}</span> flag fumbled!`);
        audio.say('Fumble! Flag dropped!');
        return;
      }
      case 'return': {
        audio.returned();
        hud.feed(m.by >= 0 ? `${hud.who(m.by)} returned the <span class="${m.flag === 0 ? 'tr' : 'tb'}">${TEAM_NAMES[m.flag]}</span> flag` : `<span class="${m.flag === 0 ? 'tr' : 'tb'}">${TEAM_NAMES[m.flag]}</span> flag returned`, m.by === this.myId);
        if (this.phase === 'play' || this.phase === 'waiting') audio.say(`${TEAM_NAMES[m.flag]} flag returned.`);
        return;
      }
      case 'capture': {
        const p = this.posOf(m.id);
        if (p) this.effects.confettiBurst(p, m.team);
        const b = baseOf(m.team);
        this.effects.confettiBurst({ x: b.x, y: p?.y ?? 1, z: b.z }, m.team, 120);
        audio.fanfare();
        audio.cheer(1.2);
        this.field.cheer[m.team] = 2;
        const mine = m.team === this.myTeam;
        hud.center(`${TEAM_NAMES[m.team].toUpperCase()} SCORES!<small>${m.id === this.myId ? 'You captured the flag!' : `${esc(hud.name(m.id))} captured the flag`} · ${m.score[0]} – ${m.score[1]}</small>`, TEAM_CSS[m.team], RULES.celebrateTime * 1000);
        audio.say(m.id === this.myId ? 'What a run! You scored!' : `${TEAM_NAMES[m.team]} team scores!`, true);
        hud.feed(`${hud.who(m.id)} captured the flag!`, mine);
        this.celebrate = { start: performance.now() / 1000, id: m.id, team: m.team };
        return;
      }
      case 'practiceCapture': {
        audio.fanfare();
        const p = this.posOf(m.id);
        if (p) this.effects.confettiBurst(p, hud.teamOf(m.id) === 1 ? 1 : 0);
        hud.toast('Practice capture! The match starts when someone joins the other team.', 4000);
        return;
      }
      case 'pickup': {
        if (m.id === this.myId) {
          audio.pickup();
          hud.toast(m.item === ITEM_BOOST ? '⚡ Speed Boost! Right click or Q to use' : '🟤 Mud Bomb! Right click or Q to throw', 3000);
        }
        const pad = this.field.pads[m.pad];
        if (pad) this.effects.sparkle(pad.group.position, m.item === ITEM_BOOST ? 0x35e0ff : 0x9b6a3a);
        return;
      }
      case 'boost': {
        if (m.id !== this.myId) audio.boost(this.posOf(m.id));
        return;
      }
      case 'bomb': {
        this.effects.addBomb({ id: m.id, owner: m.owner, team: m.team, x: m.p[0], y: m.p[1], z: m.p[2], vx: m.v[0], vy: m.v[1], vz: m.v[2], age: 0 });
        if (m.owner !== this.myId) audio.throwBomb({ x: m.p[0], y: m.p[1], z: m.p[2] });
        return;
      }
      case 'splat': {
        this.effects.removeBomb(m.id);
        this.effects.addPuddle(m.puddle);
        this.effects.mudSplat(m.puddle, 1.3);
        audio.splat(m.puddle);
        const d = this.pred ? Math.hypot(m.puddle.x - this.pred.x, m.puddle.z - this.pred.z) : 99;
        if (d < 8) this.effects.shake += (8 - d) / 8 * 0.5;
        return;
      }
      case 'help': {
        this.helps.set(m.id, performance.now() + 4000);
        if (m.id !== this.myId) {
          audio.help(this.posOf(m.id));
          hud.feed(`${hud.who(m.id)} needs help!`);
        }
        return;
      }
      case 'phase': return this.onPhase(m.phase, m.overtime);
      case 'matchEnd': {
        const win = m.winner === this.myTeam;
        const title = m.winner === -1 ? 'DRAW!' : `${TEAM_NAMES[m.winner].toUpperCase()} TEAM WINS!`;
        hud.center(`${title}<small>${m.score[0]} – ${m.score[1]}${m.winner === -1 ? '' : win ? ' · Great game!' : ' · Get them next time!'}</small>`, m.winner === -1 ? '#fff' : TEAM_CSS[m.winner], 6000);
        audio.say(m.winner === -1 ? 'It is a draw!' : `${TEAM_NAMES[m.winner]} team wins the match!`, true);
        audio.fanfare(true);
        if (m.winner !== -1) this.field.cheer[m.winner] = 2.5;
        this.endInfo = { title, awards: m.awards };
        this.refreshBoard();
        return;
      }
      case 'full': alert(m.reason); return;
    }
  }

  private onPhase(phase: Phase, overtime: boolean) {
    const was = this.phase;
    this.phase = phase;
    if (phase === 'play' && was === 'countdown') {
      this.hud.center('GO!', '#7be35a', 900);
      this.audio.whistle(true);
      this.audio.cheer(0.5);
      this.field.cheer = [0.8, 0.8];
    }
    if (phase === 'play' && overtime && was === 'play') {
      this.hud.center('SUDDEN DEATH!<small>Next capture wins!</small>', '#ffd23f', 3000);
      this.audio.say('Sudden death! Next capture wins!', true);
      this.audio.whistle(true);
    }
    if (phase === 'countdown') {
      this.celebrate = null;
      this.slowDelay = 0;
      this.lastCountdown = -1;
      if (was === 'end' || was === 'waiting') { this.audio.say('Get ready!', true); this.endInfo = null; this.refreshBoard(); }
    }
    if (phase === 'waiting') this.hud.toast('Waiting for someone to join the other team. Practice away!', 4000);
    if (phase === 'end') this.audio.whistle(true);
  }

  private refreshBoard() {
    const show = this.showBoard || !!this.endInfo;
    this.hud.showScoreboard(show, this.gi?.score, this.endInfo?.title, this.endInfo?.awards);
  }

  private onSnapshot(m: Extract<ServerMsg, { t: 'snap' }>) {
    const now = performance.now() / 1000;
    const est = m.tick * DT - now;
    if (!this.clockInit || est > this.clockOffset) { this.clockOffset = est; this.clockInit = true; }
    else this.clockOffset += (est - this.clockOffset) * 0.01;

    if (!this.gi) this.phase = m.g.phase;
    this.gi = m.g;
    this.effects.syncPuddles(m.g.puddles);

    const seen = new Set<number>();
    for (const arr of m.p) {
      const { id, s } = decodeRunner(arr);
      seen.add(id);
      if (id === this.myId) this.reconcile(s, m.ack);
      else this.pushRemote(id, s, m.tick * DT);
    }
    for (const [id, r] of this.remotes) {
      if (!seen.has(id)) { this.kit.scene.remove(r.avatar.root); r.avatar.dispose(); this.remotes.delete(id); }
    }
  }

  private pushRemote(id: number, s: RunnerState, time: number) {
    let r = this.remotes.get(id);
    if (!r) {
      const info = this.hud.roster.get(id);
      const avatar = new Avatar(s.team, info?.num ?? 0, id);
      this.kit.scene.add(avatar.root);
      r = { id, avatar, buffer: [], render: cloneRunner(s), latest: s, prevLunge: 0, prevStuck: 0 };
      this.remotes.set(id, r);
    }
    r.latest = s;
    r.buffer.push({ time, s });
    if (r.buffer.length > 150) r.buffer.shift();
  }

  /** Take the server's state for our runner, then replay the inputs it has not processed yet. */
  private reconcile(server: RunnerState, ack: number) {
    if (!this.pred) {
      this.pred = cloneRunner(server);
      this.prevPred = cloneRunner(server);
      this.input.yaw = server.yaw;
      this.input.pitch = 0;
      return;
    }
    const before = { x: this.pred.x, y: this.pred.y, z: this.pred.z };
    this.pending = this.pending.filter((p) => p.seq > ack);
    const s = cloneRunner(server);
    const ctx = this.ctx();
    for (const p of this.pending) stepRunner(s, p.input, DT, ctx);
    const dx = before.x - s.x, dy = before.y - s.y, dz = before.z - s.z;
    if (Math.hypot(dx, dy, dz) < 4) {
      // Hide the correction by carrying the error as a decaying visual offset.
      this.offset.x += dx; this.offset.y += dy; this.offset.z += dz;
      this.prevPred!.x -= dx; this.prevPred!.y -= dy; this.prevPred!.z -= dz;
    } else {
      // Teleported (new point, or a big correction): snap and face the field.
      this.offset.set(0, 0, 0);
      this.prevPred = cloneRunner(s);
      if (s.frozen) { this.input.yaw = s.yaw; this.input.pitch = 0; }
    }
    this.pred = s;
  }

  private ctx(): StepContext {
    return { puddles: this.gi?.puddles ?? [] };
  }

  // --- Frame loop ------------------------------------------------------------

  private frame() {
    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 0.25);
    this.lastFrame = now;
    this.t += dt;
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;

    this.fixedSteps(dt);
    this.updateRemotes(dt);
    this.updateOwn(dt);
    this.updateFlags();
    this.updateCamera(dt);
    this.updateHud();
    const padReady = this.gi ? this.gi.pads.map((t) => t <= this.serverTick()) : this.field.pads.map(() => true);
    this.field.update(dt, this.t, padReady);
    this.effects.update(dt);
    this.audio.update(dt);
    this.kit.render();
  }

  private fixedSteps(dt: number) {
    if (!this.pred) return;
    this.acc += dt;
    let steps = 0;
    while (this.acc >= DT && steps < 8) {
      this.acc -= DT;
      steps++;
      const raw = this.input.sample();
      const active = this.input.locked;
      const inp: RunnerInput = active
        ? { ...raw, yaw: this.input.yaw, pitch: this.input.pitch }
        : { mx: 0, mz: 0, sprint: false, jump: false, lunge: false, use: false, yaw: this.input.yaw, pitch: this.input.pitch };
      // Predict with exactly what the server will receive (rounded).
      const msg = inputToMsg(++this.seq, inp);
      this.net.send(msg);
      const r = msgToInput(msg as Extract<typeof msg, { t: 'input' }>);
      this.pending.push({ seq: this.seq, input: r });
      if (this.pending.length > 120) this.pending.shift();
      this.prevPred = cloneRunner(this.pred);
      const ev = stepRunner(this.pred, r, DT, this.ctx());
      this.onOwnEvents(ev);
    }
    if (this.acc > DT) this.acc = 0;
  }

  private onOwnEvents(ev: number) {
    if (!ev || !this.pred) return;
    if (ev & EV_JUMP) this.audio.jump();
    if (ev & EV_LAND) { this.audio.land(); this.landKick = 1; this.effects.dust(this.pred); }
    if (ev & EV_LUNGE) { this.audio.whoosh(null, 0.3); this.fovKick = Math.max(this.fovKick, 9); }
    if (ev & EV_BOOST) { this.audio.boost(null); this.fovKick = Math.max(this.fovKick, 14); this.hud.toast('⚡ BOOST!', 1200); }
    if (ev & EV_THROW) this.audio.throwBomb(null);
  }

  private sample(r: Remote, renderTime: number): RunnerState {
    const b = r.buffer;
    if (!b.length) return r.latest;
    if (renderTime <= b[0].time) return b[0].s;
    for (let i = b.length - 1; i > 0; i--) {
      const a = b[i - 1], c = b[i];
      if (a.time <= renderTime && renderTime <= c.time) {
        const k = (renderTime - a.time) / Math.max(1e-6, c.time - a.time);
        // Teleports (point resets) snap instead of sliding across the field.
        if (Math.hypot(c.s.x - a.s.x, c.s.z - a.s.z) > 6) return k < 0.5 ? a.s : c.s;
        const out = cloneRunner(k < 0.5 ? a.s : c.s);
        out.x = a.s.x + (c.s.x - a.s.x) * k;
        out.y = a.s.y + (c.s.y - a.s.y) * k;
        out.z = a.s.z + (c.s.z - a.s.z) * k;
        out.vx = a.s.vx + (c.s.vx - a.s.vx) * k;
        out.vz = a.s.vz + (c.s.vz - a.s.vz) * k;
        out.yaw = lerpAngle(a.s.yaw, c.s.yaw, k);
        out.pitch = a.s.pitch + (c.s.pitch - a.s.pitch) * k;
        return out;
      }
    }
    return b[b.length - 1].s;
  }

  private updateRemotes(dt: number) {
    if (this.celebrate) {
      // Slow motion: let the replay fall behind for the first part of the celebration.
      const age = performance.now() / 1000 - this.celebrate.start;
      if (age < 1.6) this.slowDelay = Math.min(1.0, this.slowDelay + dt * 0.65);
    }
    const renderTime = this.serverTime() - RULES.interpDelay - this.slowDelay;
    for (const r of this.remotes.values()) {
      const s = this.sample(r, renderTime);
      r.render = s;
      const a = r.avatar;
      a.root.position.set(s.x, s.y, s.z);
      a.root.rotation.y = s.yaw;
      a.update(dt, this.t, {
        speed: Math.hypot(s.vx, s.vz), grounded: s.grounded, lunging: s.lunge > 0, stuck: s.stuck > 0, sprinting: s.sprinting,
        immune: s.immune > 0 && s.stuck <= 0, carry: s.carry, pitch: s.pitch,
      });
      if (s.lunge > 0 && r.prevLunge <= 0) this.audio.whoosh(s);
      if (s.boost > 0 && Math.random() < 0.6) this.effects.boostTrail(s);
      r.prevLunge = s.lunge;
      r.prevStuck = s.stuck;
    }
  }

  private updateOwn(dt: number) {
    if (!this.pred || !this.prevPred) return;
    const k = this.acc / DT, a = this.prevPred, b = this.pred;
    this.offset.multiplyScalar(Math.exp(-dt * 12));
    this.own.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k).add(this.offset);
    const s = this.pred;
    const speed = Math.hypot(s.vx, s.vz);
    this.ownAvatar.root.position.copy(this.own);
    this.ownAvatar.root.rotation.y = this.input.yaw;
    this.ownAvatar.update(dt, this.t, {
      speed, grounded: s.grounded, lunging: s.lunge > 0, stuck: s.stuck > 0, sprinting: s.sprinting, immune: false, carry: s.carry, pitch: this.input.pitch,
    });
    if (s.boost > 0 && Math.random() < 0.5) this.effects.boostTrail(this.own);
    this.vm.update(dt, this.t, {
      speed, grounded: s.grounded, sprinting: s.sprinting, lunging: s.lunge > 0, stuck: s.stuck > 0, carry: s.carry, item: s.item, land: this.landKick,
    });
    this.landKick = 0;
    // Footsteps follow the head bob.
    if (s.grounded && speed > 1 && s.stuck <= 0) {
      this.bobPhase += dt * (5 + speed * 0.95);
      const n = Math.floor(this.bobPhase / Math.PI);
      if (n !== this.stepCount) { this.stepCount = n; this.audio.footstep(speed < 4, inMud(s)); }
    }
    this.bobAmt += ((s.grounded && s.stuck <= 0 ? Math.min(speed / RUN.walk, 1.4) : 0) - this.bobAmt) * (1 - Math.exp(-dt * 8));
    this.sink += ((s.stuck > 0 ? 0.6 : 0) - this.sink) * (1 - Math.exp(-dt * 8));
  }

  private updateFlags() {
    if (!this.gi) return;
    for (const team of [0, 1] as const) {
      const f = this.gi.flags[team], m = this.flags[team];
      if (f.state === 'carried') {
        const p = this.posOf(f.carrier);
        if (!p || f.carrier === this.myId) {
          // Our own carried flag is drawn in our hands; others see the beacon over us.
          m.root.visible = false;
        } else {
          m.root.visible = true;
          m.root.position.copy(p);
          m.setMode('beacon');
        }
      } else {
        m.root.visible = true;
        m.setMode('full');
        m.root.position.set(f.x, f.y + (f.state === 'home' ? 0.3 : 0), f.z);
      }
      m.update(this.t, f.state !== 'home', f.state === 'dropped' ? 0.45 : 0);
    }
  }

  private updateCamera(dt: number) {
    const cam = this.kit.camera;
    const s = this.pred;
    if (!s) return;
    let orbit = false;
    if (this.celebrate) {
      const age = performance.now() / 1000 - this.celebrate.start;
      const target = this.posOf(this.celebrate.id);
      if (age < ORBIT_TIME && target) {
        orbit = true;
        const ang = age * 0.55 + 0.6;
        const r = 5.5 + age * 0.6;
        cam.position.set(target.x + Math.cos(ang) * r, target.y + 2.2 + age * 0.3, target.z + Math.sin(ang) * r);
        cam.lookAt(target.x, target.y + 1.2, target.z);
        cam.fov = 60;
      }
    }
    this.vm.group.visible = !orbit && !this.thirdPerson;
    this.ownAvatar.root.visible = orbit || this.thirdPerson;
    if (!orbit) {
      const speed = Math.hypot(s.vx, s.vz);
      const bob = Math.sin(this.bobPhase * 2) * 0.045 * this.bobAmt;
      const sway = Math.cos(this.bobPhase) * 0.02 * this.bobAmt;
      const sh = this.effects.shake;
      const shakeX = (Math.random() - 0.5) * sh * 0.04, shakeY = (Math.random() - 0.5) * sh * 0.04;
      if (this.thirdPerson) {
        this.placeChaseCamera(dt);
        cam.rotation.set(Math.max(-1.55, this.input.pitch - CHASE_TILT) + shakeX, this.input.yaw + shakeY, 0);
      } else {
        cam.position.set(this.own.x, this.own.y + RUN.eye - this.sink + bob, this.own.z);
        cam.rotation.set(this.input.pitch + shakeX, this.input.yaw + shakeY, sway * 0.3);
      }
      // FOV: wider when fast, a punch on lunges and boosts.
      this.fovKick = Math.max(0, this.fovKick - dt * 30);
      const target = BASE_FOV + (s.sprinting ? 7 : 0) + (s.boost > 0 ? 12 : 0) + Math.max(0, speed - RUN.walk) * 0.8 - (s.stuck > 0 ? 8 : 0) + this.fovKick;
      this.fov += (target - this.fov) * (1 - Math.exp(-dt * 8));
      cam.fov = this.fov;
    }
    this.field.clearHedges(cam.position);
    cam.updateProjectionMatrix();
    const fwd = dirFromYawPitch(this.input.yaw, 0);
    // In the chase view, keep hearing from the runner's head so close sounds stay close.
    this.audio.setListener(!orbit && this.thirdPerson ? this.eye : cam.position, fwd);
  }

  /** Put the camera up and behind the runner, pulled in as far as needed to stay clear of scenery. */
  private placeChaseCamera(dt: number) {
    const cam = this.kit.camera, eye = this.eye;
    eye.set(this.own.x, this.own.y + RUN.eye - this.sink, this.own.z);
    const back = dirFromYawPitch(this.input.yaw, this.input.pitch);
    const dir = this.tmpV.set(
      this.own.x - back.x * CHASE_DIST, this.own.y + CHASE_HEIGHT - back.y * CHASE_DIST, this.own.z - back.z * CHASE_DIST,
    ).sub(eye);
    const full = dir.length();
    dir.divideScalar(full);
    this.ray.set(eye, dir);
    this.ray.far = full + CHASE_GAP;
    const hit = this.ray.intersectObjects(this.field.cameraBlockers, false)[0];
    const free = hit ? Math.max(0, hit.distance - CHASE_GAP) / full : 1;
    // Snap in when blocked, ease back out once clear.
    this.chaseOut = Math.min(free, this.chaseOut + (1 - this.chaseOut) * (1 - Math.exp(-dt * 6)));
    cam.position.copy(eye).addScaledVector(dir, full * this.chaseOut);
    cam.position.y = Math.max(cam.position.y, heightAt(cam.position.x, cam.position.z) + CHASE_GAP);
    // Too close to see past the runner: hide it rather than look through its head.
    if (cam.position.distanceTo(eye) < 1) this.ownAvatar.root.visible = false;
  }

  // --- HUD ---------------------------------------------------------------------

  private project(p: THREE.Vector3, w: number, h: number) {
    const v = this.tmpV.copy(p).project(this.kit.camera);
    const behind = v.z > 1;
    let x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
    if (behind) { x = w - x; y = h - y; }
    const m = 50;
    const onScreen = !behind && x > m && x < w - m && y > m && y < h - m;
    if (onScreen) return { x, y, edge: false, angle: 0, onScreen, behind };
    const cx = w / 2, cy = h / 2;
    let dx = x - cx, dy = y - cy;
    if (behind && Math.abs(dy) < 1) dy = 1;
    if (Math.hypot(dx, dy) < 1) { dx = 0; dy = 1; }
    const t = Math.min((cx - m) / Math.max(1e-3, Math.abs(dx)), (cy - m - 30) / Math.max(1e-3, Math.abs(dy)));
    return { x: cx + dx * t, y: cy + dy * t, edge: true, angle: Math.atan2(dx, -dy), onScreen, behind };
  }

  private updateHud() {
    const g = this.gi, s = this.pred, hud = this.hud;
    if (!g || !s) return;
    hud.setScore(g, this.serverTick());
    hud.setFlags(g);
    hud.setStamina(s.stamina, s.tired, s.boost);
    hud.setItem(s.item);
    hud.setStuck(s.stuck);
    hud.setTurf(teamSideAt(s.x), s.carry >= 0);
    hud.showPause(!this.input.locked);
    const speed = Math.hypot(s.vx, s.vz);
    hud.setSpeedLines(s.boost > 0 ? 0.55 + Math.random() * 0.2 : s.lunge > 0 ? 0.6 : Math.max(0, (speed - 7.5) / 6), s.boost > 0);

    // Countdown numbers.
    if (g.phase === 'countdown' && g.phaseEnd) {
      const left = Math.ceil((g.phaseEnd - this.serverTick()) / TICK_RATE);
      if (left !== this.lastCountdown && left >= 1 && left <= 5) {
        this.lastCountdown = left;
        hud.center(String(left), '#fff', 1100);
        this.audio.beep();
      }
    }

    // Lunge readiness and the "you could tag them now" highlight.
    let hot = false;
    const fx = -Math.sin(this.input.yaw), fz = -Math.cos(this.input.yaw);
    for (const r of this.remotes.values()) {
      const e = r.render;
      if (e.team === this.myTeam || e.stuck > 0 || e.immune > 0 || !canTagAt(this.myTeam, e)) continue;
      const dx = e.x - s.x, dz = e.z - s.z, d = Math.hypot(dx, dz);
      if (d < 4.2 && Math.abs(e.y - s.y) < 1.6 && (d < 1 || (dx * fx + dz * fz) / d > 0.85)) hot = true;
    }
    hud.setCrosshair(s.lungeCd / RUN.lungeCooldown, hot && s.lungeCd <= 0 && s.stuck <= 0);

    // World markers.
    const w = innerWidth, h = innerHeight;
    const markers: Marker[] = [];
    const add = (key: string, p: THREE.Vector3, icon: string, color: string, label: string, help = false) => {
      const pr = this.project(p, w, h);
      const dist = Math.round(Math.hypot(p.x - s.x, p.z - s.z));
      markers.push({ key, x: pr.x, y: pr.y, edge: pr.edge, angle: pr.angle, icon, color, label: `${label} ${dist}m`, help });
    };
    const enemy = (1 - this.myTeam) as Team;
    const ef = g.flags[enemy], mf = g.flags[this.myTeam];
    const flagPos = (team: Team) => {
      const f = g.flags[team];
      if (f.state === 'carried') return this.posOf(f.carrier)?.add(new THREE.Vector3(0, 2.6, 0)) ?? null;
      return new THREE.Vector3(f.x, f.y + 3.4, f.z);
    };
    const ep = flagPos(enemy), mp = flagPos(this.myTeam);
    if (ef.state === 'carried' && ef.carrier === this.myId) {
      const b = baseOf(this.myTeam);
      add('score', new THREE.Vector3(b.x, 4, b.z), '★', '#ffb020', 'SCORE');
    } else if (ep) {
      add('ef', ep, '⚑', TEAM_CSS[enemy], ef.state === 'home' ? 'STEAL' : ef.state === 'dropped' ? 'GRAB!' : 'ESCORT');
    }
    if (mp && mf.state !== 'home') add('mf', mp, '⚑', TEAM_CSS[this.myTeam], mf.state === 'dropped' ? 'RETURN' : 'STOP THEM!');
    const now = performance.now();
    for (const r of this.remotes.values()) {
      const e = r.render;
      if (e.team !== this.myTeam || e.stuck <= 0) continue;
      const helping = (this.helps.get(r.id) ?? 0) > now;
      add(`stuck${r.id}`, new THREE.Vector3(e.x, e.y + 2.4, e.z), helping ? '!' : '✋', helping ? '#ffb020' : '#7a5230', helping ? 'HELP!' : 'FREE', helping);
    }
    hud.setMarkers(markers);

    // Name tags over nearby runners.
    const tags: NameTag[] = [];
    for (const r of this.remotes.values()) {
      const e = r.render;
      const d = Math.hypot(e.x - s.x, e.z - s.z);
      const max = e.team === this.myTeam ? 50 : 28;
      if (d > max) continue;
      const pr = this.project(new THREE.Vector3(e.x, e.y + 2.15 - (e.stuck > 0 ? 0.5 : 0), e.z), w, h);
      if (!pr.onScreen) continue;
      tags.push({ key: String(r.id), x: pr.x, y: pr.y, name: hud.roster.get(r.id)?.bot ? `${hud.name(r.id)} 🤖` : hud.name(r.id), color: TEAM_CSS[e.team], stuck: e.stuck, opacity: Math.min(1, (max - d) / 8) });
    }
    hud.setNameTags(tags);

    if (Math.floor(this.t * 2) !== Math.floor((this.t - 0.017) * 2)) {
      hud.netinfo(`${Math.round(this.fps)} fps · ping ${Math.round(this.net.rtt)} ms`);
    }
  }
}
