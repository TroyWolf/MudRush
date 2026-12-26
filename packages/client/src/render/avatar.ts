import * as THREE from 'three';
import { TEAM_COLORS, type Team } from '@mudrush/shared';
import { toon } from './scene';

const SKINS = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac, 0xa8754f];
const HAIR = [0x2b1b0e, 0x5a3a1a, 0xd9a441, 0x111111, 0x8a3b12, 0x3d2a1a];

function numberTex(num: number, team: Team): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#' + TEAM_COLORS[team].toString(16).padStart(6, '0');
  c.fillRect(0, 0, 64, 64);
  c.fillStyle = '#ffffff';
  c.fillRect(0, 50, 64, 6);
  c.font = 'bold 40px Arial Black, Arial, sans-serif';
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,.25)';
  c.strokeText(String(num), 32, 28);
  c.fillText(String(num), 32, 28);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface AvatarPose {
  speed: number;
  grounded: boolean;
  lunging: boolean;
  stuck: boolean;
  sprinting: boolean;
  immune: boolean;
  carry: -1 | Team;
  pitch: number;
}

/** A chunky cartoon runner built from boxes and spheres. Origin at the feet; faces -Z. */
export class Avatar {
  readonly root = new THREE.Group();
  private body = new THREE.Group();
  private torso: THREE.Mesh;
  private head = new THREE.Group();
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private mud: THREE.Mesh;
  private backFlag: THREE.Group;
  private backCloth: THREE.Mesh;
  private phase = Math.random() * 10;
  private sink = 0;
  private lean = 0;
  private reach = 0;
  private jersey: THREE.MeshToonMaterial;
  private mats: THREE.Material[] = [];

  constructor(readonly team: Team, private num: number, seed: number) {
    const color = TEAM_COLORS[team];
    const skin = toon(SKINS[seed % SKINS.length]);
    const shorts = toon(team === 0 ? 0x8a1f18 : 0x163f80);
    const shoe = toon(0xffffff);
    const hairMat = toon(HAIR[(seed * 7) % HAIR.length]);
    this.jersey = toon(0xffffff, { map: numberTex(num, team) });
    const plain = toon(color);
    this.mats.push(skin, shorts, shoe, hairMat, this.jersey, plain);

    this.root.add(this.body);
    // Torso: number on front and back faces (+Z is the back since forward is -Z).
    const torsoMats = [plain, plain, plain, plain, this.jersey, this.jersey];
    this.torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.32), torsoMats);
    this.torso.position.y = 1.18;
    this.body.add(this.torso);
    // Head.
    this.head.position.y = 1.62;
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.34), skin);
    this.head.add(face);
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.36), hairMat);
    hair.position.y = 0.17;
    this.head.add(hair);
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.07, 0.37), plain);
    band.position.y = 0.08;
    this.head.add(band);
    const eyeMat = toon(0x1a1a1a);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.02), eyeMat);
      eye.position.set(s * 0.08, 0.0, -0.175);
      this.head.add(eye);
    }
    this.body.add(this.head);
    // Arms (pivot at the shoulder).
    for (const [arm, s] of [[this.armL, -1], [this.armR, 1]] as const) {
      arm.position.set(s * 0.36, 1.44, 0);
      const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.26, 0.17), plain);
      sleeve.position.y = -0.11;
      const fore = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.14), skin);
      fore.position.y = -0.4;
      arm.add(sleeve, fore);
      this.body.add(arm);
    }
    // Legs (pivot at the hip).
    for (const [leg, s] of [[this.legL, -1], [this.legR, 1]] as const) {
      leg.position.set(s * 0.14, 0.88, 0);
      const short = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.3, 0.24), shorts);
      short.position.y = -0.12;
      const shin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.48, 0.16), skin);
      shin.position.y = -0.5;
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.3), shoe);
      foot.position.set(0, -0.78, -0.05);
      leg.add(short, shin, foot);
      this.body.add(leg);
    }
    for (const m of this.body.children) m.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = true; });

    // Mud mound shown while stuck.
    this.mud = new THREE.Mesh(new THREE.SphereGeometry(0.75, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), toon(0x6b4423));
    this.mud.scale.set(1, 0.55, 1);
    this.mud.visible = false;
    this.root.add(this.mud);

    // Flag carried on the back.
    this.backFlag = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.6, 6), toon(0xffffff));
    pole.position.y = 0.8;
    this.backCloth = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45, 6, 3), toon(0xffffff, { side: THREE.DoubleSide }));
    this.backCloth.position.set(0, 1.35, 0.36);
    this.backCloth.rotation.y = Math.PI / 2;
    this.backFlag.add(pole, this.backCloth);
    this.backFlag.position.set(0, 0.95, 0.2);
    this.backFlag.rotation.x = 0.25;
    this.backFlag.visible = false;
    this.body.add(this.backFlag);
  }

  /** Lean the carried flag to one side, so it stays off the crosshair when seen from behind. */
  leanFlagAside() { this.backFlag.rotation.z = -0.4; }

  setNumber(num: number) {
    if (num === this.num) return;
    this.num = num;
    this.jersey.map?.dispose();
    this.jersey.map = numberTex(num, this.team);
    this.jersey.needsUpdate = true;
  }

  update(dt: number, t: number, p: AvatarPose) {
    const run = Math.min(p.speed / 9, 1.2);
    this.phase += dt * (4 + p.speed * 1.25);
    const sw = Math.sin(this.phase);
    const k = 1 - Math.exp(-dt * 14);

    this.sink += ((p.stuck ? 0.6 : 0) - this.sink) * (1 - Math.exp(-dt * 8));
    this.lean += ((p.lunging ? 0.75 : p.sprinting ? 0.25 : run * 0.12) - this.lean) * k;
    this.reach += ((p.lunging ? 1 : 0) - this.reach) * (1 - Math.exp(-dt * 25));

    this.body.position.y = -this.sink + (p.grounded && !p.stuck ? Math.abs(Math.cos(this.phase)) * 0.06 * run : 0);
    this.body.rotation.x = -this.lean;
    this.head.rotation.x = this.lean * 0.6 + p.pitch * 0.4;

    if (p.stuck) {
      // Flailing in the mud.
      const f = Math.sin(t * 9);
      this.armL.rotation.set(Math.PI * 0.85 + f * 0.3, 0, -0.3 + f * 0.2);
      this.armR.rotation.set(Math.PI * 0.85 - f * 0.3, 0, 0.3 - f * 0.2);
      this.legL.rotation.x = 0; this.legR.rotation.x = 0;
    } else if (!p.grounded) {
      this.legL.rotation.x = 0.7; this.legR.rotation.x = -0.4;
      this.armL.rotation.set(1.2, 0, -0.4); this.armR.rotation.set(1.2, 0, 0.4);
    } else {
      const amp = 0.25 + run * 0.75;
      this.legL.rotation.x = sw * amp;
      this.legR.rotation.x = -sw * amp;
      this.armL.rotation.set(-sw * amp * 0.9, 0, -0.08);
      this.armR.rotation.set(sw * amp * 0.9, 0, 0.08);
    }
    if (this.reach > 0.01 && !p.stuck) {
      // Lunging: both arms thrust forward to tag.
      const r = this.reach;
      const ahead = Math.PI / 2 + this.lean; // level with the ground, despite the body's forward lean
      this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, ahead, r);
      this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, ahead, r);
    }
    if (p.carry >= 0 && !p.stuck) {
      // Pump one arm holding the flag high.
      this.armL.rotation.set(-0.4, 0, -0.2);
    }

    this.mud.visible = this.sink > 0.05;
    this.mud.scale.set(1 + Math.sin(t * 6) * 0.04, 0.55 * Math.min(1, this.sink / 0.6), 1 + Math.cos(t * 6) * 0.04);

    this.backFlag.visible = p.carry >= 0;
    if (p.carry >= 0) {
      const m = this.backCloth.material as THREE.MeshToonMaterial;
      m.color.setHex(TEAM_COLORS[p.carry as Team]);
      waveCloth(this.backCloth.geometry as THREE.PlaneGeometry, t * 1.6, 0.08);
    }
    // Immunity: blink.
    this.root.visible = !p.immune || Math.floor(t * 12) % 2 === 0;
  }

  dispose() {
    this.root.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    for (const m of this.mats) m.dispose();
    this.jersey.map?.dispose();
  }
}

