import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FIELD, MAP, RULES, TEAM_COLORS, ITEM_BOOST, heightAt, baseOf, type Box, type Team } from '@mudrush/shared';
import { toon } from './scene';
import type { Quality } from '../quality';

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const hayTex = () => canvasTex(128, 64, (c) => {
  c.fillStyle = '#f2c94c'; c.fillRect(0, 0, 128, 64);
  for (let i = 0; i < 260; i++) {
    c.strokeStyle = Math.random() < 0.5 ? '#d9a92e' : '#ffe08a';
    c.lineWidth = 1.5;
    const x = Math.random() * 128, y = Math.random() * 64;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + 6 + Math.random() * 10, y + (Math.random() - 0.5) * 3); c.stroke();
  }
  c.fillStyle = '#b5772a'; c.fillRect(30, 0, 5, 64); c.fillRect(93, 0, 5, 64);
});

const crateTex = () => canvasTex(64, 64, (c) => {
  c.fillStyle = '#c98a4b'; c.fillRect(0, 0, 64, 64);
  c.fillStyle = '#b07440';
  for (let y = 0; y < 64; y += 16) c.fillRect(0, y, 64, 2);
  c.strokeStyle = '#8a5528'; c.lineWidth = 7; c.strokeRect(3, 3, 58, 58);
  c.beginPath(); c.moveTo(6, 6); c.lineTo(58, 58); c.stroke();
});

const plankTex = () => canvasTex(64, 64, (c) => {
  c.fillStyle = '#a8703f'; c.fillRect(0, 0, 64, 64);
  c.fillStyle = '#7e4f27';
  for (let x = 0; x < 64; x += 11) c.fillRect(x, 0, 2, 64);
});

const barnTex = () => canvasTex(64, 64, (c) => {
  c.fillStyle = '#c8392f'; c.fillRect(0, 0, 64, 64);
  c.fillStyle = '#a92c24';
  for (let x = 0; x < 64; x += 8) c.fillRect(x, 0, 2, 64);
});

export interface PadView { group: THREE.Group; icon: THREE.Object3D; ring: THREE.Mesh; type: number }

export class Field {
  readonly group = new THREE.Group();
  readonly pads: PadView[] = [];
  private crowd: THREE.InstancedMesh;
  private crowdBase: { x: number; y: number; z: number; phase: number; team: Team }[] = [];
  private captureRings: THREE.Mesh[] = [];
  private pennants: THREE.Mesh[] = [];
  private water: THREE.Mesh;
  private tmp = new THREE.Object3D();
  /** Scenery the chase camera must not end up behind or inside. */
  readonly cameraBlockers: THREE.Object3D[];
  private hedges: THREE.Mesh[] = [];
  /** Crowd excitement per team, decays over time. */
  cheer: [number, number] = [0, 0];

  constructor(q: Quality) {
    const g = this.group;
    g.add(this.buildGround());

    // Creek water: a shallow muddy surface.
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(FIELD.mudHalf * 2 + 1.2, FIELD.halfZ * 2 + 8, 8, 40).rotateX(-Math.PI / 2),
      new THREE.MeshPhongMaterial({ color: 0x8a6a3c, transparent: true, opacity: 0.72, shininess: 90, specular: 0xffffff }),
    );
    water.position.y = -0.32;
    this.water = water;
    g.add(water);

