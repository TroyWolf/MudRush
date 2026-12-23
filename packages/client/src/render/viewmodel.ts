import * as THREE from 'three';
import { TEAM_COLORS, ITEM_BOOST, ITEM_BOMB, type Team } from '@mudrush/shared';
import { toon } from './scene';
import { boostIcon, bombIcon } from './field';
import { waveCloth } from './avatar';

export interface ViewPose {
  speed: number;
  grounded: boolean;
  sprinting: boolean;
  lunging: boolean;
  stuck: boolean;
  carry: -1 | Team;
  item: number;
  /** Set to 1 on a hard landing, decays inside. */
  land: number;
}

/** First-person arms, drawn in their own scene on top of the world. */
export class ViewModel {
  readonly group = new THREE.Group();
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private flag = new THREE.Group();
  private cloth: THREE.Mesh;
  private boost: THREE.Object3D;
  private bomb: THREE.Object3D;
  private phase = 0;
  private reach = 0;
  private stuckT = 0;
  private landT = 0;
  private sway = new THREE.Vector2();

  constructor(team: Team, camera: THREE.Camera) {
    camera.add(this.group);
    this.group.scale.setScalar(0.8);
    const sleeve = toon(TEAM_COLORS[team]);
    const skin = toon(0xf1c27d);
    for (const [arm, s] of [[this.armL, -1], [this.armR, 1]] as const) {
      const sl = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.34), sleeve);
      sl.position.z = 0.05;
      const fore = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.24), skin);
      fore.position.z = -0.22;
      const hand = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.12), skin);
      hand.position.set(0, 0, -0.38);
      const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.06), skin);
      thumb.position.set(-s * 0.06, 0.02, -0.35);
      arm.add(sl, fore, hand, thumb);
      arm.userData.side = s;
      this.group.add(arm);
    }
    // Flag pole held in the left hand while carrying.
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.8, 6), toon(0xffd23f));
    pole.position.y = 0.22;
    this.cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.28, 8, 4), toon(0xffffff, { side: THREE.DoubleSide }));
    this.cloth.geometry.translate(0.21, 0, 0);
    this.cloth.position.set(0, 0.5, 0);
    this.cloth.rotation.y = Math.PI * 0.65;
    this.flag.add(pole, this.cloth);
    this.flag.position.set(0, 0, -0.38);
    this.flag.visible = false;
    this.armL.add(this.flag);
    // Held items in the right hand.
    this.boost = boostIcon(); this.boost.scale.setScalar(0.18);
    this.bomb = bombIcon(); this.bomb.scale.setScalar(0.24);
    for (const o of [this.boost, this.bomb]) { o.position.set(0, 0.07, -0.4); o.visible = false; this.armR.add(o); }
  }

  /** Mouse movement this frame, for a little lag-behind sway. */
  addSway(dx: number, dy: number) {
    this.sway.x = THREE.MathUtils.clamp(this.sway.x + dx * 0.0004, -0.05, 0.05);
    this.sway.y = THREE.MathUtils.clamp(this.sway.y + dy * 0.0004, -0.05, 0.05);
  }

  update(dt: number, t: number, p: ViewPose) {
    const run = p.grounded ? Math.min(p.speed / 9.5, 1.3) : 0.2;
    this.phase += dt * (3 + p.speed * 1.15);
    this.reach += ((p.lunging ? 1 : 0) - this.reach) * (1 - Math.exp(-dt * (p.lunging ? 40 : 10)));
    this.stuckT += ((p.stuck ? 1 : 0) - this.stuckT) * (1 - Math.exp(-dt * 6));
    if (p.land) this.landT = Math.max(this.landT, p.land);
    this.landT = Math.max(0, this.landT - dt * 4);
    this.sway.multiplyScalar(Math.exp(-dt * 8));

    for (const arm of [this.armL, this.armR]) {
      const s = arm.userData.side as number;
      const sw = Math.sin(this.phase + (s > 0 ? Math.PI : 0));
      const pump = p.sprinting ? 1.4 : 1;
      // Base: low at the sides, pointing forward.
      let x = s * 0.3, y = -0.36 + sw * 0.05 * run * pump - this.landT * 0.08, z = -0.32 + sw * 0.09 * run * pump;
      let rx = 0.25 + sw * 0.35 * run * pump, ry = -s * 0.15, rz = 0;
      if (s < 0 && p.carry >= 0) { y += 0.05; z -= 0.05; rx = 0.1; }
      // Lunge: both hands shoot forward toward the crosshair.
      x = THREE.MathUtils.lerp(x, s * 0.1, this.reach);
      y = THREE.MathUtils.lerp(y, -0.14, this.reach);
      z = THREE.MathUtils.lerp(z, -0.6, this.reach);
      rx = THREE.MathUtils.lerp(rx, -0.05, this.reach);
      ry = THREE.MathUtils.lerp(ry, s * 0.15, this.reach);
      // Stuck: arms up, struggling.
      const f = Math.sin(t * 10 + s);
      x = THREE.MathUtils.lerp(x, s * (0.3 + f * 0.04), this.stuckT);
      y = THREE.MathUtils.lerp(y, -0.12 + f * 0.05, this.stuckT);
      z = THREE.MathUtils.lerp(z, -0.55, this.stuckT);
      rx = THREE.MathUtils.lerp(rx, 0.9 + f * 0.25, this.stuckT);
      rz = THREE.MathUtils.lerp(rz, -s * 0.4, this.stuckT);
      arm.position.set(x - this.sway.x, y + this.sway.y, z);
      arm.rotation.set(rx, ry, rz);
    }
    this.flag.visible = p.carry >= 0;
    if (p.carry >= 0) {
      (this.cloth.material as THREE.MeshToonMaterial).color.setHex(TEAM_COLORS[p.carry as Team]);
      waveCloth(this.cloth.geometry as THREE.PlaneGeometry, t * 1.8, 0.04 + run * 0.03);
    }
    this.boost.visible = p.item === ITEM_BOOST;
    this.bomb.visible = p.item === ITEM_BOMB;
    this.boost.rotation.y = this.bomb.rotation.y = t * 1.5;
  }
}
