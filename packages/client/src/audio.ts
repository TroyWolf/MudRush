import type { Vec3 } from '@mudrush/shared';

/** Synthesized, positional sound effects, a crowd that reacts, and a spoken announcer. */
export class GameAudio {
  readonly ctx: AudioContext;
  private master: GainNode;
  private noise: AudioBuffer;
  private crowdGain?: GainNode;
  private crowdFilter?: BiquadFilterNode;
  private excitement = 0;
  announcer = true;
  private voice: SpeechSynthesisVoice | null = null;
  private lastSpoken = 0;

  constructor(volume = 0.6) {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = volume;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 5;
    this.master.connect(comp).connect(this.ctx.destination);
    this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    if ('speechSynthesis' in window) {
      const pick = () => {
        const vs = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
        this.voice = vs.find((v) => /Google US English|Daniel|Alex|Samantha|Aaron/.test(v.name)) ?? vs[0] ?? null;
      };
      pick();
      speechSynthesis.onvoiceschanged = pick;
    }
  }

  resume() { void this.ctx.resume(); }

  setListener(pos: Vec3, fwd: Vec3) {
    const l = this.ctx.listener, t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(pos.x, t); l.positionY.setValueAtTime(pos.y, t); l.positionZ.setValueAtTime(pos.z, t);
      l.forwardX.setValueAtTime(fwd.x, t); l.forwardY.setValueAtTime(fwd.y, t); l.forwardZ.setValueAtTime(fwd.z, t);
      l.upX.setValueAtTime(0, t); l.upY.setValueAtTime(1, t); l.upZ.setValueAtTime(0, t);
    } else {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
    }
  }

  private out(pos: Vec3 | null | undefined): AudioNode {
    if (!pos) return this.master;
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = 6;
    p.rolloffFactor = 1.1;
    p.positionX.value = pos.x; p.positionY.value = pos.y + 1; p.positionZ.value = pos.z;
    p.connect(this.master);
    return p;
  }

  private tone(dest: AudioNode, t: number, dur: number, type: OscillatorType, f0: number, f1: number, vol: number, attack = 0.005) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
    return o;
  }

  private burst(dest: AudioNode, t: number, dur: number, type: BiquadFilterType, f0: number, f1: number, vol: number, q = 0.8) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  private get now() { return this.ctx.currentTime; }

  footstep(soft = false, mud = false) {
    const t = this.now;
    if (mud) this.burst(this.master, t, 0.12, 'lowpass', 700, 200, 0.18, 4);
    else this.burst(this.master, t, 0.06, 'bandpass', soft ? 900 : 1400, 500, soft ? 0.05 : 0.09, 1.5);
  }

  jump() { this.burst(this.master, this.now, 0.15, 'bandpass', 600, 1800, 0.06, 1); }
  land() { this.burst(this.master, this.now, 0.12, 'lowpass', 500, 100, 0.25); }

  whoosh(pos?: Vec3 | null, vol = 0.22) {
    this.burst(this.out(pos), this.now, 0.28, 'bandpass', 500, 2600, vol, 1.2);
  }

  /** Cartoon "boing" plus a wet splat: someone got tagged. */
  tag(pos: Vec3 | null) {
    const d = this.out(pos), t = this.now;
    const o = this.tone(d, t, 0.5, 'sine', 180, 520, 0.45);
    const lfo = this.ctx.createOscillator(), lg = this.ctx.createGain();
    lfo.frequency.value = 22; lg.gain.value = 40;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t); lfo.stop(t + 0.55);
    this.burst(d, t, 0.35, 'lowpass', 1200, 150, 0.6, 3);
  }

  squelch() {
    const t = this.now;
    this.burst(this.master, t, 0.25, 'lowpass', 900, 120, 0.4, 6);
    this.tone(this.master, t + 0.05, 0.25, 'sine', 120, 60, 0.3);
  }

  rescue(pos: Vec3 | null) {
    const d = this.out(pos), t = this.now;
    [660, 880, 1320].forEach((f, i) => this.tone(d, t + i * 0.07, 0.35, 'triangle', f, f, 0.25));
  }

  grab() {
    const t = this.now;
    for (let i = 0; i < 3; i++) {
      this.tone(this.master, t + i * 0.18, 0.15, 'square', 740, 740, 0.12);
      this.tone(this.master, t + i * 0.18 + 0.09, 0.12, 'square', 988, 988, 0.12);
    }
  }

  drop() { this.tone(this.master, this.now, 0.4, 'triangle', 440, 220, 0.25); }

  returned() {
    const t = this.now;
    [784, 659, 523].forEach((f, i) => this.tone(this.master, t + i * 0.09, 0.3, 'triangle', f, f, 0.22));
  }

  /** Brassy fanfare for a capture. */
  fanfare(win = false) {
    const t = this.now;
    const notes = win ? [523, 659, 784, 1047, 784, 1047] : [523, 659, 784, 1047];
    notes.forEach((f, i) => {
      const len = i === notes.length - 1 ? 0.9 : 0.16;
      for (const det of [0, 4]) {
        const o = this.tone(this.master, t + i * 0.15, len, 'sawtooth', f + det, f + det, 0.09, 0.02);
        void o;
      }
    });
    this.cheer(1);
  }

  whistle(long = false) {
    const t = this.now;
    const o = this.tone(this.master, t, long ? 0.9 : 0.35, 'sine', 2900, 2700, 0.22, 0.02);
    const lfo = this.ctx.createOscillator(), lg = this.ctx.createGain();
    lfo.frequency.value = 38; lg.gain.value = 160;
    lfo.connect(lg).connect(o.frequency);
    lfo.start(t); lfo.stop(t + 1);
  }

  beep(high = false) { this.tone(this.master, this.now, high ? 0.4 : 0.15, 'square', high ? 1046 : 523, high ? 1046 : 523, 0.12); }

  pickup() {
    const t = this.now;
    [988, 1319, 1760].forEach((f, i) => this.tone(this.master, t + i * 0.05, 0.2, 'sine', f, f, 0.18));
  }

  boost(pos: Vec3 | null) {
    const d = this.out(pos), t = this.now;
    this.tone(d, t, 0.6, 'sawtooth', 120, 900, 0.12, 0.05);
    this.burst(d, t, 0.6, 'bandpass', 400, 4000, 0.2, 1);
  }

  throwBomb(pos: Vec3 | null) { this.burst(this.out(pos), this.now, 0.2, 'bandpass', 300, 1200, 0.2, 1); }

  splat(pos: Vec3 | null) {
    const d = this.out(pos), t = this.now;
    this.burst(d, t, 0.5, 'lowpass', 1500, 90, 0.8, 2);
    this.tone(d, t, 0.3, 'sine', 140, 50, 0.4);
  }

  help(pos: Vec3 | null) {
    const d = this.out(pos), t = this.now;
    this.tone(d, t, 0.18, 'triangle', 880, 880, 0.25);
    this.tone(d, t + 0.2, 0.25, 'triangle', 1175, 1175, 0.25);
  }

  /** Raise the crowd's roar (0..1); it decays by itself. */
  cheer(amount: number) { this.excitement = Math.min(1.2, this.excitement + amount); }

  /** Called every frame: the ever-present crowd bed. */
  update(dt: number) {
    if (!this.crowdGain) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noise; src.loop = true;
      this.crowdFilter = this.ctx.createBiquadFilter();
      this.crowdFilter.type = 'bandpass'; this.crowdFilter.Q.value = 0.6; this.crowdFilter.frequency.value = 700;
      this.crowdGain = this.ctx.createGain();
      this.crowdGain.gain.value = 0;
      src.connect(this.crowdFilter).connect(this.crowdGain).connect(this.master);
      src.start();
    }
    this.excitement = Math.max(0, this.excitement - dt * 0.3);
    const t = this.now;
    this.crowdGain.gain.setTargetAtTime(0.025 + this.excitement * 0.22, t, 0.15);
    this.crowdFilter!.frequency.setTargetAtTime(600 + this.excitement * 900, t, 0.2);
  }

  /** Speak an announcer line. Important lines cut off whatever is playing. */
  say(text: string, important = false) {
    if (!this.announcer || !('speechSynthesis' in window)) return;
    const now = performance.now();
    if (!important && (speechSynthesis.speaking || now - this.lastSpoken < 1200)) return;
    if (important) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = 1.12;
    u.pitch = 1.05;
    u.volume = 0.9;
    speechSynthesis.speak(u);
    this.lastSpoken = now;
  }
}
