import { clamp, wrapAngle } from '@mudrush/shared';

export interface MoveInput { mx: number; mz: number; sprint: boolean; jump: boolean; lunge: boolean; use: boolean }

/** Keyboard and pointer-lock mouse input for the player's runner. */
export class Input {
  readonly keys = new Set<string>();
  yaw = 0;
  pitch = 0;
  locked = false;
  sensitivity = 1;
  /** Presses latched until the next sample, so quick taps between steps still count. */
  private lungeLatch = false;
  private useLatch = false;
  private jumpLatch = false;
  onScoreboard: (show: boolean) => void = () => {};
  onHelp: () => void = () => {};
  onToggleView: () => void = () => {};

  constructor(private readonly canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if (e.code === 'Tab') { e.preventDefault(); this.onScoreboard(true); return; }
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Space') this.jumpLatch = true;
      if (e.code === 'KeyQ' || e.code === 'KeyE') this.useLatch = true;
      if (e.code === 'KeyF') this.onHelp();
      if (e.code === 'KeyV') this.onToggleView();
    });
    addEventListener('keyup', (e) => {
      if (e.code === 'Tab') { e.preventDefault(); this.onScoreboard(false); }
      this.keys.delete(e.code);
    });
    addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) { this.requestLock(); return; }
      if (e.button === 0) this.lungeLatch = true;
      if (e.button === 2) this.useLatch = true;
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) this.keys.clear();
    });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      const k = 0.0022 * this.sensitivity;
      this.yaw = wrapAngle(this.yaw - e.movementX * k);
      this.pitch = clamp(this.pitch - e.movementY * k, -1.45, 1.45);
    });
  }

  requestLock() {
    const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => {});
  }

  sample(): MoveInput {
    const k = this.keys;
    const mz = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const out = {
      mx, mz,
      sprint: k.has('ShiftLeft') || k.has('ShiftRight'),
      jump: this.jumpLatch || k.has('Space'),
      lunge: this.lungeLatch,
      use: this.useLatch,
    };
    this.lungeLatch = this.useLatch = this.jumpLatch = false;
    return out;
  }
}
