import * as THREE from 'three';
import { FIELD } from '@mudrush/shared';
import type { Quality } from '../quality';

export const SUN_DIR = new THREE.Vector3(-0.45, 0.8, 0.35).normalize();
export const HORIZON = new THREE.Color(0xcdeeff);

export interface SceneKit {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** First-person arms live in their own scene, drawn on top. */
  vmScene: THREE.Scene;
  vmCamera: THREE.PerspectiveCamera;
  render: () => void;
}

/** Three-step ramp shared by all toon materials: the cartoon look. */
let ramp: THREE.DataTexture | null = null;
export function toonRamp(): THREE.DataTexture {
  if (ramp) return ramp;
  ramp = new THREE.DataTexture(new Uint8Array([110, 110, 110, 255, 190, 190, 190, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}
export const toon = (color: THREE.ColorRepresentation, extra: THREE.MeshToonMaterialParameters = {}) =>
  new THREE.MeshToonMaterial({ color, gradientMap: toonRamp(), ...extra });

export function createScene(canvas: HTMLCanvasElement, q: Quality): SceneKit {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, powerPreference: 'high-performance' });
  renderer.setPixelRatio(q.pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = q.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.autoClear = false;

  const scene = new THREE.Scene();
  scene.background = HORIZON;
  scene.fog = new THREE.Fog(HORIZON, 120, 330);

  // Sky dome: deep blue overhead fading to a pale horizon.
  const skyGeo = new THREE.SphereGeometry(450, 32, 16);
  const top = new THREE.Color(0x2f86e8), cols: number[] = [];
  const pos = skyGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, pos.getY(i) / 450);
    const c = HORIZON.clone().lerp(top, Math.pow(t, 0.55));
    cols.push(c.r, c.g, c.b);
  }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  scene.add(new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false })));

  // Puffy clouds.
  const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xdfefff, emissiveIntensity: 0.55, fog: false });
  const blob = new THREE.IcosahedronGeometry(1, 1);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + Math.random() * 0.3, r = 230 + Math.random() * 120;
    const g = new THREE.Group();
    g.position.set(Math.cos(a) * r, 70 + Math.random() * 60, Math.sin(a) * r);
    for (let k = 0; k < 5; k++) {
      const m = new THREE.Mesh(blob, cloudMat);
      const s = 10 + Math.random() * 10;
      m.scale.set(s * 1.5, s * 0.8, s);
      m.position.set((k - 2) * 12 + Math.random() * 6, Math.random() * 6, Math.random() * 8);
      g.add(m);
    }
    g.lookAt(0, g.position.y, 0);
    scene.add(g);
  }

  scene.add(new THREE.HemisphereLight(0xe4f4ff, 0x7aa04a, 1.25));
  const sun = new THREE.DirectionalLight(0xfff2d6, 2.1);
  sun.position.copy(SUN_DIR).multiplyScalar(120);
  sun.castShadow = q.shadows;
  if (q.shadows) {
    // The field is small, so one fixed shadow map covers all of it.
    sun.shadow.mapSize.set(q.shadowMapSize * 2, q.shadowMapSize * 2);
    const s = FIELD.halfX + 6;
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 10, far: 260 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
  }
  scene.add(sun, sun.target);

  const camera = new THREE.PerspectiveCamera(80, 1, 0.05, 700);
  camera.rotation.order = 'YXZ';

  const vmScene = new THREE.Scene();
  vmScene.add(new THREE.HemisphereLight(0xe4f4ff, 0x7aa04a, 1.3));
  const vmSun = new THREE.DirectionalLight(0xfff2d6, 1.6);
  vmSun.position.set(-0.5, 1, 0.6);
  vmScene.add(vmSun);
  const vmCamera = new THREE.PerspectiveCamera(62, 1, 0.01, 10);
  vmScene.add(vmCamera);

  const resize = () => {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = vmCamera.aspect = w / h;
    camera.updateProjectionMatrix();
    vmCamera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const render = () => {
    renderer.clear();
    renderer.render(scene, camera);
    renderer.clearDepth();
    renderer.render(vmScene, vmCamera);
  };
  return { renderer, scene, camera, vmScene, vmCamera, render };
}
