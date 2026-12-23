import * as THREE from 'three';
import { DT, TEAM_COLORS, stepBomb, type Bomb, type PuddleInfo, type Team } from '@mudrush/shared';
import { toon } from './scene';
import { bombIcon } from './field';

interface Particle { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; max: number; size: number; spin: number; rx: number; ry: number; grav: number; drag: number }

/** A pool of instanced particles with simple physics. */
class Pool {
  readonly mesh: THREE.InstancedMesh;
  private ps: Particle[] = [];
  private free: number[] = [];
  private tmp = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(geo: THREE.BufferGeometry, mat: THREE.Material, readonly cap: number) {
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < cap; i++) {
      this.ps.push({ x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 0, spin: 0, rx: 0, ry: 0, grav: 0, drag: 0 });
      this.free.push(i);
      this.mesh.setColorAt(i, this.col.setHex(0xffffff));
    }
    this.hideAll();
  }

  private hideAll() {
    this.tmp.scale.setScalar(0);
    this.tmp.updateMatrix();
    for (let i = 0; i < this.cap; i++) this.mesh.setMatrixAt(i, this.tmp.matrix);
  }

  spawn(p: Partial<Particle> & { x: number; y: number; z: number }, color: number) {
    const i = this.free.pop();
    if (i === undefined) return;
    Object.assign(this.ps[i], { vx: 0, vy: 0, vz: 0, life: 1, max: 1, size: 0.15, spin: 0, rx: Math.random() * 6, ry: Math.random() * 6, grav: 14, drag: 0.5 }, p);
    this.ps[i].max = this.ps[i].life;
    this.mesh.setColorAt(i, this.col.setHex(color));
    this.mesh.instanceColor!.needsUpdate = true;
  }

  update(dt: number, floor: (x: number, z: number) => number) {
    const m = this.tmp;
    for (let i = 0; i < this.cap; i++) {
      const p = this.ps[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        m.scale.setScalar(0); m.updateMatrix(); this.mesh.setMatrixAt(i, m.matrix);
        this.free.push(i);
        continue;
      }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d; p.vz *= d; p.vy = p.vy * d - p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const f = floor(p.x, p.z) + 0.03;
      if (p.y < f) { p.y = f; p.vy *= -0.2; p.vx *= 0.5; p.vz *= 0.5; p.spin *= 0.5; }
      p.rx += p.spin * dt; p.ry += p.spin * 0.7 * dt;
      const k = Math.min(1, p.life / (p.max * 0.3));
      m.position.set(p.x, p.y, p.z);
      m.rotation.set(p.rx, p.ry, 0);
      m.scale.setScalar(p.size * k);
      m.updateMatrix();
      this.mesh.setMatrixAt(i, m.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

interface PuddleView { info: PuddleInfo; mesh: THREE.Group; age: number }
interface BombView { b: Bomb; mesh: THREE.Object3D; acc: number }

export class Effects {
  private blobs: Pool;
  private confetti: Pool;
  private puddles = new Map<number, PuddleView>();
  private bombs = new Map<number, BombView>();
  shake = 0;

  constructor(private readonly scene: THREE.Scene, private readonly floor: (x: number, z: number) => number, maxParticles: number) {
    this.blobs = new Pool(new THREE.IcosahedronGeometry(1, 0), toon(0xffffff), Math.floor(maxParticles * 0.6));
    this.confetti = new Pool(new THREE.PlaneGeometry(1, 0.6), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), Math.floor(maxParticles * 0.4));
    scene.add(this.blobs.mesh, this.confetti.mesh);
  }

  /** Big cartoon mud explosion (tags and bomb splats). */
  mudSplat(p: { x: number; y: number; z: number }, power = 1) {
    const cols = [0x6b4423, 0x7d5230, 0x5a381c, 0x8f6338];
    for (let i = 0; i < 40 * power; i++) {
      const a = Math.random() * Math.PI * 2, s = (2 + Math.random() * 5) * power;
      this.blobs.spawn({
        x: p.x, y: p.y + 0.5 + Math.random() * 0.6, z: p.z,
        vx: Math.cos(a) * s, vy: 3 + Math.random() * 6 * power, vz: Math.sin(a) * s,
        life: 0.8 + Math.random() * 0.8, size: 0.08 + Math.random() * 0.16, spin: 8, grav: 16, drag: 0.8,
      }, cols[i % cols.length]);
    }
  }

  dust(p: { x: number; y: number; z: number }, n = 8) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      this.blobs.spawn({ x: p.x, y: p.y + 0.05, z: p.z, vx: Math.cos(a) * 2, vy: 0.6 + Math.random(), vz: Math.sin(a) * 2, life: 0.5, size: 0.08, grav: 1, drag: 4 }, 0xd8c49a);
    }
  }

  sparkle(p: { x: number; y: number; z: number }, color: number) {
    for (let i = 0; i < 24; i++) {
      const a = Math.random() * Math.PI * 2;
      this.blobs.spawn({ x: p.x, y: p.y + 1, z: p.z, vx: Math.cos(a) * 3, vy: 1 + Math.random() * 4, vz: Math.sin(a) * 3, life: 0.7, size: 0.06, grav: 3, drag: 2, spin: 10 }, color);
    }
  }

  /** Team-colored confetti shower over a point. */
  confettiBurst(p: { x: number; y: number; z: number }, team: Team, n = 220) {
    const cols = [TEAM_COLORS[team], 0xffffff, 0xffd23f, TEAM_COLORS[team]];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 7;
      this.confetti.spawn({
        x: p.x, y: p.y + 1.5, z: p.z, vx: Math.cos(a) * s, vy: 6 + Math.random() * 9, vz: Math.sin(a) * s,
        life: 3 + Math.random() * 2, size: 0.18 + Math.random() * 0.1, spin: 6 + Math.random() * 8, grav: 5, drag: 1.6,
      }, cols[i % cols.length]);
    }
  }

  /** Little trail of particles behind a boosted runner. */
  boostTrail(p: { x: number; y: number; z: number }) {
    this.blobs.spawn({ x: p.x + (Math.random() - 0.5) * 0.4, y: p.y + 0.3 + Math.random() * 1.2, z: p.z + (Math.random() - 0.5) * 0.4, vy: 0.3, life: 0.45, size: 0.07, grav: 0, drag: 2 }, 0x35e0ff);
  }

  addBomb(b: Bomb) {
    const mesh = bombIcon();
    mesh.scale.setScalar(0.8);
    mesh.position.set(b.x, b.y, b.z);
    this.scene.add(mesh);
    this.bombs.set(b.id, { b, mesh, acc: 0 });
  }

  removeBomb(id: number) {
    const v = this.bombs.get(id);
    if (!v) return;
    this.scene.remove(v.mesh);
    this.bombs.delete(id);
  }

  addPuddle(info: PuddleInfo) {
    if (this.puddles.has(info.id)) return;
    const g = new THREE.Group();
    const mud = new THREE.Mesh(new THREE.CircleGeometry(info.r, 40).rotateX(-Math.PI / 2), new THREE.MeshPhongMaterial({ color: 0x5e3b1d, shininess: 80, specular: 0x888888, polygonOffset: true, polygonOffsetFactor: -4 }));
    g.add(mud);
    const ring = new THREE.Mesh(new THREE.RingGeometry(info.r - 0.15, info.r, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: TEAM_COLORS[info.team], polygonOffset: true, polygonOffsetFactor: -5 }));
    g.add(ring);
    // Lumpy mud blobs around the edge.
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + Math.random() * 0.3, r = info.r * (0.3 + Math.random() * 0.6);
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.3 + Math.random() * 0.3, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), toon(0x6b4423));
      b.scale.y = 0.4;
      b.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      g.add(b);
    }
    g.position.set(info.x, info.y + 0.04, info.z);
    g.scale.setScalar(0.01);
    this.scene.add(g);
    this.puddles.set(info.id, { info, mesh: g, age: 0 });
  }

  /** Keep puddles in sync with the server's list. */
  syncPuddles(list: PuddleInfo[]) {
    const ids = new Set(list.map((p) => p.id));
    for (const p of list) if (!this.puddles.has(p.id)) this.addPuddle(p);
    for (const [id, v] of this.puddles) if (!ids.has(id)) { this.scene.remove(v.mesh); this.puddles.delete(id); }
  }

  update(dt: number) {
    this.blobs.update(dt, this.floor);
    this.confetti.update(dt, this.floor);
    this.shake = Math.max(0, this.shake - dt * 2.5);
    for (const v of this.puddles.values()) {
      v.age += dt;
      const s = Math.min(1, v.age * 6);
      v.mesh.scale.setScalar(s * (1 + Math.sin(v.age * 4) * 0.015));
    }
    for (const [id, v] of this.bombs) {
      // Same arc as the server, stepped at its tick rate.
      v.acc += dt;
      while (v.acc >= DT) {
        v.acc -= DT;
        if (stepBomb(v.b, DT)) { this.removeBomb(id); break; }
      }
      v.mesh.position.set(v.b.x, v.b.y, v.b.z);
      v.mesh.rotation.x += dt * 8;
    }
  }
}