    this.buildLines();
    const firstBlocker = g.children.length;
    this.buildObstacles(q);
    this.buildTrees(q);
    this.cameraBlockers = g.children.slice(firstBlocker).filter((o) => !o.userData.cameraPasses);
    this.buildBases();
    this.buildPads();
    this.crowd = this.buildStands();
    this.buildPerimeter();
  }

  private buildGround(): THREE.Mesh {
    const W = FIELD.halfX * 2 + 90, D = FIELD.halfZ * 2 + 70;
    const geo = new THREE.PlaneGeometry(W, D, Math.round(W / 1.2), Math.round(D / 1.2)).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const grassA = new THREE.Color(0x6cc24a), grassB = new THREE.Color(0x5bb13c);
    const red = new THREE.Color(0xff8a5c), blue = new THREE.Color(0x63b4ff);
    const mud = new THREE.Color(0x7a5532), outside = new THREE.Color(0x4f9a35);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      pos.setY(i, heightAt(x, z));
      const ax = Math.abs(x);
      const inField = ax < FIELD.halfX && Math.abs(z) < FIELD.halfZ;
      // Mowed stripes, tinted warm on Red's half and cool on Blue's.
      c.copy(Math.floor((x + 300) / 6) % 2 === 0 ? grassA : grassB);
      if (inField) c.lerp(x < 0 ? red : blue, 0.13);
      else c.copy(outside);
      const m = THREE.MathUtils.smoothstep(FIELD.mudHalf + 1.2 - ax, 0, 1.4);
      c.lerp(mud, m);
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.receiveShadow = true;
    return mesh;
  }

  /** A painted strip that follows the terrain. */
  private paintStrip(x0: number, z0: number, x1: number, z1: number, width: number, color: number, lift = 0.04) {
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(2, Math.ceil(len / 1));
    const verts: number[] = [], idx: number[] = [];
    const dx = (x1 - x0) / len, dz = (z1 - z0) / len, px = -dz * width / 2, pz = dx * width / 2;
    for (let i = 0; i <= n; i++) {
      const t = i / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      for (const s of [-1, 1]) {
        const vx = x + px * s, vz = z + pz * s;
        verts.push(vx, heightAt(vx, vz) + lift, vz);
      }
      if (i < n) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
    m.receiveShadow = true;
    this.group.add(m);
  }

  private buildLines() {
    const hx = FIELD.halfX - 2, hz = FIELD.halfZ - 2;
    // Boundary lines.
    this.paintStrip(-hx, -hz, hx, -hz, 0.3, 0xffffff);
    this.paintStrip(-hx, hz, hx, hz, 0.3, 0xffffff);
    this.paintStrip(-hx, -hz, -hx, hz, 0.3, 0xffffff);
    this.paintStrip(hx, -hz, hx, hz, 0.3, 0xffffff);
    // Team border lines on each creek bank: cross it and you're on their turf.
    this.paintStrip(-FIELD.mudHalf - 1.1, -hz, -FIELD.mudHalf - 1.1, hz, 0.45, TEAM_COLORS[0]);
    this.paintStrip(FIELD.mudHalf + 1.1, -hz, FIELD.mudHalf + 1.1, hz, 0.45, TEAM_COLORS[1]);
  }

  /** Hide any side of the boundary hedge the camera is outside of, so it can't block the view of the field. */
  clearHedges(cam: THREE.Vector3) {
    for (const h of this.hedges) {
      const alongZ = h.position.x !== 0;
      const past = alongZ ? cam.x * Math.sign(h.position.x) - Math.abs(h.position.x) : cam.z * Math.sign(h.position.z) - Math.abs(h.position.z);
      h.visible = past < -0.6;
    }
  }

  private buildObstacles(q: Quality) {
    const mats: Record<Box['kind'], THREE.Material | THREE.Material[]> = {
      hay: toon(0xffffff, { map: hayTex() }),
      crate: toon(0xffffff, { map: crateTex() }),
      fence: toon(0xffffff),
      wall: toon(0xffffff, { map: barnTex() }),
      bridge: toon(0xffffff, { map: plankTex() }),
    };
    for (const b of MAP.boxes) {
      if (b.kind === 'fence') { this.buildFence(b); continue; }
      const bottom = b.kind === 'bridge' ? b.top - 0.25 : heightAt(b.x, b.z) - 0.6;
      const h = b.top - bottom;
      const geo = new THREE.BoxGeometry(b.hx * 2, h, b.hz * 2);
      if (b.kind === 'hay' || b.kind === 'crate' || b.kind === 'bridge') {
        // Scale UVs so textures keep their proportions.
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(Math.max(b.hx, b.hz) * 2 / 1.2)), uv.getY(i));
        (mats[b.kind] as THREE.MeshToonMaterial).map!.wrapS = THREE.RepeatWrapping;
      }
      const m = new THREE.Mesh(geo, mats[b.kind]);
      m.position.set(b.x, bottom + h / 2, b.z);
      m.castShadow = q.shadows;
      m.receiveShadow = true;
      this.group.add(m);
      if (b.kind === 'bridge') {
        // Handrails.
        for (const s of [-1, 1]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, 0.08, 0.08), toon(0xe9e2d0));
          rail.position.set(b.x, b.top + 0.75, b.z + s * (b.hz - 0.05));
          this.group.add(rail);
          for (let k = -2; k <= 2; k++) {
            const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.8, 0.1), toon(0xe9e2d0));
            post.position.set(b.x + k * (b.hx / 2.2), b.top + 0.38, b.z + s * (b.hz - 0.05));
            this.group.add(post);
          }
        }
      }
    }
    // Barn roofs, trim and hay loft decoration.
    for (const barn of MAP.barns) {
      const roofMat = toon(0x5d4a42);
      const span = barn.hz + 0.6, rise = 2.0, len = barn.hx * 2 + 0.8;
      const slope = Math.hypot(span, rise);
      for (const s of [-1, 1]) {
        const roof = new THREE.Mesh(new THREE.BoxGeometry(len, 0.18, slope), roofMat);
        roof.position.set(barn.x, heightAt(barn.x, barn.z) + barn.height + rise / 2 - 0.2, barn.z + s * span / 2);
        roof.rotation.x = s * Math.atan2(rise, span);
        roof.castShadow = q.shadows;
        this.group.add(roof);
      }
      // Gables.
      const shape = new THREE.Shape();
      shape.moveTo(-barn.hz, 0); shape.lineTo(barn.hz, 0); shape.lineTo(0, rise); shape.closePath();
      const gable = new THREE.ShapeGeometry(shape);
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(gable, toon(0xc8392f, { side: THREE.DoubleSide }));
        m.position.set(barn.x + s * barn.hx, heightAt(barn.x, barn.z) + barn.height - 0.2, barn.z);
        m.rotation.y = Math.PI / 2;
        this.group.add(m);
        // White door frames.
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.25, 3.4), toon(0xffffff));
        frame.position.set(barn.x + s * barn.hx, heightAt(barn.x, barn.z) + 2.7, barn.z);
        // Thin, and right at camera height: stopping for it would jolt the view at every doorway.
        frame.userData.cameraPasses = true;
        this.group.add(frame);
      }
    }
  }

  private buildFence(b: Box) {
    const alongZ = b.hz > b.hx, len = (alongZ ? b.hz : b.hx) * 2;
    const posts = Math.max(2, Math.round(len / 2) + 1);
    const mat = toon(0xf7f3ea);
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < posts; i++) {
      const t = -len / 2 + (len * i) / (posts - 1);
      const x = b.x + (alongZ ? 0 : t), z = b.z + (alongZ ? t : 0);
      const base = heightAt(x, z);
      parts.push(new THREE.BoxGeometry(0.14, b.top - base + 0.08, 0.14).translate(x, (base + b.top) / 2, z));
    }
    for (const h of [0.45, 0.85]) {
      const y = b.top - 1.0 + h;
      parts.push(new THREE.BoxGeometry(alongZ ? 0.06 : len, 0.12, alongZ ? len : 0.06).translate(b.x, y, b.z));
    }
    const m = new THREE.Mesh(mergeGeometries(parts), mat);
    m.castShadow = true;
    this.group.add(m);
  }

  private buildTrees(q: Quality) {
    const trunkMat = toon(0x8a5a32);
    const leafMats = [toon(0x3fae49), toon(0x52c25a), toon(0x2f9a45)];
    const blob = new THREE.IcosahedronGeometry(1, 1);
    for (const t of MAP.cyls) {
      const base = heightAt(t.x, t.z);
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 0.8, t.r * 1.1, 3.2, 8), trunkMat);
      trunk.position.set(t.x, base + 1.6, t.z);
      trunk.castShadow = q.shadows;
      this.group.add(trunk);
      const seed = Math.abs(Math.sin(t.x * 12.9898 + t.z * 78.233)) * 1000;
      for (let k = 0; k < 4; k++) {
        const r = (k === 0 ? 2.1 : 1.5) * (0.9 + ((seed * (k + 1)) % 0.3));
        const leaf = new THREE.Mesh(blob, leafMats[(k + Math.floor(seed)) % 3]);
        const a = k * 2.1 + seed;
        leaf.position.set(t.x + (k ? Math.cos(a) * 1.2 : 0), base + 4.2 + (k ? 0.2 + (k % 2) * 0.9 : 0.6), t.z + (k ? Math.sin(a) * 1.2 : 0));
        leaf.scale.setScalar(r);
        leaf.castShadow = q.shadows;
        this.group.add(leaf);
      }
    }
  }

  private buildBases() {
    for (const team of [0, 1] as const) {
      const b = baseOf(team), y = heightAt(b.x, b.z);
      const color = TEAM_COLORS[team];
      // Pedestal.
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.1, 0.3, 20), toon(0xffffff));
      ped.position.set(b.x, y + 0.15, b.z);
      ped.receiveShadow = true;
      this.group.add(ped);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.92, 0.1, 20), toon(color));
      band.position.set(b.x, y + 0.22, b.z);
      this.group.add(band);
      // Glowing capture ring: bring the enemy flag here to score.
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(RULES.captureRadius - 0.25, RULES.captureRadius, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, side: THREE.DoubleSide }),
      );
      ring.position.set(b.x, y + 0.05, b.z);
      this.captureRings.push(ring);
      this.group.add(ring);
      // Base circle paint.
      const circle = new THREE.Mesh(
        new THREE.RingGeometry(FIELD.baseRadius - 0.3, FIELD.baseRadius, 64).rotateX(-Math.PI / 2),
        new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }),
      );
      circle.position.set(b.x, y + 0.03, b.z);
      this.group.add(circle);
      // Team banner arch behind the base.
      const archX = b.x + (team === 0 ? -9.5 : 9.5);
      for (const s of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 5, 8), toon(0xffffff));
        pole.position.set(archX, heightAt(archX, s * 4) + 2.5, s * 4);
        this.group.add(pole);
      }
      const banner = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.2, 8.4), toon(color));
      banner.position.set(archX, y + 4.6, 0);
      this.group.add(banner);
    }
  }

  private buildPads() {
    MAP.pads.forEach((pad) => {
      const grp = new THREE.Group();
      const y = heightAt(pad.x, pad.z);
      grp.position.set(pad.x, y, pad.z);
      const color = pad.type === ITEM_BOOST ? 0x35e0ff : 0x9b6a3a;
      const disk = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.25, 0.18, 24), toon(0xf4f4f4));
      disk.position.y = 0.09;
      grp.add(disk);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.09, 8, 32).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color }));
      ring.position.y = 0.2;
      grp.add(ring);
      const icon = pad.type === ITEM_BOOST ? boostIcon() : bombIcon();
      icon.position.y = 1.2;
      grp.add(icon);
      this.group.add(grp);
      this.pads.push({ group: grp, icon, ring, type: pad.type });
    });
  }

  /** Bleachers along both sidelines with a blocky, bouncing crowd. */
  private buildStands(): THREE.InstancedMesh {
    const standMat = toon(0xdedede), seatMat = toon(0x8a96a8);
    const z0 = FIELD.halfZ + 4;
    for (const side of [-1, 1]) {
      for (let row = 0; row < 4; row++) {
        const z = side * (z0 + row * 1.4);
        const y = 2 + row * 0.8;
        const seat = new THREE.Mesh(new THREE.BoxGeometry(FIELD.halfX * 1.6, 0.25, 1.2), row % 2 ? standMat : seatMat);
        seat.position.set(0, y, z);
        seat.receiveShadow = true;
        this.group.add(seat);
        const riser = new THREE.Mesh(new THREE.BoxGeometry(FIELD.halfX * 1.6, y, 0.2), standMat);
        riser.position.set(0, y / 2, z + side * 0.6);
        this.group.add(riser);
        for (let x = -FIELD.halfX * 0.78; x < FIELD.halfX * 0.78; x += 1.1 + Math.random() * 0.6) {
          if (Math.random() < 0.25) continue;
          this.crowdBase.push({ x, y: y + 0.12, z, phase: Math.random() * Math.PI * 2, team: x < 0 ? 0 : 1 });
        }
      }
    }
    const geo = mergeGeometries([new THREE.BoxGeometry(0.5, 0.7, 0.35).translate(0, 0.35, 0), new THREE.BoxGeometry(0.32, 0.32, 0.32).translate(0, 0.88, 0)]);
    const mesh = new THREE.InstancedMesh(geo, toon(0xffffff), this.crowdBase.length);
    const c = new THREE.Color();
    const palette = [[0xff5a4e, 0xffffff, 0xd93a30, 0xffb199], [0x4a9bff, 0xffffff, 0x2a6fd6, 0xa8d2ff]];
    this.crowdBase.forEach((p, i) => {
      c.setHex(palette[p.team][Math.floor(Math.random() * 4)]);
      mesh.setColorAt(i, c);
    });
    this.group.add(mesh);
    return mesh;
  }

  private buildPerimeter() {
    // Low hedge around the field.
    const hedgeMat = toon(0x2f8a3a);
    const hx = FIELD.halfX + 0.3, hz = FIELD.halfZ + 0.3;
    const segs: [number, number, number, number][] = [[-hx, -hz, hx, -hz], [-hx, hz, hx, hz], [-hx, -hz, -hx, hz], [hx, -hz, hx, hz]];
    for (const [x0, z0, x1, z1] of segs) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(x0 === x1 ? 1 : len + 1, 1.4, x0 === x1 ? len + 1 : 1), hedgeMat);
      m.position.set((x0 + x1) / 2, heightAt((x0 + x1) / 2, (z0 + z1) / 2) + 0.5, (z0 + z1) / 2);
      m.castShadow = true;
      this.group.add(m);
      this.hedges.push(m);
    }
    // Pennant strings along the sidelines in team colors.
    for (const side of [-1, 1]) {
      for (let x = -FIELD.halfX + 4; x < FIELD.halfX; x += 4) {
        const z = side * (FIELD.halfZ + 1.5);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3, 6), toon(0xffffff));
        pole.position.set(x, heightAt(x, z) + 1.5, z);
        this.group.add(pole);
        const pen = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.1, 3).rotateZ(Math.PI / 2), toon(x < 0 ? TEAM_COLORS[0] : TEAM_COLORS[1]));
        pen.position.set(x + 0.55, heightAt(x, z) + 2.7, z);
        this.pennants.push(pen);
        this.group.add(pen);
      }
    }
  }

  /** t: seconds; padReady: whether each pad currently has an item. */
  update(dt: number, t: number, padReady: boolean[]) {
    this.cheer[0] = Math.max(0, this.cheer[0] - dt * 0.35);
    this.cheer[1] = Math.max(0, this.cheer[1] - dt * 0.35);
    const m = this.tmp;
    this.crowdBase.forEach((p, i) => {
      const e = 0.12 + this.cheer[p.team] * 0.9;
      const hop = Math.max(0, Math.sin(t * (5 + e * 6) + p.phase)) * e * 0.6;
      m.position.set(p.x, p.y + hop, p.z);
      m.rotation.set(0, 0, Math.sin(t * 3 + p.phase) * 0.08 * e);
      m.updateMatrix();
      this.crowd.setMatrixAt(i, m.matrix);
    });
    this.crowd.instanceMatrix.needsUpdate = true;
    for (const r of this.captureRings) {
      (r.material as THREE.MeshBasicMaterial).opacity = 0.45 + Math.sin(t * 4) * 0.3;
    }
    this.pennants.forEach((p, i) => { p.rotation.y = Math.sin(t * 2.5 + i) * 0.35; });
    this.pads.forEach((p, i) => {
      p.icon.visible = padReady[i];
      p.icon.rotation.y = t * 2;
      p.icon.position.y = 1.2 + Math.sin(t * 3 + i) * 0.15;
      (p.ring.material as THREE.MeshBasicMaterial).opacity = padReady[i] ? 1 : 0.3;
      (p.ring.material as THREE.MeshBasicMaterial).transparent = true;
    });
    this.water.position.y = -0.32 + Math.sin(t * 1.3) * 0.02;
  }
}

export function boostIcon(): THREE.Group {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(0.1, 0.5); shape.lineTo(-0.25, 0); shape.lineTo(0, 0); shape.lineTo(-0.12, -0.5); shape.lineTo(0.28, 0.08); shape.lineTo(0.02, 0.08); shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.14, bevelEnabled: false }).translate(0, 0, -0.07);
  g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x35e0ff })));
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 12), new THREE.MeshBasicMaterial({ color: 0x35e0ff, transparent: true, opacity: 0.18, depthWrite: false })));
  return g;
}

export function bombIcon(): THREE.Group {
  const g = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.34, 1), toon(0x7a5230));
  g.add(ball);
  for (let i = 0; i < 5; i++) {
    const drip = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), toon(0x5e3d20));
    const a = i * 1.26;
    drip.position.set(Math.cos(a) * 0.3, -0.12 + (i % 2) * 0.2, Math.sin(a) * 0.3);
    g.add(drip);
  }
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 6), toon(0xf2e5c0));
  fuse.position.y = 0.4;
  g.add(fuse);
  return g;
}
