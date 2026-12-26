// Dev-only: poses the game's own models for the link preview card (og.html -> public/og.jpg).
import { heightAt, type Team } from '@mudrush/shared';
import { getQuality } from './quality';
import { createScene } from './render/scene';
import { Field } from './render/field';
import { Avatar, type AvatarPose } from './render/avatar';
import { Effects } from './render/effects';

const W = 1200, H = 630, STEP = 1 / 60;

// Same clouds, crowd and mud every time.
let seed = 7;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const quality = getQuality('high');
const kit = createScene(document.getElementById('scene') as HTMLCanvasElement, quality);
kit.renderer.setSize(W, H, false);
kit.camera.aspect = W / H;
kit.camera.fov = 42;
kit.camera.updateProjectionMatrix();

const field = new Field(quality);
kit.scene.add(field.group);
const effects = new Effects(kit.scene, heightAt, quality.maxParticles);

/** `stride` is the point in the run cycle: PI/2 and 3PI/2 are full strides, one per leading leg. */
function runner(team: Team, num: number, look: number, x: number, z: number, yaw: number, stride: number, pose: Partial<AvatarPose>) {
  const a = new Avatar(team, num, look);
  a.root.position.set(x, heightAt(x, z), z);
  a.root.rotation.y = yaw;
  const p: AvatarPose = { speed: 0, grounded: true, lunging: false, stuck: false, sprinting: false, immune: false, carry: -1, pitch: 0, ...pose };
  for (let i = 1; i <= 60; i++) a.update(STEP, i * STEP, p); // let the pose settle
  a['phase'] = stride;
  a.update(0, 1, p);
  kit.scene.add(a.root);
  return a;
}

// On Red's half, looking from the creek toward Red's barn: a yaw of -PI/2 runs at the camera.
const HOME = -Math.PI / 2;
const carrier = runner(1, 7, 1, -17.3, -7.35, HOME + 0.45, Math.PI / 2, { speed: 9.5, sprinting: true, carry: 0 });
carrier.leanFlagAside();
const chaser = runner(0, 3, 2, -19.3, -6.75, HOME + 0.1, -Math.PI / 2, { speed: 9.5, lunging: true });
// Reach out ahead, toward the carrier.
chaser['armL'].rotation.set(2.75, 0, -0.15);
chaser['armR'].rotation.set(2.6, 0, 0.1);
const STUCK = { x: -23.5, z: -5.75 };
runner(1, 5, 3, STUCK.x, STUCK.z, HOME, 0, { stuck: true });

effects.mudSplat({ ...STUCK, y: heightAt(STUCK.x, STUCK.z) }, 0.6);
for (let i = 0; i < 16; i++) effects.update(STEP);
field.update(STEP, 1, [true, true, true, true]);

kit.camera.position.set(-12.2, 1.5, -5.6);
kit.camera.lookAt(-20, 1.75, -5.9);
// Redrawn every frame so the canvas is never blank when captured. The first-person arms scene is left out.
kit.renderer.setAnimationLoop(() => {
  kit.renderer.clear();
  kit.renderer.render(kit.scene, kit.camera);
});