/** Ripple a plane's vertices along its local Z, stronger toward the free edge (local +X). */
export function waveCloth(geo: THREE.PlaneGeometry, t: number, amp: number) {
  const pos = geo.attributes.position;
  const w = geo.parameters.width;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const f = (x + w / 2) / w;
    pos.setZ(i, Math.sin(x * 6 - t * 7 + y * 2) * amp * f);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

/** Full-size flag on a pole: at its stand, dropped on the ground, or carried. */
export class FlagModel {
  readonly root = new THREE.Group();
  private cloth: THREE.Mesh;
  private beacon: THREE.Mesh;
  private parts: THREE.Object3D[] = [];
  private spin = new THREE.Group();

  constructor(team: Team) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 3.2, 10), toon(0xffd23f));
    pole.position.y = 1.6;
    pole.castShadow = true;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), toon(0xffd23f));
    ball.position.y = 3.25;
    this.cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.1, 14, 7), toon(TEAM_COLORS[team], { side: THREE.DoubleSide }));
    this.cloth.geometry.translate(0.85, 0, 0);
    this.cloth.position.set(0.04, 2.55, 0);
    this.cloth.castShadow = true;
    // A tall see-through beam so everyone can find the flag.
    this.beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 60, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: TEAM_COLORS[team], transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide, fog: false }),
    );
    this.beacon.position.y = 30;
    // The cloth flies along Z so players looking down the field see it face-on.
    this.spin.rotation.y = Math.PI / 2;
    this.spin.add(pole, ball, this.cloth);
    this.root.add(this.spin, this.beacon);
    this.parts = [pole, ball, this.cloth];
  }

  /** 'beacon' hides the flag itself (a carrier wears a small one) but keeps the beam. */
  setMode(mode: 'full' | 'beacon') {
    for (const p of this.parts) p.visible = mode === 'full';
  }

  update(t: number, beacon: boolean, tilt: number) {
    const pos = this.cloth.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      pos.setZ(i, Math.sin(x * 4 - t * 6 + y * 1.5) * 0.14 * (x / 1.7));
    }
    pos.needsUpdate = true;
    this.cloth.geometry.computeVertexNormals();
    this.beacon.visible = beacon;
    (this.beacon.material as THREE.MeshBasicMaterial).opacity = 0.16 + Math.sin(t * 5) * 0.06;
    this.spin.rotation.x = tilt;
  }
}
